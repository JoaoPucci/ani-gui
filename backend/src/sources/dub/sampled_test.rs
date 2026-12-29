//! The self-check of a sampled play, and what judging tells it: a
//! silent dub from a trusted source played unchecked, and the full
//! check run on such a file after the play.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::*;
use crate::error::AniError;
use crate::sources::dub::install::Hit;
use crate::sources::dub::kept::{self, FileKey, Kept};
use crate::sources::dub::{judge_trusting, Judged, Judging, Judgment, StreamFiles};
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

/// The first source whose dub is trusted, or checked.
fn source_whose_dub_is(trusted: bool) -> SourceId {
    *ORDER
        .iter()
        .find(|id| id.descriptor().trusts.dub_same_as_sub.is_trusted() == trusted)
        .expect("a source of each kind")
}

/// A stream host serving text and bytes by address, logging each, and
/// taking `wait` over every answer.
#[derive(Default)]
struct Host {
    text: HashMap<String, String>,
    bytes: HashMap<String, Vec<u8>>,
    asked: Mutex<Vec<String>>,
    wait: std::time::Duration,
    /// The turn each read waits at the host's budget before it is
    /// sent: the app's wait, not the host's.
    turn: std::time::Duration,
}

impl Host {
    fn text(mut self, url: &str, body: &str) -> Self {
        self.text.insert(url.into(), body.into());
        self
    }

    fn bytes(mut self, url: &str, body: Vec<u8>) -> Self {
        self.bytes.insert(url.into(), body);
        self
    }

    fn asked(&self) -> Vec<String> {
        self.asked.lock().expect("log").clone()
    }
}

#[async_trait::async_trait]
impl StreamFiles for Host {
    async fn text(&self, _: &Cx, url: &str, _: Option<&str>) -> Result<(String, String), AniError> {
        self.asked.lock().expect("log").push(url.into());
        crate::proxy::turn_wait::waited(tokio::time::sleep(self.turn)).await;
        tokio::time::sleep(self.wait).await;
        self.text
            .get(url)
            .map(|body| (body.clone(), url.to_string()))
            .ok_or(AniError::Upstream { status: 404 })
    }

    async fn bytes(&self, _: &Cx, url: &str, _: Option<&str>) -> Result<Vec<u8>, AniError> {
        self.asked.lock().expect("log").push(url.into());
        crate::proxy::turn_wait::waited(tokio::time::sleep(self.turn)).await;
        tokio::time::sleep(self.wait).await;
        self.bytes.get(url).cloned().ok_or(AniError::Network)
    }
}

/// A source serving its sub at `SUB_MASTER` (or nothing), handing out
/// `host`, and logging who asked it what.
struct Teller {
    id: SourceId,
    serves_sub: bool,
    host: Arc<Host>,
    asked: Mutex<Vec<(Cx, EpisodeAsk)>>,
}

impl Teller {
    fn new(trusted: bool, host: Host) -> Arc<Self> {
        Arc::new(Self {
            id: source_whose_dub_is(trusted),
            serves_sub: true,
            host: Arc::new(host),
            asked: Mutex::default(),
        })
    }

    fn asked(&self) -> Vec<(Cx, EpisodeAsk)> {
        self.asked.lock().expect("log").clone()
    }
}

#[async_trait::async_trait]
impl Source for Teller {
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
        _: &ShowQuery,
        ask: &EpisodeAsk,
    ) -> Result<Served, SourceError> {
        self.asked.lock().expect("log").push((*cx, ask.clone()));
        if self.serves_sub {
            Ok(Served::stood_in(SUB_MASTER.into(), None, Vec::new()))
        } else {
            Err(SourceError::NoSuchEpisode)
        }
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

/// The play's ask: a viewer's, with a first-answer window.
fn dub_ask() -> EpisodeAsk {
    EpisodeAsk {
        episode: "1".into(),
        audio: Audio::Dub,
        quality: "best".into(),
        version: None,
        captions: Captions::default(),
        budget: Budget {
            first_answer: Some(std::time::Duration::from_secs(5)),
            ..Budget::default()
        },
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

fn dub_file() -> Served {
    Served::stood_in(DUB_MASTER.into(), None, Vec::new())
}

/// Judge the dub file at `DUB_MASTER` from `source` in a viewer's play,
/// its dub `trusted` or checked.
async fn judged(pool: &SqlitePool, source: &Teller, trusted: bool) -> Judgment {
    let (show, ask, spot) = (show(), dub_ask(), spot(source.id));
    let judging = Judging {
        pool,
        source,
        cx: Cx {
            class: RequestClass::ViewerPlay,
            site: SiteAccess::Open,
        },
        show: &show,
        ask: &ask,
        spot: Some(&spot),
        now: NOW,
        reads: crate::sources::dub::READS,
    };
    judge_trusting(&judging, &dub_file(), trusted).await
}

fn sample_of(source: &Arc<Teller>) -> Sample {
    Sample {
        source: Arc::clone(source) as Arc<dyn Source>,
        show: show(),
        ask: dub_ask(),
        spot: Some(spot(source.id)),
        served: dub_file(),
        site: SiteAccess::Open,
    }
}

fn kept_of(pool: &SqlitePool, id: SourceId) -> Option<Kept> {
    kept::read(
        pool,
        &FileKey {
            source: id,
            kitsu_id: "7",
            episode: "1",
            file: DUB_MASTER,
        },
    )
}

fn noted_no_dub(pool: &SqlitePool, id: SourceId) -> bool {
    let bad = crate::sources::notes::read(pool, &spot(id)).bad(NOW);
    assert_eq!(bad, kept::no_dub(pool, &spot(id)).is_some());
    bad
}

/// A media playlist of `n` ten-second segments.
fn media(n: usize) -> String {
    let mut text = String::from("#EXTM3U\n#EXT-X-TARGETDURATION:10\n");
    for i in 0..n {
        text.push_str(&format!("#EXTINF:10.000,\nseg_{i:05}.ts\n"));
    }
    text.push_str("#EXT-X-ENDLIST\n");
    text
}

fn segment(fill: u8) -> Vec<u8> {
    let mut bytes = Vec::new();
    for _ in 0..6 {
        bytes.push(0x47);
        bytes.extend(std::iter::repeat_n(fill, 187));
    }
    bytes
}

/// A host serving a silent dub and the same source's sub, both cut in
/// nine segments, the dub's segments filled with `dub` and the sub's
/// with 1: the sub's audio served as a dub when `dub` is 1.
fn cut_alike(dub: u8) -> Host {
    let mut host = Host::default()
        .text(DUB_MASTER, COPIED_SUB)
        .text(SUB_MASTER, COPIED_SUB)
        .text("https://cdn.invalid/dub/360/index.m3u8", &media(9))
        .text("https://cdn.invalid/sub/360/index.m3u8", &media(9));
    for i in 0..9 {
        host = host
            .bytes(
                &format!("https://cdn.invalid/dub/360/seg_{i:05}.ts"),
                segment(dub),
            )
            .bytes(
                &format!("https://cdn.invalid/sub/360/seg_{i:05}.ts"),
                segment(1),
            );
    }
    host
}

#[tokio::test]
async fn a_silent_dub_from_a_trusted_source_plays_unchecked_and_is_kept_so() {
    // Kept unchecked, it still plays unchecked: whether a play of it is
    // the one counted is the self-check's mark to say, not the verdict.
    let pool = pool();
    let source = Teller::new(true, cut_alike(1));
    let first = judged(&pool, &source, true).await;
    let unchecked = Judgment {
        judged: Judged::Plays,
        unchecked: true,
    };
    assert_eq!(first, unchecked);
    assert_eq!(kept_of(&pool, source.id), Some(Kept::Unchecked));
    let again = judged(&pool, &source, true).await;
    assert_eq!(again, unchecked, "read back from what is kept");
    assert!(source.asked().is_empty(), "no sub asked");
    assert_eq!(source.host.asked().len(), 1, "the master read once");
}

#[tokio::test]
async fn a_trusted_source_judged_as_checked_has_its_silent_dub_compared() {
    // The source's descriptor trusts its dub; the caller says checked,
    // as for a source the self-check caught. Even a file kept
    // unchecked is compared.
    let pool = pool();
    let source = Teller::new(true, cut_alike(1));
    assert!(judged(&pool, &source, true).await.unchecked);
    let checked = judged(&pool, &source, false).await;
    assert_eq!(
        checked,
        Judgment {
            judged: Judged::NotADub { sub_served: true },
            unchecked: false
        }
    );
    assert_eq!(source.asked().len(), 1, "its sub asked");
    assert!(noted_no_dub(&pool, source.id));
}

#[tokio::test]
async fn a_file_declaring_its_tracks_or_a_checked_sources_does_not_play_unchecked() {
    let pool = pool();
    let declared = Teller::new(true, Host::default().text(DUB_MASTER, THREE_TRACKS));
    assert!(!judged(&pool, &declared, true).await.unchecked);
    let pool = crate::cache::open_in_memory().expect("cache");
    let checked = Teller::new(false, cut_alike(2));
    let judgment = judged(&pool, &checked, false).await;
    assert_eq!(judgment.judged, Judged::Plays);
    assert!(!judgment.unchecked);
}

#[tokio::test]
async fn a_sampled_file_that_is_its_sub_is_a_hit_noted_known_bad() {
    let pool = pool();
    let source = Teller::new(true, cut_alike(1));
    assert!(judged(&pool, &source, true).await.unchecked);
    let found = sample_of(&source).check(&pool, NOW).await;
    assert_eq!(
        found,
        Found::Hit(Hit {
            at: NOW,
            kitsu_id: "7".into(),
            title: "A Show".into(),
            episode: "1".into(),
        })
    );
    assert_eq!(kept_of(&pool, source.id), Some(Kept::SameAsSub));
    assert!(noted_no_dub(&pool, source.id));
    // Its sub asked as a play the app prepares, behind the viewer, with
    // no first-answer window, for the copy the file was served in.
    let asked = source.asked();
    assert_eq!(asked.len(), 1, "{asked:?}");
    let (cx, ask) = &asked[0];
    assert_eq!(cx.class, RequestClass::Preparing);
    assert_eq!(cx.site, SiteAccess::Open);
    assert_eq!(ask.audio, Audio::Sub);
    assert_eq!(ask.budget.first_answer, None);
}

#[tokio::test]
async fn a_sampled_file_that_is_a_dub_is_clean_and_kept_so() {
    let pool = pool();
    let source = Teller::new(true, cut_alike(2));
    assert!(judged(&pool, &source, true).await.unchecked);
    assert_eq!(sample_of(&source).check(&pool, NOW).await, Found::Clean);
    assert_eq!(kept_of(&pool, source.id), Some(Kept::Real));
    assert!(!noted_no_dub(&pool, source.id));
}

#[tokio::test]
async fn a_sampled_file_the_check_cannot_finish_says_nothing_and_stays_unchecked() {
    let pool = pool();
    let source = Arc::new(Teller {
        serves_sub: false,
        ..Arc::into_inner(Teller::new(true, cut_alike(1))).expect("one owner")
    });
    assert!(judged(&pool, &source, true).await.unchecked);
    assert_eq!(sample_of(&source).check(&pool, NOW).await, Found::Unknown);
    assert_eq!(kept_of(&pool, source.id), Some(Kept::Unchecked));
    assert!(!noted_no_dub(&pool, source.id));
}

#[tokio::test]
async fn a_sampled_file_kept_as_a_dub_meanwhile_is_clean_with_no_request() {
    let pool = pool();
    let source = Teller::new(true, cut_alike(1));
    kept::keep(
        &pool,
        &FileKey {
            source: source.id,
            kitsu_id: "7",
            episode: "1",
            file: DUB_MASTER,
        },
        Kept::Real,
    );
    assert_eq!(sample_of(&source).check(&pool, NOW).await, Found::Clean);
    assert!(source.host.asked().is_empty());
    assert!(source.asked().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_sampled_check_reads_on_past_a_plays_window_of_the_hosts_time() {
    // Each read takes the host longer than a play's whole window: the
    // play's own would cut the check before the first answer, and a
    // check nobody waits on is given its own. (The turns a read waits
    // at the host's budget count in neither: proxy::turn_wait.)
    let pool = pool();
    let host = Host {
        wait: crate::sources::dub::READS + std::time::Duration::from_secs(5),
        ..cut_alike(1)
    };
    let source = Teller::new(true, host);
    let found = sample_of(&source).check(&pool, NOW).await;
    assert!(matches!(found, Found::Hit(_)), "{found:?}");
    assert_eq!(kept_of(&pool, source.id), Some(Kept::SameAsSub));
}

#[tokio::test(start_paused = true)]
async fn a_sampled_check_past_its_own_window_says_nothing() {
    let pool = pool();
    let host = Host {
        wait: SAMPLE_READS,
        ..cut_alike(1)
    };
    let source = Teller::new(true, host);
    assert_eq!(sample_of(&source).check(&pool, NOW).await, Found::Unknown);
}

#[tokio::test(start_paused = true)]
async fn a_sampled_check_held_at_the_hosts_budget_ends_at_its_wall_clock_cap() {
    // Each read waits an hour for its turn, behind a player that never
    // stops asking: none of it is the host's time, and the check still
    // ends, saying nothing.
    let pool = pool();
    let host = Host {
        turn: std::time::Duration::from_secs(60 * 60),
        ..cut_alike(1)
    };
    let source = Teller::new(true, host);
    let started = tokio::time::Instant::now();
    assert_eq!(sample_of(&source).check(&pool, NOW).await, Found::Unknown);
    assert_eq!(started.elapsed(), SAMPLE_WALL);
    assert_eq!(kept_of(&pool, source.id), None);
}

#[tokio::test]
async fn a_sampled_check_asks_the_sub_as_the_play_asked_the_dub() {
    // A source walked with its site closed served the dub from what it
    // keeps; its sub is asked the same way, never from its site.
    let pool = pool();
    let source = Teller::new(true, cut_alike(1));
    let sample = Sample {
        site: SiteAccess::Closed,
        ..sample_of(&source)
    };
    let _ = sample.check(&pool, NOW).await;
    let asked = source.asked();
    assert_eq!(asked.len(), 1, "{asked:?}");
    assert_eq!(asked[0].0.site, SiteAccess::Closed);
    assert_eq!(asked[0].0.class, RequestClass::Preparing);
}
