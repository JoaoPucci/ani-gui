//! A play that finds its file holds the next episode too
//! ([`crate::offer::joined`]): Gintama's 47.8-minute first episode,
//! with Kitsu's 24 minutes for each of its first two, confirmed by the
//! second site, and nothing at 2. Dragon Ball Daima's 32.1-minute
//! premiere, against 23 and 23, is a long file and not two episodes.

use std::sync::{Arc, Mutex};

use super::fake::{ask, log, pool, serve, show, Answer, Fake, Log, PLAY};
use super::*;
use crate::sources::facts::ShowScope;
use crate::sources::joins::{self, Join};
use crate::sources::registry::ORDER;
use crate::sources::{notes, Audio, Ceiling, Survey};

const NEAR: f64 = 24.6 * 60.0;
const GINTAMA: f64 = 47.8 * 60.0;
const DAIMA: f64 = 32.1 * 60.0;

/// Each episode a source was asked whether it has, and as what.
type AskedNext = Arc<Mutex<Vec<(u32, Cx)>>>;

/// A scripted source that also says whether it has an episode.
struct Saying {
    inner: Fake,
    has: Result<bool, SourceError>,
    asked: AskedNext,
}

#[async_trait::async_trait]
impl Source for Saying {
    fn descriptor(&self) -> &'static crate::sources::Descriptor {
        self.inner.descriptor()
    }
    async fn measure(&self, cx: &Cx, served: &Served) -> Option<f64> {
        self.inner.measure(cx, served).await
    }
    async fn carries(&self, cx: &Cx, show: &ShowQuery, audio: Audio) -> Result<bool, SourceError> {
        self.inner.carries(cx, show, audio).await
    }
    async fn survey(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        audio: Audio,
        ceiling: Ceiling,
    ) -> Result<Survey, SourceError> {
        self.inner.survey(cx, show, audio, ceiling).await
    }
    async fn resolve(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        ask: &EpisodeAsk,
    ) -> Result<Served, SourceError> {
        self.inner.resolve(cx, show, ask).await
    }
    async fn has_episode(
        &self,
        cx: &Cx,
        _: &ShowQuery,
        _: Audio,
        episode: u32,
        _: std::time::Duration,
    ) -> Result<bool, SourceError> {
        self.asked.lock().expect("the log").push((episode, *cx));
        self.has.clone()
    }
}

struct Sites {
    seats: Vec<Seat>,
    asked_next: Vec<AskedNext>,
}

impl Sites {
    fn asked_next(&self, i: usize) -> Vec<u32> {
        self.asked_next[i]
            .lock()
            .expect("the log")
            .iter()
            .map(|(e, _)| *e)
            .collect()
    }
}

fn sites(log: &Arc<Mutex<Log>>, files: [Answer; 3], has: Result<bool, SourceError>) -> Sites {
    let mut asked_next = Vec::new();
    let seats = ORDER
        .iter()
        .zip(files)
        .map(|(id, answer)| {
            let asked = Arc::new(Mutex::new(Vec::new()));
            asked_next.push(Arc::clone(&asked));
            Seat {
                source: Arc::new(Saying {
                    inner: Fake::new(*id, answer, log),
                    has: has.clone(),
                    asked,
                }),
                usable: true,
                trial_due: false,
            }
        })
        .collect();
    Sites { seats, asked_next }
}

/// The show with Kitsu's length of each episode at `minutes`.
fn lasting(minutes: u32) -> ShowQuery {
    let mut show = show();
    for facts in &mut show.episodes {
        facts.length_minutes = std::num::NonZeroU32::new(minutes);
    }
    show
}

async fn play_on(pool: &SqlitePool, seats: &[Seat], show: &ShowQuery, cx: Cx) -> Played {
    let ask = ask("1");
    let asked = Asked {
        show,
        ask: &ask,
        cx,
        copies: Copies::FallBack,
    };
    run(pool, seats, &asked, &mut |_| {}).await.expect("served")
}

fn kept(pool: &SqlitePool, id: SourceId) -> Vec<Join> {
    joins::kept(pool, &ShowScope::new(id, "7", Audio::Sub))
}

fn gintama_files() -> [Answer; 3] {
    [
        serve(Some(GINTAMA)),
        serve(Some(GINTAMA + 1.0)),
        serve(None),
    ]
}

const GINTAMA_JOIN: Join = Join {
    first: 1,
    last: 2,
    secs: 2_868,
    split: 1_440,
};

#[tokio::test]
async fn a_long_file_as_long_as_two_episodes_with_nothing_at_the_second_holds_both() {
    let (pool, log) = (pool(), log());
    let sites = sites(&log, gintama_files(), Ok(false));
    let played = play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    assert_eq!(played.source, ORDER[0]);
    assert_eq!(kept(&pool, ORDER[0]), vec![GINTAMA_JOIN]);
    assert!(
        kept(&pool, ORDER[1]).is_empty(),
        "kept by the source that served"
    );
    assert_eq!(
        sites.asked_next(0),
        vec![2],
        "one question, of the next episode"
    );
    assert!(sites.asked_next(1).is_empty());
    let (_, cx) = sites.asked_next[0].lock().expect("the log")[0];
    assert_eq!(cx, PLAY, "asked as the play is");
}

#[tokio::test]
async fn a_prepared_play_asks_the_next_episode_as_a_prepared_play() {
    let (pool, log) = (pool(), log());
    let sites = sites(&log, gintama_files(), Ok(false));
    let preparing = Cx {
        class: crate::sources::RequestClass::Preparing,
        ..PLAY
    };
    play_on(&pool, &sites.seats, &lasting(24), preparing).await;
    let (_, cx) = sites.asked_next[0].lock().expect("the log")[0];
    assert_eq!(cx, preparing);
}

#[tokio::test]
async fn daimas_long_premiere_is_not_joined_and_asks_nothing_more() {
    let (pool, log) = (pool(), log());
    let sites = sites(
        &log,
        [serve(Some(DAIMA)), serve(Some(DAIMA)), serve(None)],
        Ok(false),
    );
    play_on(&pool, &sites.seats, &lasting(23), PLAY).await;
    assert!(kept(&pool, ORDER[0]).is_empty());
    assert!(
        sites.asked_next(0).is_empty(),
        "no page for the next episode"
    );
}

#[tokio::test]
async fn a_source_that_has_the_next_episode_holds_no_join() {
    let (pool, log) = (pool(), log());
    let sites = sites(&log, gintama_files(), Ok(true));
    play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    assert!(kept(&pool, ORDER[0]).is_empty());
}

#[tokio::test]
async fn a_source_that_cannot_say_holds_no_join() {
    let (pool, log) = (pool(), log());
    let sites = sites(&log, gintama_files(), Err(SourceError::Inconclusive));
    play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    assert!(kept(&pool, ORDER[0]).is_empty());
}

#[tokio::test]
async fn a_source_that_cannot_say_holds_the_join_another_source_keeps_for_a_file_as_long() {
    // The second source keeps its file of 1 as holding 2, as long as
    // the one served: that file and Kitsu's lengths are the evidence the
    // source that served cannot give, as a source with a list of its own never can.
    let (pool, log) = (pool(), log());
    joins::record(
        &pool,
        &ShowScope::new(ORDER[1], "7", Audio::Sub),
        GINTAMA_JOIN,
    );
    let sites = sites(&log, gintama_files(), Err(SourceError::Inconclusive));
    let played = play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    assert_eq!(played.source, ORDER[0]);
    assert_eq!(kept(&pool, ORDER[0]), vec![GINTAMA_JOIN]);
}

#[tokio::test]
async fn a_source_that_did_not_answer_holds_no_join_another_source_keeps() {
    // A site that failed this once may still list 2: the source is asked
    // again at its next play, rather than kept as holding 2 for 30 days.
    let (pool, log) = (pool(), log());
    joins::record(
        &pool,
        &ShowScope::new(ORDER[1], "7", Audio::Sub),
        GINTAMA_JOIN,
    );
    let down = Err(SourceError::Unreachable(crate::error::AniError::Network));
    let sites = sites(&log, gintama_files(), down);
    play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    assert!(kept(&pool, ORDER[0]).is_empty());
}

#[tokio::test]
async fn another_sources_join_for_a_file_of_another_length_is_not_held() {
    let (pool, log) = (pool(), log());
    joins::record(
        &pool,
        &ShowScope::new(ORDER[1], "7", Audio::Sub),
        Join {
            secs: 3_600,
            ..GINTAMA_JOIN
        },
    );
    let sites = sites(&log, gintama_files(), Err(SourceError::Inconclusive));
    play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    assert!(kept(&pool, ORDER[0]).is_empty());
}

#[tokio::test]
async fn without_kitsus_length_of_the_next_episode_nothing_is_joined() {
    let (pool, log) = (pool(), log());
    let sites = sites(&log, gintama_files(), Ok(false));
    let mut show = lasting(24);
    show.episodes.retain(|facts| facts.number != 2);
    play_on(&pool, &sites.seats, &show, PLAY).await;
    assert!(kept(&pool, ORDER[0]).is_empty());
    assert!(sites.asked_next(0).is_empty());
}

#[tokio::test]
async fn a_long_file_nobody_confirms_is_not_joined() {
    let (pool, log) = (pool(), log());
    let sites = sites(
        &log,
        [serve(Some(GINTAMA)), serve(None), serve(None)],
        Ok(false),
    );
    play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    assert!(kept(&pool, ORDER[0]).is_empty());
    assert!(sites.asked_next(0).is_empty());
}

#[tokio::test]
async fn a_join_kept_before_asks_nothing_again() {
    let (pool, log) = (pool(), log());
    let sites = sites(&log, gintama_files(), Ok(false));
    play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    assert_eq!(
        sites.asked_next(0),
        vec![2],
        "asked on the first play alone"
    );
    assert_eq!(kept(&pool, ORDER[0]), vec![GINTAMA_JOIN]);
}

#[tokio::test]
async fn a_file_near_kitsus_length_drops_the_join_kept_for_it() {
    let (pool, log) = (pool(), log());
    let scope = ShowScope::new(ORDER[0], "7", Audio::Sub);
    joins::record(&pool, &scope, GINTAMA_JOIN);
    let sites = sites(
        &log,
        [serve(Some(NEAR)), serve(None), serve(None)],
        Ok(false),
    );
    play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    assert!(kept(&pool, ORDER[0]).is_empty());
}

#[tokio::test]
async fn a_file_found_wrong_drops_the_join_kept_for_it() {
    let (pool, log) = (pool(), log());
    let scope = ShowScope::new(ORDER[0], "7", Audio::Sub);
    joins::record(&pool, &scope, GINTAMA_JOIN);
    let sites = sites(
        &log,
        [serve(Some(85.0 * 60.0)), serve(Some(NEAR)), serve(None)],
        Ok(false),
    );
    let played = play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    assert_eq!(played.source, ORDER[1]);
    assert!(kept(&pool, ORDER[0]).is_empty());
    let spot = notes::Spot {
        source: ORDER[0],
        kitsu_id: "7".into(),
        audio: Audio::Sub,
        at: String::new(),
        episode: 1,
    };
    assert!(notes::read(&pool, &spot).bad(crate::sources::facts::now()));
}

#[tokio::test]
async fn a_source_that_has_the_next_episode_is_asked_once_and_not_again() {
    let (pool, log) = (pool(), log());
    let sites = sites(&log, gintama_files(), Ok(true));
    play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    assert_eq!(
        sites.asked_next(0),
        vec![2],
        "the file found holding its own episode alone is kept so"
    );
    assert!(kept(&pool, ORDER[0]).is_empty());
}

#[tokio::test]
async fn a_source_that_could_not_say_is_asked_again_at_the_next_play() {
    let (pool, log) = (pool(), log());
    let sites = sites(&log, gintama_files(), Err(SourceError::Inconclusive));
    play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    play_on(&pool, &sites.seats, &lasting(24), PLAY).await;
    assert_eq!(sites.asked_next(0), vec![2, 2], "nothing was learned");
}

proptest::proptest! {
    /// A join keeps its two episodes, the file's length to the nearest
    /// second, and Kitsu's length of its first as where the next begins.
    #[test]
    fn a_join_keeps_the_measured_length_to_the_second(
        first in 1u32..100,
        secs in 0.0f64..20_000.0,
        minutes in 1u32..200,
    ) {
        let made = super::joined::join(first, first + 1, secs, minutes);
        proptest::prop_assert_eq!(made.first, first);
        proptest::prop_assert_eq!(made.last, first + 1);
        proptest::prop_assert!((f64::from(made.secs) - secs).abs() <= 0.5);
        proptest::prop_assert_eq!(made.split, minutes * 60);
    }

    /// A length past what a second count holds is kept as the most it
    /// holds, and a negative one as none.
    #[test]
    fn a_join_clamps_a_length_out_of_range(secs in proptest::prop_oneof![-1.0e12f64..0.0, 5.0e9f64..1.0e15]) {
        let made = super::joined::join(1, 2, secs, 24);
        let want = if secs < 0.0 { 0 } else { u32::MAX };
        proptest::prop_assert_eq!(made.secs, want);
    }
}

#[path = "run_joined_table_test.rs"]
mod table;
