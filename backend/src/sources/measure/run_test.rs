//! One show of the re-measure, against sources, stream hosts and Kitsu
//! a test scripts: what each answer comes to, and what is asked.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use super::*;
use crate::error::AniError;
use crate::sources::dub::StreamFiles;
use crate::sources::registry::ORDER;
use crate::sources::{Ceiling, EpisodeFacts, Filing, SourceId, Survey};

const COPIED_SUB: &str = include_str!("../../../../tests/fixtures/hls/dub/copied_sub_dub.m3u8");
const THREE_TRACKS: &str = include_str!("../../../../tests/fixtures/hls/dub/three_tracks.m3u8");

const MIN: f64 = 60.0;

/// The subject, the source asked first, or the control, the one asked
/// after it: chosen by place and not by trust, so a revocation pasted
/// in leaves these cases standing.
fn source_whose_dub_is(subject: bool) -> SourceId {
    ORDER[usize::from(!subject)]
}

/// Where a scripted source's file of `audio` is.
fn master(id: SourceId, audio: Audio) -> String {
    format!(
        "https://cdn.invalid/{}/{}/master.m3u8",
        id.label(),
        audio.mode()
    )
}

/// A segment of transport-stream packets filled with `fill`.
fn segment(fill: u8) -> Vec<u8> {
    let mut bytes = Vec::new();
    for _ in 0..6 {
        bytes.push(0x47);
        bytes.extend(std::iter::repeat_n(fill, 187));
    }
    bytes
}

/// Stream files by address, and what was read.
#[derive(Default)]
struct Host {
    text: Mutex<HashMap<String, String>>,
    bytes: Mutex<HashMap<String, Vec<u8>>>,
    /// Addresses whose segment is filled anew at each read.
    shifting: Mutex<Vec<String>>,
    reads: AtomicUsize,
}

impl Host {
    /// A file at `master`, says nothing of its audio, nine segments
    /// cut alike, the ones compared filled with `fill`.
    fn file(&self, master: &str, fill: u8) {
        let dir = master.trim_end_matches("master.m3u8");
        let mut media = String::from("#EXTM3U\n#EXT-X-TARGETDURATION:10\n");
        for i in 0..9 {
            media.push_str(&format!("#EXTINF:10.000,\nseg_{i}.ts\n"));
            self.bytes
                .lock()
                .unwrap()
                .insert(format!("{dir}360/seg_{i}.ts"), segment(fill));
        }
        media.push_str("#EXT-X-ENDLIST\n");
        let mut text = self.text.lock().unwrap();
        text.insert(master.into(), COPIED_SUB.into());
        text.insert(format!("{dir}360/index.m3u8"), media);
    }

    /// A file at `master` whose master declares an English track.
    fn declaring(&self, master: &str) {
        self.text
            .lock()
            .unwrap()
            .insert(master.into(), THREE_TRACKS.into());
    }

    /// The file at `master` reads differently at every read.
    fn shifting(&self, master: &str) {
        let dir = master.trim_end_matches("master.m3u8");
        let mut shifting = self.shifting.lock().unwrap();
        for i in 0..9 {
            shifting.push(format!("{dir}360/seg_{i}.ts"));
        }
    }
}

#[async_trait::async_trait]
impl StreamFiles for Host {
    async fn text(&self, _: &Cx, url: &str, _: Option<&str>) -> Result<(String, String), AniError> {
        self.reads.fetch_add(1, Ordering::Relaxed);
        let text = self.text.lock().unwrap().get(url).cloned();
        text.map(|body| (body, url.to_string()))
            .ok_or(AniError::Upstream { status: 404 })
    }

    async fn bytes(&self, _: &Cx, url: &str, _: Option<&str>) -> Result<Vec<u8>, AniError> {
        let n = self.reads.fetch_add(1, Ordering::Relaxed);
        if self.shifting.lock().unwrap().iter().any(|at| at == url) {
            return Ok(segment(u8::try_from(n % 200).unwrap()));
        }
        let bytes = self.bytes.lock().unwrap().get(url).cloned();
        bytes.ok_or(AniError::Network)
    }
}

/// What a scripted source answers for one audio.
#[derive(Clone)]
enum File {
    /// A file of so many minutes.
    Lasting(f64),
    Fails(fn() -> SourceError),
    /// Never answers.
    Hangs,
}

/// A source serving episode 1 of each audio as told, its files on
/// `host`.
struct Script {
    id: SourceId,
    files: HashMap<&'static str, File>,
    host: Arc<Host>,
    asked: Mutex<Vec<Audio>>,
}

impl Script {
    fn new(subject: bool, host: &Arc<Host>) -> Self {
        Self {
            id: source_whose_dub_is(subject),
            files: HashMap::new(),
            host: Arc::clone(host),
            asked: Mutex::default(),
        }
    }

    fn serving(mut self, audio: Audio, file: File) -> Self {
        self.files.insert(audio.mode(), file);
        self
    }

    fn asked(&self) -> Vec<Audio> {
        self.asked.lock().unwrap().clone()
    }
}

#[async_trait::async_trait]
impl Source for Script {
    fn descriptor(&self) -> &'static crate::sources::Descriptor {
        self.id.descriptor()
    }

    fn files(&self) -> Option<Arc<dyn StreamFiles>> {
        Some(Arc::clone(&self.host) as Arc<dyn StreamFiles>)
    }

    async fn carries(&self, _: &Cx, _: &ShowQuery, _: Audio) -> Result<bool, SourceError> {
        Err(SourceError::Inconclusive)
    }

    async fn survey(
        &self,
        _: &Cx,
        _: &ShowQuery,
        _: Audio,
        _: Ceiling,
    ) -> Result<Survey, SourceError> {
        Err(SourceError::Inconclusive)
    }

    async fn resolve(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        ask: &EpisodeAsk,
    ) -> Result<Served, SourceError> {
        assert_eq!(*cx, CX, "asked as a viewer's ask to check again");
        assert_eq!(show.mal_id, Some(14_719));
        assert_eq!(ask.episode, "1");
        assert_eq!(ask.quality, crate::scraper::hls::MASTER);
        self.asked.lock().unwrap().push(ask.audio);
        match self.files.get(ask.audio.mode()) {
            Some(File::Lasting(minutes)) => Ok(Served::stood_in(
                master(self.id, ask.audio),
                Some(minutes * MIN),
                Vec::new(),
            )),
            Some(File::Fails(error)) => Err(error()),
            Some(File::Hangs) => std::future::pending().await,
            None => Err(SourceError::NotCarried),
        }
    }
}

/// Kitsu, knowing MyAnimeList 14719 with an episode 1 of `minutes`.
struct Kitsu {
    minutes: Option<Option<u32>>,
}

#[async_trait::async_trait]
impl Lengths for Kitsu {
    async fn show(&self, mal: u32) -> Result<Option<ShowQuery>, AniError> {
        let Some(minutes) = self.minutes else {
            return Err(AniError::Network);
        };
        Ok(Some(ShowQuery {
            kitsu_id: "7442".into(),
            title: "JoJo's Bizarre Adventure".into(),
            aliases: Vec::new(),
            mal_id: Some(mal),
            episode_count: Some(26),
            year: None,
            subtype: None,
            status: None,
            filing: Filing::Alone,
            episodes: vec![EpisodeFacts {
                number: 1,
                length_minutes: minutes.and_then(NonZeroU32::new),
                aired_on: None,
            }],
        }))
    }

    fn asked(&self) -> usize {
        0
    }
}

const KITSU: Kitsu = Kitsu {
    minutes: Some(Some(24)),
};

fn show(control: bool) -> Show {
    Show {
        mal: 14_719,
        control,
        title: "JoJo".into(),
        why: "a test".into(),
    }
}

async fn measured(subject: &Script, control: &Script, kitsu: &Kitsu, listed: &Show) -> Measured {
    let pool = crate::cache::open_in_memory().expect("pool");
    let measuring = Measuring {
        subject,
        control,
        kitsu,
        pool: &pool,
    };
    measure(&measuring, listed).await
}

/// The subject, serving a sub and a real dub of `minutes` each.
fn clean(host: &Arc<Host>, minutes: f64) -> Script {
    let subject = Script::new(true, host)
        .serving(Audio::Sub, File::Lasting(minutes))
        .serving(Audio::Dub, File::Lasting(minutes));
    host.file(&master(subject.id, Audio::Sub), 1);
    host.file(&master(subject.id, Audio::Dub), 2);
    subject
}

/// The control, serving its sub's audio as its dub.
fn faking(host: &Arc<Host>) -> Script {
    let control = Script::new(false, host)
        .serving(Audio::Sub, File::Lasting(24.0))
        .serving(Audio::Dub, File::Lasting(24.0));
    host.file(&master(control.id, Audio::Sub), 5);
    host.file(&master(control.id, Audio::Dub), 5);
    control
}

#[tokio::test]
async fn a_clean_show_and_a_caught_control() {
    let host = Arc::new(Host::default());
    let subject = clean(&host, 23.7);
    let control = faking(&host);
    let found = measured(&subject, &control, &KITSU, &show(true)).await;
    assert_eq!(
        found,
        Measured {
            mal: 14_719,
            title: "JoJo".into(),
            kitsu_read: true,
            sub_length: Length::Near,
            dub_length: Length::Near,
            dub: Dub::Real,
            control: Some(Control::Caught),
        }
    );
    // The subject's sub, its dub, and its sub again for the comparison;
    // the control's dub, and its sub for the comparison.
    assert_eq!(subject.asked(), vec![Audio::Sub, Audio::Dub, Audio::Sub]);
    assert_eq!(control.asked(), vec![Audio::Dub, Audio::Sub]);
}

#[tokio::test]
async fn a_show_outside_the_control_asks_the_control_nothing() {
    let host = Arc::new(Host::default());
    let subject = clean(&host, 23.7);
    let control = faking(&host);
    let found = measured(&subject, &control, &KITSU, &show(false)).await;
    assert_eq!(found.control, None);
    assert!(control.asked().is_empty());
}

#[tokio::test]
async fn the_subjects_own_sub_served_as_its_dub_is_a_fake() {
    let host = Arc::new(Host::default());
    let subject = clean(&host, 23.7);
    host.file(&master(subject.id, Audio::Dub), 1);
    let control = faking(&host);
    let found = measured(&subject, &control, &KITSU, &show(false)).await;
    assert_eq!(found.dub, Dub::Fake);
}

#[tokio::test]
async fn a_dub_whose_master_declares_english_is_told_apart() {
    let host = Arc::new(Host::default());
    let subject = clean(&host, 23.7);
    host.declaring(&master(subject.id, Audio::Dub));
    let control = faking(&host);
    let found = measured(&subject, &control, &KITSU, &show(false)).await;
    assert_eq!(found.dub, Dub::DeclaresDub);
    assert_eq!(
        subject.asked(),
        vec![Audio::Sub, Audio::Dub],
        "a declared dub is not compared"
    );
}

#[tokio::test]
async fn a_far_file_is_settled_by_the_controls_file_of_the_same_audio() {
    // The subject's sub is 85 minutes against Kitsu's 24.
    let cases = [
        (Some(24.6), Length::FarLost),
        (Some(85.0), Length::FarConfirmed),
        (Some(48.0), Length::FarAlone),
        (None, Length::FarAlone),
    ];
    for (theirs, expected) in cases {
        let host = Arc::new(Host::default());
        let subject = clean(&host, 23.7).serving(Audio::Sub, File::Lasting(85.0));
        let mut control = Script::new(false, &host);
        if let Some(minutes) = theirs {
            control = control.serving(Audio::Sub, File::Lasting(minutes));
        }
        let found = measured(&subject, &control, &KITSU, &show(false)).await;
        assert_eq!(found.sub_length, expected, "{theirs:?}");
        assert_eq!(found.dub_length, Length::Near);
        assert_eq!(control.asked(), vec![Audio::Sub], "{theirs:?}");
    }
}

#[tokio::test]
async fn with_no_kitsu_length_nothing_is_held_to_it() {
    let host = Arc::new(Host::default());
    let subject = clean(&host, 85.0);
    let control = faking(&host);
    let kitsu = Kitsu {
        minutes: Some(None),
    };
    let found = measured(&subject, &control, &kitsu, &show(false)).await;
    assert_eq!(found.sub_length, Length::NoKitsuLength);
    assert_eq!(found.dub_length, Length::NoKitsuLength);
    assert!(control.asked().is_empty(), "no second file asked for");
    assert!(found.complete());
}

#[tokio::test]
async fn a_show_kitsu_does_not_answer_for_asks_the_sources_nothing() {
    let host = Arc::new(Host::default());
    let subject = clean(&host, 23.7);
    let control = faking(&host);
    let kitsu = Kitsu { minutes: None };
    let found = measured(&subject, &control, &kitsu, &show(true)).await;
    assert_eq!(found, Measured::unread(14_719, "JoJo", true));
    assert!(subject.asked().is_empty());
    assert!(control.asked().is_empty());
}

#[tokio::test]
async fn no_dub_page_and_a_site_that_failed_are_told_apart() {
    let host = Arc::new(Host::default());
    let subject = Script::new(true, &host).serving(Audio::Sub, File::Lasting(23.7));
    host.file(&master(subject.id, Audio::Sub), 1);
    let control = faking(&host);
    let found = measured(&subject, &control, &KITSU, &show(false)).await;
    assert_eq!((found.dub_length, found.dub), (Length::NoFile, Dub::NoPage));
    assert!(found.complete());

    let unreachable = || SourceError::Unreachable(AniError::Network);
    let subject = subject
        .serving(Audio::Dub, File::Fails(unreachable))
        .serving(Audio::Sub, File::Fails(unreachable));
    let found = measured(&subject, &control, &KITSU, &show(false)).await;
    assert_eq!(
        (found.sub_length, found.dub_length, found.dub),
        (Length::NotRead, Length::NotRead, Dub::Unread)
    );
    assert!(!found.complete());
}

#[tokio::test]
async fn a_control_whose_dub_passes_is_fixed_when_its_sub_is_convicted_against_itself() {
    let host = Arc::new(Host::default());
    let subject = clean(&host, 23.7);
    let control = faking(&host);
    host.file(&master(control.id, Audio::Dub), 6);
    let found = measured(&subject, &control, &KITSU, &show(true)).await;
    assert_eq!(found.control, Some(Control::Fixed));
    // Its dub, its sub to compare with; its sub, judged as a dub, and
    // its sub again to compare with.
    assert_eq!(
        control.asked(),
        vec![Audio::Dub, Audio::Sub, Audio::Sub, Audio::Sub]
    );
}

#[tokio::test]
async fn a_control_whose_sub_passes_against_itself_says_the_check_broke() {
    // The host serves the control's sub differently at every read, so
    // the check finds even the same file not alike.
    let host = Arc::new(Host::default());
    let subject = clean(&host, 23.7);
    let control = faking(&host);
    host.file(&master(control.id, Audio::Dub), 6);
    host.shifting(&master(control.id, Audio::Sub));
    let found = measured(&subject, &control, &KITSU, &show(true)).await;
    assert_eq!(found.control, Some(Control::Broke));
}

#[tokio::test]
async fn a_control_with_no_dub_page_was_removed() {
    let host = Arc::new(Host::default());
    let subject = clean(&host, 23.7);
    let control = Script::new(false, &host).serving(Audio::Sub, File::Lasting(24.0));
    let found = measured(&subject, &control, &KITSU, &show(true)).await;
    assert_eq!(found.control, Some(Control::Removed));
}

#[tokio::test(start_paused = true)]
async fn a_source_that_never_answers_is_cut_and_the_run_goes_on() {
    let host = Arc::new(Host::default());
    let subject = Script::new(true, &host)
        .serving(Audio::Sub, File::Hangs)
        .serving(Audio::Dub, File::Hangs);
    let control = faking(&host);
    let found = measured(&subject, &control, &KITSU, &show(true)).await;
    assert_eq!(
        (found.sub_length, found.dub_length, found.dub),
        (Length::NotRead, Length::NotRead, Dub::Unread)
    );
    assert_eq!(
        found.control,
        Some(Control::Caught),
        "the control is still read"
    );
}
