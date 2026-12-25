//! A dub play's walk: a file served for a dub is judged before it
//! plays (section 5.2), one that holds no dub is passed over and noted,
//! and a play every source of which served the original audio, or
//! nothing, says the episode has no dub (section 5.6).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::fake::{asked, log, pool, show, url_of, Answer, Fake, Log, PLAY};
use super::*;
use crate::error::AniError;
use crate::sources::dub::StreamFiles;
use crate::sources::{Audio, EpisodeAsk};

const COPIED_SUB: &str = include_str!("../../../tests/fixtures/hls/dub/copied_sub_dub.m3u8");
const THREE_TRACKS: &str = include_str!("../../../tests/fixtures/hls/dub/three_tracks.m3u8");
const ALL_JAPANESE: &str = "#EXTM3U\n\
    #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",URI=\"ja.m3u8\"\n\
    #EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360,AUDIO=\"a\"\nv.m3u8\n";

/// The sources in the registry's order: the first trusts its dub, the
/// two after it are checked.
fn trusted() -> SourceId {
    crate::sources::registry::ORDER[0]
}
fn checked() -> SourceId {
    crate::sources::registry::ORDER[1]
}
fn other_checked() -> SourceId {
    crate::sources::registry::ORDER[2]
}

/// Stream files a test serves: a playlist or a segment per address.
#[derive(Default)]
struct Files {
    served: HashMap<String, Result<String, Vec<u8>>>,
    asked: Mutex<Vec<String>>,
}

impl Files {
    fn text(mut self, url: &str, body: &str) -> Self {
        self.served.insert(url.into(), Ok(body.into()));
        self
    }

    fn bytes(mut self, url: &str, body: Vec<u8>) -> Self {
        self.served.insert(url.into(), Err(body));
        self
    }

    /// `id`'s file for episode 1, served as `master`, the same file
    /// whether asked for the sub or the dub: its 360 rendition of three
    /// segments, each its own packet bytes.
    fn copied(self, id: SourceId, master: &str) -> Self {
        let base = format!("https://{}.test/360/", id.label());
        let media = "#EXTM3U\n#EXTINF:10.0,\na.ts\n#EXTINF:10.0,\nb.ts\n#EXTINF:10.0,\nc.ts\n#EXT-X-ENDLIST\n";
        let packet = |fill: u8| {
            let mut bytes = vec![0x47];
            bytes.extend(std::iter::repeat_n(fill, 187));
            bytes
        };
        self.text(&url_of(id, "1"), master)
            .text(&format!("{base}index.m3u8"), media)
            .bytes(&format!("{base}a.ts"), packet(1))
            .bytes(&format!("{base}b.ts"), packet(2))
            .bytes(&format!("{base}c.ts"), packet(3))
    }

    fn asked(&self) -> Vec<String> {
        self.asked.lock().expect("log").clone()
    }
}

#[async_trait::async_trait]
impl StreamFiles for Files {
    async fn text(&self, _: &Cx, url: &str, _: Option<&str>) -> Result<(String, String), AniError> {
        self.asked.lock().expect("log").push(url.into());
        match self.served.get(url) {
            Some(Ok(body)) => Ok((body.clone(), url.into())),
            _ => Err(AniError::Upstream { status: 404 }),
        }
    }

    async fn bytes(&self, _: &Cx, url: &str, _: Option<&str>) -> Result<Vec<u8>, AniError> {
        self.asked.lock().expect("log").push(url.into());
        match self.served.get(url) {
            Some(Err(body)) => Ok(body.clone()),
            _ => Err(AniError::Upstream { status: 404 }),
        }
    }
}

fn serves() -> Answer {
    super::fake::serve(None)
}

fn none() -> Answer {
    Answer::Fail(SourceError::NoSuchEpisode)
}

/// The three sources, answering as told, reading `files`.
fn seats(log: &Arc<Mutex<Log>>, files: &Arc<Files>, answers: [Answer; 3]) -> Vec<Seat> {
    crate::sources::registry::ORDER
        .iter()
        .zip(answers)
        .map(|(id, answer)| {
            Fake::new(*id, answer, log)
                .files(Arc::clone(files) as Arc<dyn StreamFiles>)
                .seat()
        })
        .collect()
}

fn dub_ask() -> EpisodeAsk {
    EpisodeAsk {
        audio: Audio::Dub,
        ..super::fake::ask("1")
    }
}

async fn play(pool: &SqlitePool, seats: &[Seat], ask: &EpisodeAsk) -> Result<Played, Unserved> {
    let show = show();
    let asked = Asked {
        show: &show,
        ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    run(pool, seats, &asked, &mut |_| {}).await
}

fn spot_of(id: SourceId) -> crate::sources::notes::Spot {
    crate::sources::notes::Spot {
        source: id,
        kitsu_id: "7".into(),
        audio: Audio::Dub,
        at: String::new(),
        episode: 1,
    }
}

fn noted_bad(pool: &SqlitePool, id: SourceId) -> bool {
    crate::sources::notes::read(pool, &spot_of(id)).bad(crate::sources::facts::now())
}

/// The audio each source was asked for, in order.
fn audios(log: &Arc<Mutex<Log>>) -> Vec<(SourceId, Audio)> {
    log.lock()
        .expect("the log")
        .asked
        .iter()
        .map(|(id, ask)| (*id, ask.audio))
        .collect()
}

#[tokio::test]
async fn a_dub_that_is_its_sub_is_passed_over_for_the_next_sources_real_one() {
    let (pool, log) = (pool(), log());
    let files = Arc::new(
        Files::default()
            .copied(checked(), COPIED_SUB)
            .text(&url_of(other_checked(), "1"), THREE_TRACKS),
    );
    let seats = seats(&log, &files, [none(), serves(), serves()]);
    let played = play(&pool, &seats, &dub_ask()).await.expect("served");
    assert_eq!(played.source, other_checked());
    assert_eq!(
        audios(&log),
        vec![
            (trusted(), Audio::Dub),
            (checked(), Audio::Dub),
            (checked(), Audio::Sub),
            (other_checked(), Audio::Dub),
        ],
        "the sub asked of the source whose dub was silent, and of no other"
    );
    assert!(noted_bad(&pool, checked()), "noted known-bad for the dub");
    assert!(!noted_bad(&pool, other_checked()));
}

#[tokio::test]
async fn every_dub_its_sub_and_nothing_else_is_an_episode_with_no_dub() {
    let (pool, log) = (pool(), log());
    let files = Arc::new(Files::default().copied(checked(), COPIED_SUB));
    let seats = seats(&log, &files, [none(), serves(), none()]);
    assert_eq!(
        play(&pool, &seats, &dub_ask()).await,
        Err(Unserved::NoDub { sub_served: true })
    );
    // Asked again, the source noted is not asked, and the play still
    // says why.
    let before = asked(&log).len();
    let read = files.asked().len();
    assert_eq!(
        play(&pool, &seats, &dub_ask()).await,
        Err(Unserved::NoDub { sub_served: true })
    );
    let again = asked(&log)[before..].to_vec();
    assert!(!again.contains(&checked()), "{again:?}");
    assert_eq!(files.asked().len(), read, "nothing read");
}

#[tokio::test]
async fn a_dub_whose_tracks_are_all_japanese_is_passed_over_from_a_trusted_source() {
    let (pool, log) = (pool(), log());
    let files = Arc::new(Files::default().text(&url_of(trusted(), "1"), ALL_JAPANESE));
    let seats = seats(&log, &files, [serves(), none(), none()]);
    assert_eq!(
        play(&pool, &seats, &dub_ask()).await,
        Err(Unserved::NoDub { sub_served: false })
    );
    assert!(noted_bad(&pool, trusted()));
    assert!(
        audios(&log).iter().all(|(_, audio)| *audio == Audio::Dub),
        "no sub asked"
    );
}

#[tokio::test]
async fn a_source_that_might_have_the_dub_and_did_not_answer_makes_it_not_now() {
    // The fake is passed over; the source left might hold the real
    // dub, so the play is not told there is none.
    let (pool, log) = (pool(), log());
    let files = Arc::new(Files::default().copied(checked(), COPIED_SUB));
    let down = Answer::Fail(SourceError::Unreachable(AniError::Timeout));
    let seats = seats(&log, &files, [none(), serves(), down]);
    assert_eq!(play(&pool, &seats, &dub_ask()).await, Err(Unserved::NotNow));
}

#[tokio::test]
async fn a_silent_dub_from_a_trusted_source_plays_and_its_sub_is_never_asked() {
    let (pool, log) = (pool(), log());
    let files = Arc::new(Files::default().copied(trusted(), COPIED_SUB));
    // The others have nothing: the length check, with no length read
    // of this file, asks them too.
    let seats = seats(&log, &files, [serves(), none(), none()]);
    let played = play(&pool, &seats, &dub_ask()).await.expect("served");
    assert_eq!(played.source, trusted());
    assert!(
        audios(&log).iter().all(|(_, audio)| *audio == Audio::Dub),
        "no sub asked"
    );
    assert_eq!(
        files.asked(),
        vec![url_of(trusted(), "1")],
        "its master alone"
    );
}

#[tokio::test]
async fn a_sub_play_is_never_judged() {
    let (pool, log) = (pool(), log());
    let files = Arc::new(Files::default().text(&url_of(trusted(), "1"), ALL_JAPANESE));
    let seats = seats(&log, &files, [serves(), serves(), serves()]);
    let played = play(&pool, &seats, &super::fake::ask("1"))
        .await
        .expect("served");
    assert_eq!(played.source, trusted());
    assert!(files.asked().is_empty());
}

#[tokio::test]
async fn a_check_that_cannot_finish_plays_the_file() {
    // The source's master cannot be read: the file plays, and nothing
    // is noted of it.
    let (pool, log) = (pool(), log());
    let files = Arc::new(Files::default());
    let seats = seats(&log, &files, [none(), serves(), serves()]);
    let played = play(&pool, &seats, &dub_ask()).await.expect("served");
    assert_eq!(played.source, checked());
    assert!(!noted_bad(&pool, checked()));
}

#[tokio::test]
async fn no_dub_answers_its_own_error() {
    let (pool, log) = (pool(), log());
    let files = Arc::new(Files::default().copied(checked(), COPIED_SUB));
    let seats = seats(&log, &files, [none(), serves(), none()]);
    let answered = super::super::play::played_since(
        &pool,
        show(),
        &seats,
        (&dub_ask(), Copies::FallBack, PLAY.class),
        Since::now(),
        &mut |_| {},
    )
    .await;
    assert!(
        matches!(answered, Err(AniError::NoDub { sub_served: true })),
        "{answered:?}"
    );
}

#[tokio::test]
async fn the_length_check_never_trades_a_dub_for_a_file_that_holds_none() {
    // The first source's dub is far from Kitsu's length; the next
    // source's file is near it, and is its sub served as a dub. The
    // length check asks the next file, and the dub check passes it
    // over: the far dub plays, and is not noted as the wrong file.
    let (pool, log) = (pool(), log());
    let files = Arc::new(
        Files::default()
            .text(&url_of(trusted(), "1"), THREE_TRACKS)
            .copied(checked(), COPIED_SUB),
    );
    let far = super::fake::serve(Some(85.0 * 60.0));
    let near = super::fake::serve(Some(24.5 * 60.0));
    let seats = seats(&log, &files, [far, near, none()]);
    let played = play(&pool, &seats, &dub_ask()).await.expect("served");
    assert_eq!(played.source, trusted());
    assert!(
        !noted_bad(&pool, trusted()),
        "the dub is not the wrong file"
    );
    assert!(noted_bad(&pool, checked()), "the fake is");
}

#[tokio::test]
async fn the_subtitle_check_never_trades_a_dub_for_a_file_that_holds_none() {
    // The first source's dub lacks the subtitles the viewer wants; the
    // next source's file has them, and is its sub served as a dub. The
    // dub plays without them.
    let (pool, log) = (pool(), log());
    let files = Arc::new(
        Files::default()
            .text(&url_of(trusted(), "1"), THREE_TRACKS)
            .copied(checked(), COPIED_SUB),
    );
    let near = Some(24.5 * 60.0);
    let bare = Answer::Serve {
        length: near,
        langs: Vec::new(),
    };
    let seats = seats(&log, &files, [bare, super::fake::serve(near), none()]);
    let played = play(&pool, &seats, &dub_ask()).await.expect("served");
    assert_eq!(played.source, trusted());
    assert!(noted_bad(&pool, checked()));
}

#[tokio::test]
async fn a_dub_a_closed_source_serves_is_compared_with_a_sub_asked_closed_too() {
    // A source with a list of its own that cannot be asked serves from
    // what it remembers with its site closed. Its silent dub is
    // compared with its sub, asked of what it remembers as well: the
    // check never asks the site the play could not.
    let (pool, log) = (pool(), log());
    let files = Arc::new(Files::default().copied(other_checked(), COPIED_SUB));
    let mut seats = seats(&log, &files, [none(), none(), serves()]);
    seats[2].usable = false;
    let _ = play(&pool, &seats, &dub_ask()).await;
    assert_eq!(
        audios(&log)[2..],
        [(other_checked(), Audio::Dub), (other_checked(), Audio::Sub)],
        "its dub, then its sub for the comparison"
    );
    let sites = log.lock().expect("the log").sites.clone();
    assert_eq!(
        sites[2..],
        [
            (other_checked(), crate::sources::SiteAccess::Closed),
            (other_checked(), crate::sources::SiteAccess::Closed)
        ]
    );
}
