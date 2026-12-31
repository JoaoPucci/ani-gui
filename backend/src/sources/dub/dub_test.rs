//! What a play does with a file served for a dub: the verdict kept,
//! the master's declaration, and the same-source comparison, against a
//! source and a stream host a test scripts.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::kept::{self, FileKey, Kept};
use super::*;
use crate::error::AniError;
use crate::sources::registry::ORDER;
use crate::sources::{
    Audio, Budget, Captions, Ceiling, Cx, Filing, RequestClass, SiteAccess, SourceError, SourceId,
    Survey,
};

const COPIED_SUB: &str = include_str!("../../../../tests/fixtures/hls/dub/copied_sub_dub.m3u8");
const THREE_TRACKS: &str = include_str!("../../../../tests/fixtures/hls/dub/three_tracks.m3u8");
const NOW: u64 = 2_000_000;

const DUB_MASTER: &str = "https://cdn.invalid/dub/master.m3u8";
const SUB_MASTER: &str = "https://cdn.invalid/sub/master.m3u8";
const DUB_MEDIA: &str = "https://cdn.invalid/dub/360/index.m3u8";
const SUB_MEDIA: &str = "https://cdn.invalid/sub/360/index.m3u8";

/// The first source whose dub is trusted, or checked.
fn source_whose_dub_is(trusted: bool) -> SourceId {
    *ORDER
        .iter()
        .find(|id| id.descriptor().trusts.dub_same_as_sub.is_trusted() == trusted)
        .expect("a source of each kind")
}

#[derive(Clone)]
enum Reply {
    Text(String),
    /// Text served from the second address, where a redirect landed.
    Landed(String, String),
    Bytes(Vec<u8>),
    Fail,
    Hang,
}

/// A stream host that answers from what it was told, and logs what it
/// was asked.
#[derive(Default)]
struct Host {
    replies: Mutex<HashMap<String, Reply>>,
    asked: Mutex<Vec<String>>,
    /// The turn each read waits at the host's budget before it is
    /// sent, as one behind a player that spent the budget does.
    turn: std::time::Duration,
}

impl Host {
    fn with(self, url: &str, reply: Reply) -> Self {
        self.replies
            .lock()
            .expect("replies")
            .insert(url.into(), reply);
        self
    }

    fn asked(&self) -> Vec<String> {
        self.asked.lock().expect("log").clone()
    }

    async fn reply(&self, url: &str) -> Option<Reply> {
        crate::proxy::turn_wait::waited(tokio::time::sleep(self.turn)).await;
        self.asked.lock().expect("log").push(url.into());
        let reply = self.replies.lock().expect("replies").get(url).cloned();
        if matches!(reply, Some(Reply::Hang)) {
            std::future::pending::<()>().await;
        }
        reply
    }
}

#[async_trait::async_trait]
impl StreamFiles for Host {
    async fn text(&self, _: &Cx, url: &str, _: Option<&str>) -> Result<(String, String), AniError> {
        match self.reply(url).await {
            Some(Reply::Text(body)) => Ok((body, url.into())),
            Some(Reply::Landed(body, at)) => Ok((body, at)),
            _ => Err(AniError::Upstream { status: 404 }),
        }
    }

    async fn bytes(&self, _: &Cx, url: &str, _: Option<&str>) -> Result<Vec<u8>, AniError> {
        match self.reply(url).await {
            Some(Reply::Bytes(body)) => Ok(body),
            _ => Err(AniError::Network),
        }
    }
}

/// A source that serves its sub of the episode as told, hands out
/// `host` as its files, and logs what it was asked.
struct Teller {
    id: SourceId,
    sub: Result<String, SourceError>,
    host: Option<Arc<Host>>,
    /// How long it takes to serve its sub.
    takes: std::time::Duration,
    /// What it serves for its sub asked in a copy, by the copy asked,
    /// when it serves each copy its own file.
    by_copy: Option<fn(Option<&str>) -> Served>,
    asked: Mutex<Vec<EpisodeAsk>>,
}

impl Teller {
    fn new(trusted: bool, host: &Arc<Host>) -> Self {
        Self {
            id: source_whose_dub_is(trusted),
            sub: Ok(SUB_MASTER.into()),
            host: Some(Arc::clone(host)),
            takes: std::time::Duration::ZERO,
            by_copy: None,
            asked: Mutex::default(),
        }
    }

    fn asked(&self) -> Vec<EpisodeAsk> {
        self.asked.lock().expect("log").clone()
    }
}

#[async_trait::async_trait]
impl Source for Teller {
    fn descriptor(&self) -> &'static crate::sources::Descriptor {
        self.id.descriptor()
    }

    fn files(&self) -> Option<Arc<dyn StreamFiles>> {
        self.host.clone().map(|host| host as Arc<dyn StreamFiles>)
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
        _: &Cx,
        _: &ShowQuery,
        ask: &EpisodeAsk,
    ) -> Result<Served, SourceError> {
        self.asked.lock().expect("log").push(ask.clone());
        tokio::time::sleep(self.takes).await;
        if let Some(by_copy) = self.by_copy {
            return Ok(by_copy(ask.version.as_deref()));
        }
        self.sub
            .clone()
            .map(|url| Served::stood_in(url, None, Vec::new()))
    }
}

fn show() -> ShowQuery {
    ShowQuery {
        kitsu_id: "7".into(),
        title: "A Show".into(),
        aliases: Vec::new(),
        mal_id: Some(99),
        episode_count: Some(12),
        year: None,
        subtype: None,
        status: Some("finished".into()),
        filing: Filing::Alone,
        episodes: Vec::new(),
    }
}

fn dub_ask() -> EpisodeAsk {
    EpisodeAsk {
        episode: "1".into(),
        audio: Audio::Dub,
        quality: "best".into(),
        version: None,
        captions: Captions::default(),
        budget: Budget::default(),
    }
}

fn spot(id: SourceId) -> Spot {
    Spot {
        source: id,
        kitsu_id: "7".into(),
        audio: Audio::Dub,
        at: "m99f1".into(),
        episode: 1,
    }
}

fn pool() -> SqlitePool {
    crate::cache::open_in_memory().expect("in-memory cache")
}

fn cx() -> Cx {
    Cx {
        class: RequestClass::ViewerPlay,
        site: SiteAccess::Open,
    }
}

/// Judge the dub file at `DUB_MASTER` from `source`.
async fn judged(pool: &SqlitePool, source: &Teller) -> Judged {
    judged_as(
        pool,
        source,
        Served::stood_in(DUB_MASTER.into(), None, Vec::new()),
    )
    .await
}

/// Judge `served`, a dub file at `DUB_MASTER`, from `source`.
async fn judged_as(pool: &SqlitePool, source: &Teller, served: Served) -> Judged {
    let show = show();
    let ask = dub_ask();
    let spot = spot(source.id);
    let judging = Judging {
        pool,
        source,
        cx: cx(),
        show: &show,
        ask: &ask,
        spot: Some(&spot),
        now: NOW,
        reads: READS,
    };
    judge(&judging, &served).await
}

fn file_key(id: SourceId) -> FileKey<'static> {
    FileKey {
        source: id,
        kitsu_id: "7",
        episode: "1",
        file: DUB_MASTER,
    }
}

fn kept_of(pool: &SqlitePool, id: SourceId) -> Option<Kept> {
    kept::read(pool, &file_key(id))
}

/// Whether the source's file is noted known-bad for the dub, and
/// marked as holding no dub.
fn noted_no_dub(pool: &SqlitePool, id: SourceId) -> bool {
    let bad = crate::sources::notes::read(pool, &spot(id)).bad(NOW);
    let marked = kept::no_dub(pool, &spot(id));
    assert_eq!(bad, marked.is_some(), "the note and the mark go together");
    bad
}

/// A media playlist of nine ten-second segments, at `dir`.
fn media(dir: &str) -> String {
    let mut text = String::from("#EXTM3U\n#EXT-X-TARGETDURATION:10\n");
    for i in 0..9 {
        text.push_str(&format!("#EXTINF:10.000,\n{dir}seg_{i:05}.ts.jpg\n"));
    }
    text.push_str("#EXT-X-ENDLIST\n");
    text
}

fn segment_url(which: &str, i: usize) -> String {
    format!("https://cdn.invalid/{which}/360/seg_{i:05}.ts.jpg")
}

/// A segment: a disguise `front` before transport-stream packets
/// filled with `fill`, as many as make a stream's start behind it.
fn segment(front: &[u8], fill: u8) -> Vec<u8> {
    let mut bytes = front.to_vec();
    for _ in 0..6 {
        bytes.push(0x47);
        bytes.extend(std::iter::repeat_n(fill, 187));
    }
    bytes
}

/// A host serving a silent dub and the same source's sub, both cut
/// alike, with the segments at a third and two thirds in as given:
/// `(sub fill, dub fill)` at each.
fn alike(third: (u8, u8), two_thirds: (u8, u8)) -> Host {
    Host::default()
        .with(DUB_MASTER, Reply::Text(COPIED_SUB.into()))
        .with(SUB_MASTER, Reply::Text(COPIED_SUB.into()))
        .with(DUB_MEDIA, Reply::Text(media("")))
        .with(SUB_MEDIA, Reply::Text(media("")))
        .with(
            &segment_url("sub", 3),
            Reply::Bytes(segment(b"\x89PNG", third.0)),
        )
        .with(
            &segment_url("dub", 3),
            Reply::Bytes(segment(b"\xff\xd8\xff", third.1)),
        )
        .with(
            &segment_url("sub", 6),
            Reply::Bytes(segment(b"", two_thirds.0)),
        )
        .with(
            &segment_url("dub", 6),
            Reply::Bytes(segment(b"GIF89a", two_thirds.1)),
        )
}

#[tokio::test]
async fn a_silent_dub_from_a_trusted_source_plays_unchecked_and_is_kept_so() {
    let pool = pool();
    let host = Arc::new(Host::default().with(DUB_MASTER, Reply::Text(COPIED_SUB.into())));
    let source = Teller::new(true, &host);
    assert_eq!(judged(&pool, &source).await, Judged::Plays);
    assert!(
        source.asked().is_empty(),
        "no sub asked of a trusted source"
    );
    assert_eq!(
        host.asked(),
        vec![DUB_MASTER.to_string()],
        "its master alone"
    );
    assert_eq!(kept_of(&pool, source.id), Some(Kept::Unchecked));
    assert_eq!(judged(&pool, &source).await, Judged::Plays);
    assert_eq!(
        host.asked().len(),
        1,
        "a kept verdict answers with no request"
    );
}

#[tokio::test]
async fn a_dub_declaring_a_track_to_start_on_plays_from_any_source() {
    for trusted in [true, false] {
        let pool = pool();
        let host = Arc::new(Host::default().with(DUB_MASTER, Reply::Text(THREE_TRACKS.into())));
        let source = Teller::new(trusted, &host);
        assert_eq!(judged(&pool, &source).await, Judged::Plays);
        assert!(source.asked().is_empty(), "no sub asked");
        assert_eq!(kept_of(&pool, source.id), Some(Kept::Real));
    }
}

#[tokio::test]
async fn a_dub_whose_tracks_are_all_japanese_is_no_dub_from_any_source() {
    let all_japanese = "#EXTM3U\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",URI=\"ja.m3u8\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360,AUDIO=\"a\"\nv.m3u8\n";
    for trusted in [true, false] {
        let pool = pool();
        let host = Arc::new(Host::default().with(DUB_MASTER, Reply::Text(all_japanese.into())));
        let source = Teller::new(trusted, &host);
        assert_eq!(
            judged(&pool, &source).await,
            Judged::NotADub { sub_served: false }
        );
        assert!(source.asked().is_empty(), "no sub asked");
        assert!(
            noted_no_dub(&pool, source.id),
            "noted where the plan reads it"
        );
        assert_eq!(
            kept::no_dub(&pool, &spot(source.id)),
            Some(false),
            "no sub was seen"
        );
    }
}

#[tokio::test]
async fn a_dub_whose_tracks_say_no_language_plays_unjudged_and_keeps_nothing() {
    let unsaid = "#EXTM3U\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",DEFAULT=YES,URI=\"ja.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Track 2\",URI=\"t2.m3u8\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360,AUDIO=\"a\"\nv.m3u8\n";
    for trusted in [true, false] {
        let pool = pool();
        let host = Arc::new(Host::default().with(DUB_MASTER, Reply::Text(unsaid.into())));
        let source = Teller::new(trusted, &host);
        assert_eq!(judged(&pool, &source).await, Judged::Plays);
        assert!(source.asked().is_empty(), "no sub asked");
        assert_eq!(kept_of(&pool, source.id), None, "nothing kept");
        assert!(!noted_no_dub(&pool, source.id));
    }
}

#[tokio::test]
async fn a_silent_dub_cut_unlike_its_sub_is_a_dub_and_no_segment_is_read() {
    let pool = pool();
    let host = Arc::new(
        Host::default()
            .with(DUB_MASTER, Reply::Text(COPIED_SUB.into()))
            .with(SUB_MASTER, Reply::Text(COPIED_SUB.into()))
            .with(DUB_MEDIA, Reply::Text(media("")))
            .with(
                SUB_MEDIA,
                Reply::Text("#EXTM3U\n#EXTINF:9.5,\na.ts\n#EXT-X-ENDLIST\n".into()),
            ),
    );
    let source = Teller::new(false, &host);
    assert_eq!(judged(&pool, &source).await, Judged::Plays);
    let asked = source.asked();
    assert_eq!(asked.len(), 1, "the sub, once");
    assert_eq!(asked[0].audio, Audio::Sub);
    assert_eq!(asked[0].episode, "1");
    assert_eq!(asked[0].quality, "best");
    assert!(
        host.asked().iter().all(|url| url.ends_with(".m3u8")),
        "{:?}",
        host.asked()
    );
    assert_eq!(kept_of(&pool, source.id), Some(Kept::Real));
    assert!(!noted_no_dub(&pool, source.id));
}

#[tokio::test]
async fn a_silent_dub_whose_segment_a_third_in_differs_is_a_dub() {
    let pool = pool();
    let host = Arc::new(alike((1, 2), (5, 5)));
    let source = Teller::new(false, &host);
    assert_eq!(judged(&pool, &source).await, Judged::Plays);
    let segments: Vec<String> = host
        .asked()
        .into_iter()
        .filter(|url| url.ends_with(".jpg"))
        .collect();
    assert_eq!(segments.len(), 2, "one position read: {segments:?}");
    assert!(segments.contains(&segment_url("sub", 3)) && segments.contains(&segment_url("dub", 3)));
    assert_eq!(kept_of(&pool, source.id), Some(Kept::Real));
}

#[tokio::test]
async fn a_silent_dub_the_same_as_its_sub_at_a_third_and_two_thirds_is_no_dub() {
    let pool = pool();
    // The disguises in front of the streams differ; the streams do not.
    let host = Arc::new(alike((7, 7), (9, 9)));
    let source = Teller::new(false, &host);
    assert_eq!(
        judged(&pool, &source).await,
        Judged::NotADub { sub_served: true }
    );
    let segments = host
        .asked()
        .into_iter()
        .filter(|u| u.ends_with(".jpg"))
        .count();
    assert_eq!(segments, 4, "two positions read");
    assert_eq!(kept_of(&pool, source.id), Some(Kept::SameAsSub));
    assert!(noted_no_dub(&pool, source.id));
    assert_eq!(kept::no_dub(&pool, &spot(source.id)), Some(true));
    // Asked again, the kept verdict answers: the file it found was the
    // source's sub, so the sub was served.
    let before = host.asked().len();
    assert_eq!(
        judged(&pool, &source).await,
        Judged::NotADub { sub_served: true }
    );
    assert_eq!(host.asked().len(), before);
    assert_eq!(source.asked().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn turns_the_reads_wait_at_the_hosts_budget_are_not_the_checks_time() {
    // Each read waits three seconds for its turn, behind a player that
    // spent the host's budget: the reads take longer than the check's
    // time in all, and next to none of it is the host's.
    let pool = pool();
    let host = Arc::new(Host {
        turn: std::time::Duration::from_secs(3),
        ..alike((7, 7), (9, 9))
    });
    let source = Teller::new(false, &host);
    let started = tokio::time::Instant::now();
    assert_eq!(
        judged(&pool, &source).await,
        Judged::NotADub { sub_served: true }
    );
    assert!(started.elapsed() > READS, "{:?}", started.elapsed());
    assert_eq!(kept_of(&pool, source.id), Some(Kept::SameAsSub));
}

#[tokio::test]
async fn the_same_at_a_third_and_not_at_two_thirds_plays_and_is_checked_again() {
    let pool = pool();
    let host = Arc::new(alike((7, 7), (1, 2)));
    let source = Teller::new(false, &host);
    assert_eq!(judged(&pool, &source).await, Judged::Plays);
    assert_eq!(
        kept_of(&pool, source.id),
        None,
        "an unknown is kept nowhere"
    );
    assert!(!noted_no_dub(&pool, source.id));
    let before = host.asked().len();
    assert_eq!(judged(&pool, &source).await, Judged::Plays);
    assert!(
        host.asked().len() > before,
        "checked again on the next play"
    );
}

/// What a case does to a host that would otherwise convict.
type Spoil = Box<dyn Fn(Host) -> Host>;

#[tokio::test]
async fn no_sub_on_the_source_or_a_failed_read_plays_and_keeps_nothing() {
    let failures: Vec<(&str, Spoil, Result<String, SourceError>)> = vec![
        (
            "no such episode in sub",
            Box::new(|h| h),
            Err(SourceError::NoSuchEpisode),
        ),
        (
            "the site did not answer",
            Box::new(|h| h),
            Err(SourceError::Unreachable(AniError::Timeout)),
        ),
        (
            "the dub's master",
            Box::new(|h| h.with(DUB_MASTER, Reply::Fail)),
            Ok(SUB_MASTER.into()),
        ),
        (
            "the sub's media",
            Box::new(|h| h.with(SUB_MEDIA, Reply::Fail)),
            Ok(SUB_MASTER.into()),
        ),
        (
            "a segment",
            Box::new(|h| h.with(&segment_url("dub", 6), Reply::Fail)),
            Ok(SUB_MASTER.into()),
        ),
    ];
    for (what, spoil, sub) in failures {
        let pool = pool();
        let host = Arc::new(spoil(alike((7, 7), (9, 9))));
        let mut source = Teller::new(false, &host);
        source.sub = sub;
        assert_eq!(judged(&pool, &source).await, Judged::Plays, "{what}");
        assert_eq!(kept_of(&pool, source.id), None, "{what}");
        assert!(!noted_no_dub(&pool, source.id), "{what}");
    }
}

#[tokio::test]
async fn masters_sharing_no_height_or_a_master_beside_a_media_playlist_say_nothing() {
    let only_1080 = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080\nhi.m3u8\n";
    for (what, sub_master) in [
        ("no height shared", only_1080.to_string()),
        ("a media playlist", media("")),
    ] {
        let pool = pool();
        let host = Arc::new(alike((7, 7), (9, 9)).with(SUB_MASTER, Reply::Text(sub_master)));
        let source = Teller::new(false, &host);
        assert_eq!(judged(&pool, &source).await, Judged::Plays, "{what}");
        assert_eq!(kept_of(&pool, source.id), None, "{what}");
    }
}

#[tokio::test]
async fn two_media_playlists_are_compared_as_they_are() {
    // A download at a set quality is served a rendition, not a master.
    let pool = pool();
    let host = Arc::new(
        alike((7, 7), (9, 9))
            .with(DUB_MASTER, Reply::Text(media("360/")))
            .with(SUB_MASTER, Reply::Text(media("360/"))),
    );
    let source = Teller::new(false, &host);
    assert_eq!(
        judged(&pool, &source).await,
        Judged::NotADub { sub_served: true }
    );
}

#[tokio::test(start_paused = true)]
async fn reads_past_their_time_play_and_keep_nothing() {
    let pool = pool();
    let host = Arc::new(alike((7, 7), (9, 9)).with(&segment_url("sub", 3), Reply::Hang));
    let source = Teller::new(false, &host);
    let judging = judged(&pool, &source);
    let started = tokio::time::Instant::now();
    assert_eq!(judging.await, Judged::Plays);
    assert!(started.elapsed() <= READS + std::time::Duration::from_secs(1));
    assert_eq!(kept_of(&pool, source.id), None);
}

#[tokio::test]
async fn a_source_that_hands_out_no_files_plays_its_dub_unjudged() {
    let pool = pool();
    let host = Arc::new(Host::default());
    let mut source = Teller::new(false, &host);
    source.host = None;
    assert_eq!(judged(&pool, &source).await, Judged::Plays);
    assert!(source.asked().is_empty());
    assert_eq!(kept_of(&pool, source.id), None);
}

#[tokio::test]
async fn a_kept_dub_answers_with_no_request_and_an_unchecked_one_only_while_trusted() {
    let pool = pool();
    let host = Arc::new(alike((7, 7), (9, 9)));
    let checked = Teller::new(false, &host);
    kept::keep(&pool, &file_key(checked.id), Kept::Real);
    assert_eq!(judged(&pool, &checked).await, Judged::Plays);
    assert!(host.asked().is_empty());
    // Written while the source's dub was trusted, it does not spare a
    // source now checked.
    kept::keep(&pool, &file_key(checked.id), Kept::Unchecked);
    assert_eq!(
        judged(&pool, &checked).await,
        Judged::NotADub { sub_served: true }
    );
}

#[test]
fn verdicts_are_kept_per_source_show_episode_and_file() {
    let pool = pool();
    let id = source_whose_dub_is(false);
    kept::keep(&pool, &file_key(id), Kept::SameAsSub);
    assert_eq!(kept::read(&pool, &file_key(id)), Some(Kept::SameAsSub));
    let other_file = FileKey {
        file: "https://cdn.invalid/dub2/master.m3u8",
        ..file_key(id)
    };
    let other_episode = FileKey {
        episode: "2",
        ..file_key(id)
    };
    let other_source = FileKey {
        source: source_whose_dub_is(true),
        ..file_key(id)
    };
    for other in [other_file, other_episode, other_source] {
        assert_eq!(kept::read(&pool, &other), None, "{other:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn the_sub_has_the_plays_time_and_the_sources_own_second_past_it() {
    // A source cuts itself at its budget and says why, recording its
    // site's failure by its own rules; the check waits a second past
    // that, as the walk waits for any answer, so the source's word is
    // the one that counts. A sub served within that second is compared.
    let on_time = pool();
    let host = Arc::new(alike((7, 7), (9, 9)));
    let mut source = Teller::new(false, &host);
    source.takes = Budget::default().total + std::time::Duration::from_millis(500);
    assert_eq!(
        judged(&on_time, &source).await,
        Judged::NotADub { sub_served: true }
    );
    // Past the second, the check stops waiting and says nothing.
    let pool = pool();
    let host = Arc::new(alike((7, 7), (9, 9)));
    let mut late = Teller::new(false, &host);
    late.takes = Budget::default().total + std::time::Duration::from_secs(2);
    assert_eq!(judged(&pool, &late).await, Judged::Plays);
    assert_eq!(kept_of(&pool, late.id), None);
}

#[tokio::test]
async fn playlists_are_compared_as_the_player_reads_them() {
    // Masters naming their renditions through a variable: read raw, the
    // rendition's address is the variable's name, and nothing is
    // compared.
    let pool = pool();
    let defined = "#EXTM3U\n#EXT-X-DEFINE:NAME=\"r\",VALUE=\"360\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360\n{$r}/index.m3u8\n";
    let host = Arc::new(
        alike((7, 7), (9, 9))
            .with(DUB_MASTER, Reply::Text(defined.into()))
            .with(SUB_MASTER, Reply::Text(defined.into())),
    );
    let source = Teller::new(false, &host);
    assert_eq!(
        judged(&pool, &source).await,
        Judged::NotADub { sub_served: true }
    );
}

/// A media playlist of nine ten-second segments that takes the
/// directory its segments sit in from its master's variable `d`.
fn importing_media() -> String {
    let mut text = String::from("#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXT-X-DEFINE:IMPORT=\"d\"\n");
    for i in 0..9 {
        text.push_str(&format!("#EXTINF:10.000,\n../{{$d}}/seg_{i:05}.ts.jpg\n"));
    }
    text.push_str("#EXT-X-ENDLIST\n");
    text
}

#[tokio::test]
async fn media_playlists_read_the_variables_their_masters_define() {
    // Each master defines `d`, and names its rendition and lets its
    // media playlist name the segments through it, as the player reads
    // them: the media playlist imports the master's definitions.
    let pool = pool();
    let defined = "#EXTM3U\n#EXT-X-DEFINE:NAME=\"d\",VALUE=\"360\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360\n{$d}/index.m3u8\n";
    let host = Arc::new(
        alike((7, 7), (9, 9))
            .with(DUB_MASTER, Reply::Text(defined.into()))
            .with(SUB_MASTER, Reply::Text(defined.into()))
            .with(DUB_MEDIA, Reply::Text(importing_media()))
            .with(SUB_MEDIA, Reply::Text(importing_media())),
    );
    let source = Teller::new(false, &host);
    assert_eq!(
        judged(&pool, &source).await,
        Judged::NotADub { sub_served: true }
    );
    let segments = host
        .asked()
        .into_iter()
        .filter(|u| u.ends_with(".jpg"))
        .count();
    assert_eq!(segments, 4, "two positions read, at addresses that exist");
}

/// What one address serves for a whole file: nine segments one after
/// another, the first filled with `first` and each other with its
/// place.
fn whole_file(first: u8) -> Vec<u8> {
    let mut all = segment(b"", first);
    for i in 1..9u8 {
        all.extend(segment(b"", i));
    }
    all
}

/// A media playlist of nine ten-second segments, each a range of
/// `all.ts`.
fn ranged_media() -> String {
    let len = segment(b"", 0).len();
    let mut text = String::from("#EXTM3U\n#EXT-X-TARGETDURATION:10\n");
    for i in 0..9 {
        let at = if i == 0 { "@0" } else { "" };
        text.push_str(&format!(
            "#EXTINF:10.000,\n#EXT-X-BYTERANGE:{len}{at}\nall.ts\n"
        ));
    }
    text.push_str("#EXT-X-ENDLIST\n");
    text
}

#[tokio::test]
async fn segments_within_one_file_are_compared_by_their_ranges() {
    // The sub and the dub open differently and are the same a third and
    // two thirds in, which is where they are compared.
    let pool = pool();
    let host = Arc::new(
        Host::default()
            .with(DUB_MASTER, Reply::Text(COPIED_SUB.into()))
            .with(SUB_MASTER, Reply::Text(COPIED_SUB.into()))
            .with(DUB_MEDIA, Reply::Text(ranged_media()))
            .with(SUB_MEDIA, Reply::Text(ranged_media()))
            .with(
                "https://cdn.invalid/sub/360/all.ts",
                Reply::Bytes(whole_file(100)),
            )
            .with(
                "https://cdn.invalid/dub/360/all.ts",
                Reply::Bytes(whole_file(200)),
            ),
    );
    let source = Teller::new(false, &host);
    assert_eq!(
        judged(&pool, &source).await,
        Judged::NotADub { sub_served: true }
    );
}

#[tokio::test]
async fn addresses_join_where_each_playlist_landed() {
    // Every playlist is redirected: the masters to one host, the media
    // playlists from there to another. The player joins each address to
    // where its playlist landed, and so does the check.
    let pool = pool();
    let landed = |side: &str| format!("https://edge.invalid/{side}/master.m3u8");
    let media_at = |side: &str| format!("https://seg.invalid/{side}360/index.m3u8");
    let segment_at =
        |side: &str, i: usize| format!("https://seg.invalid/{side}360/seg_{i:05}.ts.jpg");
    let mut host = Host::default()
        .with(DUB_MASTER, Reply::Landed(COPIED_SUB.into(), landed("d")))
        .with(SUB_MASTER, Reply::Landed(COPIED_SUB.into(), landed("s")));
    for side in ["d", "s"] {
        host = host
            .with(
                &format!("https://edge.invalid/{side}/360/index.m3u8"),
                Reply::Landed(media(""), media_at(side)),
            )
            .with(&segment_at(side, 3), Reply::Bytes(segment(b"", 7)))
            .with(&segment_at(side, 6), Reply::Bytes(segment(b"", 9)));
    }
    let host = Arc::new(host);
    let source = Teller::new(false, &host);
    assert_eq!(
        judged(&pool, &source).await,
        Judged::NotADub { sub_served: true }
    );
}

#[tokio::test]
async fn segments_read_as_nothing_say_nothing() {
    // A host that answers every segment with no bytes, as an expired
    // address served with a success may: nothing was compared.
    let pool = pool();
    let mut host = alike((7, 7), (9, 9));
    for side in ["sub", "dub"] {
        for i in [3, 6] {
            host = host.with(&segment_url(side, i), Reply::Bytes(Vec::new()));
        }
    }
    let source = Teller::new(false, &Arc::new(host));
    assert_eq!(judged(&pool, &source).await, Judged::Plays);
    assert_eq!(kept_of(&pool, source.id), None);
    assert!(!noted_no_dub(&pool, source.id));
}

#[tokio::test]
async fn a_segment_read_as_nothing_on_one_side_says_nothing() {
    // Read as nothing on one side only, the segments differ, which
    // would make the file a dub: nothing was read to say so.
    for empty in ["sub", "dub"] {
        let pool = pool();
        let mut host = alike((7, 7), (9, 9));
        for i in [3, 6] {
            host = host.with(&segment_url(empty, i), Reply::Bytes(Vec::new()));
        }
        let source = Teller::new(false, &Arc::new(host));
        assert_eq!(judged(&pool, &source).await, Judged::Plays, "{empty}");
        assert_eq!(kept_of(&pool, source.id), None, "{empty}");
    }
}

/// `host` with both files' segments a third and two thirds in answered
/// by `body`.
fn answering(mut host: Host, body: &[u8]) -> Host {
    for side in ["sub", "dub"] {
        for i in [3, 6] {
            host = host.with(&segment_url(side, i), Reply::Bytes(body.to_vec()));
        }
    }
    host
}

#[tokio::test]
async fn the_same_small_body_holding_no_stream_says_nothing() {
    // A host that answers every segment with the same placeholder, an
    // image or a page saying the address expired, under a success:
    // nothing like a stream was compared.
    let held = pool();
    let placeholder = [b"\x89PNG\r\n".as_slice(), &[0x11; 4000]].concat();
    let source = Teller::new(
        false,
        &Arc::new(answering(alike((7, 7), (9, 9)), &placeholder)),
    );
    assert_eq!(judged(&held, &source).await, Judged::Plays);
    assert_eq!(kept_of(&held, source.id), None);
    // A segment of another kind, as large as a stream's, is compared as
    // it is: the same is the sub.
    let other = pool();
    let fragment = vec![0x22; 64 * 1024];
    let source = Teller::new(
        false,
        &Arc::new(answering(alike((7, 7), (9, 9)), &fragment)),
    );
    assert_eq!(
        judged(&other, &source).await,
        Judged::NotADub { sub_served: true }
    );
}

#[tokio::test]
async fn a_small_body_holding_no_stream_on_either_side_says_nothing() {
    // A placeholder on one side against a stream, and two placeholders
    // that differ (pages naming their own request): unlike, but nothing
    // like a stream was compared to say so.
    let page = |id: u8| [b"<html>expired ".as_slice(), &[id; 2000]].concat();
    let mut one_side = alike((7, 7), (9, 9));
    let mut differing = alike((7, 7), (9, 9));
    for i in [3, 6] {
        one_side = one_side.with(&segment_url("dub", i), Reply::Bytes(page(1)));
        differing = differing
            .with(&segment_url("sub", i), Reply::Bytes(page(1)))
            .with(&segment_url("dub", i), Reply::Bytes(page(2)));
    }
    for (case, host) in [("one side", one_side), ("differing", differing)] {
        let held = pool();
        let source = Teller::new(false, &Arc::new(host));
        assert_eq!(judged(&held, &source).await, Judged::Plays, "{case}");
        assert_eq!(kept_of(&held, source.id), None, "{case}");
    }
}

const UNCENSORED_SUB_MASTER: &str = "https://cdn.invalid/unc/master.m3u8";

/// A host serving the dub, the standard sub unlike it a third in, and
/// the uncensored sub the same as the dub at both positions.
fn uncensored_copy() -> Host {
    alike((7, 8), (9, 9))
        .with(UNCENSORED_SUB_MASTER, Reply::Text(COPIED_SUB.into()))
        .with(
            "https://cdn.invalid/unc/360/index.m3u8",
            Reply::Text(media("")),
        )
        .with(&segment_url("unc", 3), Reply::Bytes(segment(b"", 8)))
        .with(&segment_url("unc", 6), Reply::Bytes(segment(b"", 9)))
}

#[tokio::test]
async fn the_sub_compared_is_the_one_in_the_copy_served() {
    // A play naming no copy, served the uncensored dub after the
    // standard one dead-ended: the dub is the uncensored sub.
    let pool = pool();
    let mut source = Teller::new(false, &Arc::new(uncensored_copy()));
    source.by_copy = Some(|copy| match copy {
        Some("uncensored") => {
            Served::stood_in(UNCENSORED_SUB_MASTER.into(), None, Vec::new()).in_copy("uncensored")
        }
        _ => Served::stood_in(SUB_MASTER.into(), None, Vec::new()).in_copy("standard"),
    });
    let served = Served::stood_in(DUB_MASTER.into(), None, Vec::new()).in_copy("uncensored");
    assert_eq!(
        judged_as(&pool, &source, served).await,
        Judged::NotADub { sub_served: true }
    );
    let asked: Vec<_> = source.asked().into_iter().map(|a| a.version).collect();
    assert_eq!(asked, vec![Some("uncensored".to_string())]);
}

#[tokio::test]
async fn a_sub_served_in_another_copy_than_the_dub_says_nothing() {
    // Asked for the uncensored sub, the source falls back to the
    // standard one: not the sub of the copy the dub is in.
    let pool = pool();
    let mut source = Teller::new(false, &Arc::new(alike((7, 7), (9, 9))));
    source.by_copy =
        Some(|_| Served::stood_in(SUB_MASTER.into(), None, Vec::new()).in_copy("standard"));
    let served = Served::stood_in(DUB_MASTER.into(), None, Vec::new()).in_copy("uncensored");
    assert_eq!(judged_as(&pool, &source, served).await, Judged::Plays);
    assert_eq!(kept_of(&pool, source.id), None);
}

#[tokio::test]
async fn a_dub_listed_once_is_compared_with_the_standard_sub() {
    // The dub is listed in one copy, naming none, while the sub is
    // listed in several and served as the standard one: both are the
    // numbered copy.
    let pool = pool();
    let mut source = Teller::new(false, &Arc::new(alike((7, 7), (9, 9))));
    source.by_copy =
        Some(|_| Served::stood_in(SUB_MASTER.into(), None, Vec::new()).in_copy("standard"));
    let served = Served::stood_in(DUB_MASTER.into(), None, Vec::new()).in_copy("listed once");
    assert_eq!(
        judged_as(&pool, &source, served).await,
        Judged::NotADub { sub_served: true }
    );
}

/// `pool`'s dub counts for `source`.
fn counted(pool: &SqlitePool, source: &Teller) -> crate::sources::verdicts::DubCounts {
    crate::sources::verdicts::dub_kept(pool, source.id)
}

/// Counted per judging, not per file: a file whose verdict is not kept
/// is counted again at its next judging.
#[tokio::test]
async fn each_judging_that_reads_a_file_is_counted_by_what_it_found() {
    use crate::sources::verdicts::DubCounts;
    let all_japanese = "#EXTM3U\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",URI=\"ja.m3u8\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360,AUDIO=\"a\"\nv.m3u8\n";
    let unsaid = "#EXTM3U\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",DEFAULT=YES,URI=\"ja.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Track 2\",URI=\"t2.m3u8\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360,AUDIO=\"a\"\nv.m3u8\n";
    let cases: [(bool, Host, DubCounts); 7] = [
        (
            false,
            Host::default().with(DUB_MASTER, Reply::Text(THREE_TRACKS.into())),
            DubCounts {
                tracks_with_dub: 1,
                ..DubCounts::default()
            },
        ),
        (
            false,
            Host::default().with(DUB_MASTER, Reply::Text(all_japanese.into())),
            DubCounts {
                tracks_no_dub: 1,
                ..DubCounts::default()
            },
        ),
        (
            false,
            Host::default().with(DUB_MASTER, Reply::Text(unsaid.into())),
            DubCounts {
                unknown: 1,
                ..DubCounts::default()
            },
        ),
        (
            true,
            Host::default().with(DUB_MASTER, Reply::Text(COPIED_SUB.into())),
            DubCounts {
                on_trust: 1,
                ..DubCounts::default()
            },
        ),
        (
            false,
            alike((1, 2), (5, 5)),
            DubCounts {
                real: 1,
                ..DubCounts::default()
            },
        ),
        (
            false,
            alike((7, 7), (9, 9)),
            DubCounts {
                same_as_sub: 1,
                ..DubCounts::default()
            },
        ),
        (
            false,
            alike((7, 7), (1, 2)),
            DubCounts {
                unknown: 1,
                ..DubCounts::default()
            },
        ),
    ];
    for (i, (trusted, host, want)) in cases.into_iter().enumerate() {
        let pool = pool();
        let source = Teller::new(trusted, &Arc::new(host));
        let _ = judged(&pool, &source).await;
        assert_eq!(counted(&pool, &source), want, "case {i}");
        // A kept verdict answering again is no new judging.
        let _ = judged(&pool, &source).await;
        let again = counted(&pool, &source);
        if kept_of(&pool, source.id).is_some() {
            assert_eq!(again, want, "case {i}, judged again");
        }
    }
}

#[tokio::test]
async fn a_judging_that_reads_nothing_counts_nothing() {
    let pool = pool();
    let host = Arc::new(Host::default().with(DUB_MASTER, Reply::Fail));
    let source = Teller::new(false, &host);
    let _ = judged(&pool, &source).await;
    assert_eq!(
        counted(&pool, &source),
        crate::sources::verdicts::DubCounts::default()
    );
}

/// Examine the dub file at `DUB_MASTER` from `source`, checked or
/// trusted as `trusted` says, with nothing noted.
async fn examined(pool: &SqlitePool, source: &Teller, trusted: bool) -> Examined {
    let show = show();
    let ask = dub_ask();
    let judging = Judging {
        pool,
        source,
        cx: cx(),
        show: &show,
        ask: &ask,
        spot: None,
        now: NOW,
        reads: READS,
    };
    let served = Served::stood_in(DUB_MASTER.into(), None, Vec::new());
    examine_trusting(&judging, &served, trusted).await
}

#[tokio::test]
async fn an_examination_says_what_the_master_declared() {
    // A file with a track a dub starts on plays, kept as a dub: the
    // same as a file the comparison found real, but for the
    // declaration.
    let pool = pool();
    let host = Arc::new(Host::default().with(DUB_MASTER, Reply::Text(THREE_TRACKS.into())));
    let source = Teller::new(false, &host);
    let seen = examined(&pool, &source, false).await;
    assert_eq!(seen.judgment.judged, Judged::Plays);
    assert_eq!(seen.declared, Some(Declared::Yes));
    assert_eq!(kept_of(&pool, source.id), Some(Kept::Real));

    let pool = self::pool();
    let source = Teller::new(false, &Arc::new(alike((7, 8), (9, 9))));
    let seen = examined(&pool, &source, false).await;
    assert_eq!(seen.judgment.judged, Judged::Plays);
    assert_eq!(seen.declared, Some(Declared::Silent));
    assert_eq!(kept_of(&pool, source.id), Some(Kept::Real));
}

#[tokio::test]
async fn an_examination_judges_as_the_judge_does() {
    // The sub's audio served as a dub, from a checked source.
    let pool = pool();
    let source = Teller::new(false, &Arc::new(alike((7, 7), (9, 9))));
    let seen = examined(&pool, &source, false).await;
    assert_eq!(seen.judgment.judged, Judged::NotADub { sub_served: true });
    assert_eq!(seen.declared, Some(Declared::Silent));
    assert!(!seen.judgment.unchecked);

    // The same file from a trusted source plays unchecked.
    let pool = self::pool();
    let source = Teller::new(true, &Arc::new(alike((7, 7), (9, 9))));
    let seen = examined(&pool, &source, true).await;
    assert_eq!(seen.judgment.judged, Judged::Plays);
    assert!(seen.judgment.unchecked);
    assert_eq!(seen.declared, Some(Declared::Silent));
}

#[tokio::test]
async fn an_examination_that_read_no_master_declares_nothing() {
    // Answered from the verdict kept: nothing read.
    let pool = pool();
    let host = Arc::new(Host::default());
    let source = Teller::new(false, &host);
    kept::keep(&pool, &file_key(source.id), Kept::Real);
    let seen = examined(&pool, &source, false).await;
    assert_eq!(seen.judgment.judged, Judged::Plays);
    assert_eq!(seen.declared, None);
    assert!(host.asked().is_empty());

    // A master that could not be read.
    let pool = self::pool();
    let source = Teller::new(false, &Arc::new(Host::default()));
    let seen = examined(&pool, &source, false).await;
    assert_eq!(seen.judgment.judged, Judged::Plays);
    assert_eq!(seen.declared, None);

    // A source that hands out nothing to read with.
    let pool = self::pool();
    let mut source = Teller::new(false, &Arc::new(Host::default()));
    source.host = None;
    let seen = examined(&pool, &source, false).await;
    assert_eq!(seen.declared, None);
}

#[path = "dub_table_test.rs"]
mod table;
