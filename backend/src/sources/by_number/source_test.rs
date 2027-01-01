//! A source asked by number: what it asks its site, what it answers,
//! and what it keeps, through a site that answers from a table and
//! counts what it was asked.

use std::sync::{Arc, Mutex};

use super::*;
use crate::error::AniError;
use crate::scraper::direct::{Stage, Staged};
use crate::scraper::provider::ResolvedStream;
use crate::sources::by_number::kept;
use crate::sources::by_number::reach::REASK_SECS;
use crate::sources::by_number::site::Pages;
use crate::sources::by_number::walk::MAX_ASKS;
use crate::sources::facts::ShowScope;
use crate::sources::health::{self, Health};
use crate::sources::notes;
use crate::sources::registry::ORDER;
use crate::sources::{
    Audio, Ceiling, Cx, Filing, RequestClass, ShowQuery, SiteAccess, Source, SourceError,
};

pub(super) const ENTRY: u32 = 21;
pub(super) const KITSU: &str = "12";
pub(super) const T0: u64 = 2_000_000_000;

thread_local! {
    static NOW: std::cell::Cell<u64> = const { std::cell::Cell::new(T0) };
}

pub(super) fn clock() -> u64 {
    NOW.with(std::cell::Cell::get)
}

pub(super) fn set_now(now: u64) {
    NOW.with(|n| n.set(now));
}

/// A site answering from a table: the entry's episodes it has in each
/// audio, a failure for every request when it is down, or for the
/// episodes it fails at, and what each resolve's stream stage does.
#[derive(Default)]
pub(super) struct Site {
    pub has: Mutex<Vec<(u32, Audio)>>,
    pub down: Mutex<Option<AniError>>,
    pub fails_at: Mutex<Vec<u32>>,
    pub stream_fails: Mutex<Option<AniError>>,
    pub asked: Mutex<Vec<(u32, u32, Audio)>>,
}

impl Site {
    pub(super) fn carrying(audio: Audio, episodes: impl IntoIterator<Item = u32>) -> Arc<Self> {
        let site = Self::default();
        *site.has.lock().unwrap() = episodes.into_iter().map(|e| (e, audio)).collect();
        Arc::new(site)
    }

    pub(super) fn down(error: AniError) -> Arc<Self> {
        let site = Self::default();
        *site.down.lock().unwrap() = Some(error);
        Arc::new(site)
    }

    pub(super) fn asked(&self) -> Vec<u32> {
        self.asked
            .lock()
            .unwrap()
            .iter()
            .map(|(_, e, _)| *e)
            .collect()
    }

    pub(super) fn requests(&self) -> usize {
        self.asked.lock().unwrap().len()
    }

    fn answer(&self, entry: u32, episode: u32, audio: Audio) -> Result<bool, AniError> {
        self.asked.lock().unwrap().push((entry, episode, audio));
        if let Some(error) = self.down.lock().unwrap().clone() {
            return Err(error);
        }
        if self.fails_at.lock().unwrap().contains(&episode) {
            return Err(AniError::Timeout);
        }
        Ok(entry == ENTRY && self.has.lock().unwrap().contains(&(episode, audio)))
    }
}

pub(super) fn stream(episode: u32) -> ResolvedStream {
    ResolvedStream {
        url: format!("https://cdn.example/{episode}/master.m3u8"),
        referer: None,
        subtitles: Vec::new(),
        read_from: Default::default(),
        separate_audio: false,
    }
}

#[async_trait::async_trait]
impl Pages for Site {
    async fn has(&self, entry: u32, episode: u32, audio: Audio) -> Result<bool, AniError> {
        self.answer(entry, episode, audio)
    }

    async fn resolve(
        &self,
        entry: u32,
        episode: u32,
        audio: Audio,
        _quality: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        let has = self.answer(entry, episode, audio).map_err(|error| Staged {
            stage: Stage::Page,
            error,
        })?;
        if !has {
            return Ok(None);
        }
        if let Some(error) = self.stream_fails.lock().unwrap().clone() {
            return Err(Staged {
                stage: Stage::Stream,
                error,
            });
        }
        Ok(Some(stream(episode)))
    }
}

pub(super) fn pool() -> crate::cache::SqlitePool {
    crate::cache::open_in_memory().expect("in-memory cache")
}

pub(super) fn source(site: &Arc<Site>, pool: &crate::cache::SqlitePool) -> ByNumber {
    let pages: Arc<dyn Pages> = site.clone();
    ByNumber::new(ORDER[0].descriptor(), pages, pool.clone()).with_clock(clock)
}

pub(super) fn show(filing: Filing) -> ShowQuery {
    ShowQuery {
        kitsu_id: KITSU.into(),
        title: "A show".into(),
        aliases: Vec::new(),
        mal_id: Some(ENTRY),
        episode_count: Some(12),
        year: Some(2001),
        subtype: Some("TV".into()),
        status: Some("finished".into()),
        filing,
        episodes: Vec::new(),
    }
}

pub(super) fn open(class: RequestClass) -> Cx {
    Cx {
        class,
        site: SiteAccess::Open,
    }
}

pub(super) fn closed() -> Cx {
    Cx {
        class: RequestClass::ShowPage,
        site: SiteAccess::Closed,
    }
}

pub(super) fn page() -> Cx {
    open(RequestClass::ShowPage)
}

pub(super) fn scope() -> ShowScope<'static> {
    ShowScope::new(ORDER[0], KITSU, Audio::Sub)
}

/// Every row the cache holds.
pub(super) fn rows(pool: &crate::cache::SqlitePool) -> Vec<String> {
    crate::cache::meta_cache_entries_prefix(pool, "")
        .expect("rows")
        .into_iter()
        .map(|(key, _)| key)
        .collect()
}

fn reach_of(survey: Result<crate::sources::Survey, SourceError>) -> Option<u32> {
    survey.expect("surveyed").reach
}

#[tokio::test]
async fn a_show_with_no_number_is_not_carried_and_nothing_is_asked() {
    for filing in [Filing::NoEntry, Filing::Unexplained] {
        let site = Site::carrying(Audio::Sub, 1..=12);
        let pool = pool();
        let s = source(&site, &pool);
        let mut no_number = show(filing);
        assert!(matches!(
            s.carries(&page(), &no_number, Audio::Sub).await,
            Err(SourceError::NotCarried)
        ));
        assert!(matches!(
            s.survey(&page(), &no_number, Audio::Sub, Ceiling::Count(12))
                .await,
            Err(SourceError::NotCarried)
        ));
        no_number.mal_id = None;
        no_number.filing = Filing::Alone;
        assert!(matches!(
            s.survey(&page(), &no_number, Audio::Sub, Ceiling::Count(12))
                .await,
            Err(SourceError::NotCarried)
        ));
        assert_eq!(site.requests(), 0);
        assert!(rows(&pool).is_empty(), "{:?}", rows(&pool));
    }
}

#[tokio::test]
async fn a_show_whose_filing_was_not_read_settles_nothing_and_nothing_is_asked_or_kept() {
    // AniList down, nothing kept: the catalogue could not say where
    // the show sits on its entry.
    let site = Site::down(AniError::Network);
    let pool = pool();
    let s = source(&site, &pool);
    let unread = show(Filing::Unread);
    for cx in [page(), closed(), open(RequestClass::Recheck)] {
        assert!(matches!(
            s.carries(&cx, &unread, Audio::Sub).await,
            Err(SourceError::Inconclusive)
        ));
        assert!(matches!(
            s.survey(&cx, &unread, Audio::Sub, Ceiling::Count(12)).await,
            Err(SourceError::Inconclusive)
        ));
    }
    // The card and batch reads hand over a show with nothing read.
    let mut bare = show(Filing::Unread);
    bare.mal_id = None;
    assert!(matches!(
        s.survey(&closed(), &bare, Audio::Sub, Ceiling::Unknown)
            .await,
        Err(SourceError::Inconclusive)
    ));
    assert_eq!(site.requests(), 0);
    // No "not carried", no health.
    assert!(rows(&pool).is_empty(), "{:?}", rows(&pool));
    assert_eq!(health::kept(&pool, ORDER[0]), Health::default());
}

#[tokio::test]
async fn surveying_a_show_the_site_does_not_carry_costs_the_ceiling_and_the_first_episode() {
    let site = Site::carrying(Audio::Sub, []);
    let pool = pool();
    let s = source(&site, &pool);
    let answer = s
        .survey(
            &page(),
            &show(Filing::Alone),
            Audio::Sub,
            Ceiling::Count(1_180),
        )
        .await;
    assert!(matches!(answer, Err(SourceError::NotCarried)), "{answer:?}");
    assert_eq!(site.asked(), vec![1_180, 1]);
    assert_eq!(kept::carried(&pool, &scope(), ENTRY, T0), Some(false));
    // Kept: the next survey asks nothing, whatever its ceiling.
    let again = s
        .survey(&page(), &show(Filing::Alone), Audio::Sub, Ceiling::Unknown)
        .await;
    assert!(matches!(again, Err(SourceError::NotCarried)), "{again:?}");
    assert!(matches!(
        s.carries(&page(), &show(Filing::Alone), Audio::Sub).await,
        Ok(false)
    ));
    assert_eq!(site.requests(), 2);
}

#[tokio::test]
async fn a_show_the_site_carries_to_its_count_costs_one_request_and_is_then_kept() {
    let site = Site::carrying(Audio::Sub, 1..=12);
    let pool = pool();
    let s = source(&site, &pool);
    let finished = show(Filing::Alone);
    assert_eq!(
        reach_of(
            s.survey(&page(), &finished, Audio::Sub, Ceiling::Count(12))
                .await
        ),
        Some(12)
    );
    assert_eq!(site.asked(), vec![12]);
    assert_eq!(kept::carried(&pool, &scope(), ENTRY, T0), Some(true));
    // Covered: asked nothing again, open or closed.
    assert_eq!(
        reach_of(
            s.survey(&page(), &finished, Audio::Sub, Ceiling::Count(12))
                .await
        ),
        Some(12)
    );
    assert_eq!(
        reach_of(
            s.survey(&closed(), &finished, Audio::Sub, Ceiling::Count(12))
                .await
        ),
        Some(12)
    );
    assert!(matches!(
        s.carries(&page(), &finished, Audio::Sub).await,
        Ok(true)
    ));
    assert_eq!(site.requests(), 1);
    // The other audio is a question of its own.
    let dub = s
        .survey(&page(), &finished, Audio::Dub, Ceiling::Count(12))
        .await;
    assert!(matches!(dub, Err(SourceError::NotCarried)), "{dub:?}");
}

#[tokio::test]
async fn a_closed_site_is_answered_from_what_is_kept_and_never_asked() {
    let site = Site::carrying(Audio::Sub, 1..=8);
    let pool = pool();
    let s = source(&site, &pool);
    let airing = ShowQuery {
        status: Some("current".into()),
        ..show(Filing::Alone)
    };
    // Nothing kept: nothing settled.
    let nothing = s
        .survey(&closed(), &airing, Audio::Sub, Ceiling::Hint(9))
        .await;
    assert!(
        matches!(nothing, Err(SourceError::Inconclusive)),
        "{nothing:?}"
    );
    assert!(matches!(
        s.carries(&closed(), &airing, Audio::Sub).await,
        Err(SourceError::Inconclusive)
    ));
    assert_eq!(site.requests(), 0);
    // A walk within the hour vouches for how far it went.
    assert_eq!(
        reach_of(
            s.survey(&page(), &airing, Audio::Sub, Ceiling::Hint(9))
                .await
        ),
        Some(8)
    );
    let asked = site.requests();
    set_now(T0 + REASK_SECS - 1);
    assert_eq!(
        reach_of(
            s.survey(&closed(), &airing, Audio::Sub, Ceiling::Hint(9))
                .await
        ),
        Some(8)
    );
    // An hour on, it says the show is there and not how far.
    set_now(T0 + REASK_SECS);
    assert_eq!(
        reach_of(
            s.survey(&closed(), &airing, Audio::Sub, Ceiling::Hint(9))
                .await
        ),
        None
    );
    assert_eq!(site.requests(), asked);
    set_now(T0);
}

#[tokio::test]
async fn a_check_again_closed_to_the_site_is_told_how_far_the_source_was_seen() {
    // A viewer's ask to check again reaches a source closed to it
    // only when the source cannot be asked, or its site has just
    // failed the ask: what it says then is read for what exists and
    // cannot be played now, never for what plays. So it is told how
    // far the source was seen, however long ago, where any other
    // closed read is told only what still vouches.
    let site = Site::carrying(Audio::Sub, 1..=12);
    let pool = pool();
    let s = source(&site, &pool);
    let airing = ShowQuery {
        status: Some("current".into()),
        episode_count: None,
        ..show(Filing::Alone)
    };
    let recheck = Cx {
        class: RequestClass::Recheck,
        site: SiteAccess::Closed,
    };
    assert_eq!(
        reach_of(
            s.survey(&page(), &airing, Audio::Sub, Ceiling::Unknown)
                .await
        ),
        Some(12)
    );
    let asked = site.requests();
    set_now(T0 + 30 * REASK_SECS);
    for ceiling in [Ceiling::Unknown, Ceiling::Hint(20)] {
        assert_eq!(
            reach_of(s.survey(&closed(), &airing, Audio::Sub, ceiling).await),
            None,
            "{ceiling:?}"
        );
        assert_eq!(
            reach_of(s.survey(&recheck, &airing, Audio::Sub, ceiling).await),
            Some(12),
            "{ceiling:?}"
        );
    }
    assert_eq!(site.requests(), asked);
    // A "not carried" that still stands, for a show the source was
    // never seen with, is said as it is: a "no" is never kept over a
    // reach.
    let unseen = crate::cache::open_in_memory().expect("in-memory cache");
    let s = source(&site, &unseen);
    kept::keep_not_carried(&unseen, &scope(), ENTRY, T0 + 30 * REASK_SECS);
    let denied = s
        .survey(&recheck, &airing, Audio::Sub, Ceiling::Unknown)
        .await;
    assert!(matches!(denied, Err(SourceError::NotCarried)), "{denied:?}");
    set_now(T0);
}

#[tokio::test]
async fn a_check_again_asks_the_site_whatever_is_kept() {
    let site = Site::carrying(Audio::Sub, 1..=12);
    let pool = pool();
    let s = source(&site, &pool);
    let finished = show(Filing::Alone);
    kept::keep_not_carried(&pool, &scope(), ENTRY, T0);
    let again = s
        .survey(
            &open(RequestClass::Recheck),
            &finished,
            Audio::Sub,
            Ceiling::Count(12),
        )
        .await;
    assert_eq!(reach_of(again), Some(12));
    assert_eq!(site.asked(), vec![12]);
    assert_eq!(kept::carried(&pool, &scope(), ENTRY, T0), Some(true));
    assert!(matches!(
        s.carries(&open(RequestClass::Recheck), &finished, Audio::Sub)
            .await,
        Ok(true)
    ));
    assert_eq!(site.asked(), vec![12, 1]);
}

#[tokio::test]
async fn a_check_again_asks_the_site_even_where_the_kept_reach_covers_the_count() {
    let pool = pool();
    let finished = show(Filing::Alone);
    let before = Site::carrying(Audio::Sub, 1..=12);
    source(&before, &pool)
        .survey(&page(), &finished, Audio::Sub, Ceiling::Count(12))
        .await
        .expect("surveyed");
    // The site has since lost its last two episodes. A check again is
    // what the site says now, not what was kept of it.
    let now = Site::carrying(Audio::Sub, 1..=10);
    let again = source(&now, &pool)
        .survey(
            &open(RequestClass::Recheck),
            &finished,
            Audio::Sub,
            Ceiling::Count(12),
        )
        .await;
    assert_eq!(now.asked().first(), Some(&12));
    assert_eq!(reach_of(again), Some(10));
    // What is kept only widens: a source that briefly loses an
    // episode does not take it away, so the next check that is not
    // a check again is answered with what it was seen with.
    assert_eq!(
        kept::reach(&pool, &scope(), ENTRY).map(|r| r.through),
        Some(12)
    );
    let next = source(&now, &pool)
        .survey(&page(), &finished, Audio::Sub, Ceiling::Count(12))
        .await;
    assert_eq!(reach_of(next), Some(12));
}

#[tokio::test]
async fn a_check_again_that_finds_nothing_does_not_take_away_what_was_seen() {
    let pool = pool();
    let finished = show(Filing::Alone);
    let before = Site::carrying(Audio::Sub, 1..=12);
    source(&before, &pool)
        .survey(&page(), &finished, Audio::Sub, Ceiling::Count(12))
        .await
        .expect("surveyed");
    // The site briefly answers its card for everything. The check
    // again is told so; what was seen is not taken away.
    let blank = Site::carrying(Audio::Sub, []);
    let s = source(&blank, &pool);
    let again = s
        .survey(
            &open(RequestClass::Recheck),
            &finished,
            Audio::Sub,
            Ceiling::Count(12),
        )
        .await;
    assert!(matches!(again, Err(SourceError::NotCarried)), "{again:?}");
    let carried = s
        .carries(&open(RequestClass::Recheck), &finished, Audio::Sub)
        .await;
    assert!(matches!(carried, Ok(false)), "{carried:?}");
    let next = s
        .survey(&page(), &finished, Audio::Sub, Ceiling::Count(12))
        .await;
    assert_eq!(reach_of(next), Some(12));
}

#[tokio::test]
async fn a_site_that_fails_counts_against_the_source_and_overwrites_nothing_kept() {
    let pool = pool();
    let up = Site::carrying(Audio::Sub, 1..=6);
    let airing = ShowQuery {
        status: Some("current".into()),
        ..show(Filing::Alone)
    };
    source(&up, &pool)
        .survey(&page(), &airing, Audio::Sub, Ceiling::Hint(6))
        .await
        .expect("surveyed");
    let kept_rows = crate::cache::meta_cache_entries_prefix(&pool, "").expect("rows");
    let down = Site::down(AniError::Network);
    let s = source(&down, &pool);
    let failed = s
        .survey(&page(), &airing, Audio::Sub, Ceiling::Hint(7))
        .await;
    assert!(
        matches!(failed, Err(SourceError::Unreachable(AniError::Network))),
        "{failed:?}"
    );
    assert!(matches!(health::kept(&pool, ORDER[0]), Health::Down { .. }));
    let mut after = crate::cache::meta_cache_entries_prefix(&pool, "").expect("rows");
    after.retain(|(key, _)| !key.starts_with(crate::cache::families::SOURCE_HEALTH));
    assert_eq!(after, kept_rows);
}

#[tokio::test]
async fn an_answer_that_is_not_the_sites_failure_settles_nothing_and_counts_for_nothing() {
    for error in [
        AniError::Upstream { status: 400 },
        AniError::GateRefused,
        AniError::Upstream { status: 404 },
    ] {
        let pool = pool();
        let site = Site::down(error.clone());
        let answer = source(&site, &pool)
            .survey(
                &page(),
                &show(Filing::Alone),
                Audio::Sub,
                Ceiling::Count(12),
            )
            .await;
        assert!(
            matches!(answer, Err(SourceError::Inconclusive)),
            "{error:?}: {answer:?}"
        );
        assert!(rows(&pool).is_empty(), "{error:?}: {:?}", rows(&pool));
    }
}

#[tokio::test]
async fn a_failure_that_may_pass_takes_the_source_down_on_the_third_in_a_row() {
    let pool = pool();
    let site = Site::down(AniError::Upstream { status: 503 });
    let s = source(&site, &pool);
    for _ in 0..2 {
        let _ = s
            .survey(
                &page(),
                &show(Filing::Alone),
                Audio::Sub,
                Ceiling::Count(12),
            )
            .await;
        assert!(matches!(health::kept(&pool, ORDER[0]), Health::Up { .. }));
    }
    let _ = s
        .survey(
            &page(),
            &show(Filing::Alone),
            Audio::Sub,
            Ceiling::Count(12),
        )
        .await;
    assert!(matches!(health::kept(&pool, ORDER[0]), Health::Down { .. }));
}

#[tokio::test]
async fn a_show_sharing_its_entry_is_asked_for_its_own_part_of_it() {
    // The entry's episodes 3 to 5 are this show's 1 to 3.
    let site = Site::carrying(Audio::Sub, 1..=5);
    let pool = pool();
    let s = source(&site, &pool);
    let shared = show(Filing::Shared { lead: 2, count: 3 });
    assert!(matches!(
        s.carries(&page(), &shared, Audio::Sub).await,
        Ok(true)
    ));
    assert_eq!(site.asked(), vec![3]);
    // On air with nothing to go by, the walk stays inside the part.
    let airing = ShowQuery {
        status: Some("current".into()),
        ..shared
    };
    assert_eq!(
        reach_of(
            s.survey(&page(), &airing, Audio::Sub, Ceiling::Unknown)
                .await
        ),
        Some(3)
    );
    assert!(
        site.asked().iter().all(|e| (3..=5).contains(e)),
        "{:?}",
        site.asked()
    );
}

#[tokio::test]
async fn what_was_kept_of_a_show_is_not_read_once_its_place_on_the_entry_moves() {
    // Kept while the show was the entry's episodes 1 to 3; Kitsu then
    // files another part ahead of it, and its first episode is the
    // entry's fourth. What the site said of the entry's 1 to 3 says
    // nothing of the show now.
    let site = Site::carrying(Audio::Sub, 1..=3);
    let pool = pool();
    let s = source(&site, &pool);
    let first = show(Filing::Shared { lead: 0, count: 3 });
    assert_eq!(
        reach_of(
            s.survey(&page(), &first, Audio::Sub, Ceiling::Count(3))
                .await
        ),
        Some(3)
    );
    let moved = show(Filing::Shared { lead: 3, count: 3 });
    let kept = s
        .survey(&closed(), &moved, Audio::Sub, Ceiling::Count(3))
        .await;
    assert!(matches!(kept, Err(SourceError::Inconclusive)), "{kept:?}");
    let carried = s.carries(&closed(), &moved, Audio::Sub).await;
    assert!(
        matches!(carried, Err(SourceError::Inconclusive)),
        "{carried:?}"
    );
}

#[tokio::test]
async fn a_kept_reach_answers_no_further_than_the_shows_part_of_its_entry() {
    // Kept while the show was the entry's twelve episodes; Kitsu then
    // files another part after its sixth, so the show is the entry's
    // first six. Its first episode has not moved, and what was kept is
    // read, but never past its part.
    let site = Site::carrying(Audio::Sub, 1..=12);
    let pool = pool();
    let s = source(&site, &pool);
    let whole = show(Filing::Shared { lead: 0, count: 12 });
    s.survey(&page(), &whole, Audio::Sub, Ceiling::Count(12))
        .await
        .expect("surveyed");
    let part = show(Filing::Shared { lead: 0, count: 6 });
    for cx in [page(), closed()] {
        let read = s.survey(&cx, &part, Audio::Sub, Ceiling::Count(6)).await;
        assert_eq!(reach_of(read), Some(6), "{cx:?}");
    }
}

#[tokio::test]
async fn a_survey_asks_the_site_at_most_its_allowance() {
    // Every other episode missing: a walk that would go on and on.
    let site = Site::carrying(Audio::Sub, (1..=4_000).filter(|e| e % 2 == 1));
    let pool = pool();
    let airing = ShowQuery {
        status: Some("current".into()),
        ..show(Filing::Alone)
    };
    let survey = source(&site, &pool)
        .survey(&page(), &airing, Audio::Sub, Ceiling::Unknown)
        .await
        .expect("surveyed");
    assert_eq!(site.requests(), MAX_ASKS as usize);
    // What it confirmed is kept, unstamped: the next read walks on.
    let reach = kept::reach(&pool, &scope(), ENTRY).expect("kept");
    assert_eq!(survey.reach, Some(reach.through));
    assert_eq!(reach.asked_at, 0);
}

#[tokio::test]
async fn a_survey_notes_the_episodes_it_found_missing_and_keeps_its_reach() {
    let site = Site::carrying(Audio::Sub, 1..=11);
    let pool = pool();
    let survey = source(&site, &pool)
        .survey(
            &page(),
            &show(Filing::Alone),
            Audio::Sub,
            Ceiling::Count(12),
        )
        .await
        .expect("surveyed");
    assert_eq!(survey.reach, Some(11));
    assert_eq!(site.asked(), vec![12, 1, 11]);
    let at = kept::Place::from(ENTRY).named();
    assert!(crate::sources::notes::kept_at(&pool, &scope(), &at, 12).not_there(T0));
    let reach = kept::reach(&pool, &scope(), ENTRY).expect("kept");
    assert_eq!(
        (reach.through, reach.asked_to, reach.asked_at),
        (11, 12, T0)
    );
}

#[tokio::test]
async fn the_source_is_a_witness_for_its_entry() {
    use crate::foundation::witness::Witness;
    let site = Site::carrying(Audio::Sub, 1..=4);
    let pool = pool();
    let s = source(&site, &pool);
    assert_eq!(s.id(), ORDER[0]);
    assert!(matches!(s.holds(&page(), ENTRY, 4).await, Ok(true)));
    assert!(matches!(s.holds(&page(), ENTRY, 5).await, Ok(false)));
    assert_eq!(
        *site.asked.lock().unwrap(),
        vec![(ENTRY, 4, Audio::Sub), (ENTRY, 5, Audio::Sub)]
    );
    assert!(matches!(
        s.holds(&closed(), ENTRY, 4).await,
        Err(SourceError::Inconclusive)
    ));
    assert_eq!(site.requests(), 2);
    let down = Site::down(AniError::Timeout);
    let failed = source(&down, &pool).holds(&page(), ENTRY, 4).await;
    assert!(
        matches!(failed, Err(SourceError::Unreachable(_))),
        "{failed:?}"
    );
    assert!(matches!(
        health::kept(&pool, ORDER[0]),
        Health::Up { slow: 1, .. }
    ));
}

#[tokio::test]
async fn nothing_asked_of_a_show_reads_its_rating() {
    // A by-number request names an entry, an episode and an audio: the
    // show's rating is not among what the site can be asked, so a show
    // Kitsu rates for adults is asked as any other.
    let site = Site::carrying(Audio::Sub, 1..=12);
    let pool = pool();
    let adult = ShowQuery {
        title: "An adult show".into(),
        ..show(Filing::Alone)
    };
    assert_eq!(
        reach_of(
            source(&site, &pool)
                .survey(&page(), &adult, Audio::Sub, Ceiling::Count(12))
                .await
        ),
        Some(12)
    );
    assert_eq!(*site.asked.lock().unwrap(), vec![(ENTRY, 12, Audio::Sub)]);
}

#[tokio::test]
async fn checks_again_on_a_long_run_with_a_hole_and_no_count_reach_its_end() {
    // 1 to 2520 without 2048, and no count or hint: a walk from
    // nothing spends its allowance before 2520. A check again asks
    // the site for what it was seen with and walks on from there, so
    // checking again gets past where the last one stopped.
    let site = Site::carrying(Audio::Sub, (1..=2520).filter(|e| *e != 2048));
    let pool = pool();
    let s = source(&site, &pool);
    let airing = ShowQuery {
        status: Some("current".into()),
        ..show(Filing::Alone)
    };
    let mut reached = Vec::new();
    for _ in 0..3 {
        let again = s
            .survey(
                &open(RequestClass::Recheck),
                &airing,
                Audio::Sub,
                Ceiling::Unknown,
            )
            .await;
        reached.push(reach_of(again));
    }
    assert_eq!(reached.last(), Some(&Some(2520)), "{reached:?}");
}

#[tokio::test]
async fn a_check_again_whose_kept_episode_is_gone_reads_what_the_site_has_now() {
    // Seen through 40, then the site keeps only 1 to 20: the check
    // again asks for 40, hears it missing, and walks as a first visit
    // would, answering 20.
    let pool = pool();
    let airing = ShowQuery {
        status: Some("current".into()),
        ..show(Filing::Alone)
    };
    source(&Site::carrying(Audio::Sub, 1..=40), &pool)
        .survey(&page(), &airing, Audio::Sub, Ceiling::Unknown)
        .await
        .expect("surveyed");
    let now = Site::carrying(Audio::Sub, 1..=20);
    let again = source(&now, &pool)
        .survey(
            &open(RequestClass::Recheck),
            &airing,
            Audio::Sub,
            Ceiling::Unknown,
        )
        .await;
    assert_eq!(now.asked().first(), Some(&40));
    assert_eq!(reach_of(again), Some(20));
    assert_eq!(
        kept::reach(&pool, &scope(), ENTRY).map(|r| r.through),
        Some(40)
    );
}

#[tokio::test]
async fn a_check_again_asks_the_site_again_for_an_episode_it_noted_missing() {
    // A finished show of 12, seen through 12, with 5 noted missing
    // since: a check again asks the site for 5 as well as for what the
    // walk asks, so the press shows what the site has now, and the
    // note goes once the site has 5 again.
    let pool = pool();
    let finished = show(Filing::Alone);
    let site = Site::carrying(Audio::Sub, 1..=12);
    source(&site, &pool)
        .survey(&page(), &finished, Audio::Sub, Ceiling::Unknown)
        .await
        .expect("surveyed");
    notes::note_not_there_at(&pool, &scope(), "m21", 5, clock());
    let again = Site::carrying(Audio::Sub, 1..=12);
    let answered = source(&again, &pool)
        .survey(
            &open(RequestClass::Recheck),
            &finished,
            Audio::Sub,
            Ceiling::Unknown,
        )
        .await;
    assert_eq!(reach_of(answered), Some(12));
    assert!(again.asked().contains(&5), "{:?}", again.asked());
    assert!(!notes::kept_at(&pool, &scope(), "m21", 5).not_there(clock()));
}

#[tokio::test]
async fn a_check_again_keeps_the_note_of_an_episode_the_site_still_lacks() {
    // The same, with the site still missing 5: the note is written
    // again, from the press, and the episode stays held.
    let pool = pool();
    let finished = show(Filing::Alone);
    source(&Site::carrying(Audio::Sub, 1..=12), &pool)
        .survey(&page(), &finished, Audio::Sub, Ceiling::Unknown)
        .await
        .expect("surveyed");
    notes::note_not_there_at(&pool, &scope(), "m21", 5, clock() - 600);
    let again = Site::carrying(Audio::Sub, (1..=12).filter(|e| *e != 5));
    source(&again, &pool)
        .survey(
            &open(RequestClass::Recheck),
            &finished,
            Audio::Sub,
            Ceiling::Unknown,
        )
        .await
        .expect("surveyed");
    assert!(again.asked().contains(&5), "{:?}", again.asked());
    assert_eq!(
        notes::kept_at(&pool, &scope(), "m21", 5).not_there_at,
        Some(clock())
    );
}

#[tokio::test]
async fn an_episode_the_site_has_again_is_noted_there_wherever_it_was_noted_missing() {
    // 5 noted missing from another place the source numbered the show
    // from: the checks read a note from every place, so the site
    // answering it has 5 clears it there too, and the press shows it.
    let pool = pool();
    let finished = show(Filing::Alone);
    source(&Site::carrying(Audio::Sub, 1..=12), &pool)
        .survey(&page(), &finished, Audio::Sub, Ceiling::Unknown)
        .await
        .expect("surveyed");
    notes::note_not_there_at(&pool, &scope(), "m99", 5, clock());
    source(&Site::carrying(Audio::Sub, 1..=12), &pool)
        .survey(
            &open(RequestClass::Recheck),
            &finished,
            Audio::Sub,
            Ceiling::Unknown,
        )
        .await
        .expect("surveyed");
    assert_eq!(
        notes::not_there_upto(&pool, &scope(), 12, clock()),
        Vec::<u32>::new()
    );
}

#[tokio::test]
async fn a_check_again_whose_ask_for_a_noted_episode_fails_keeps_what_the_walk_heard() {
    // The walk answers, and the request for the noted 5 then fails: the
    // check again answers with the walk's reach rather than fail, and 5
    // keeps its note.
    let pool = pool();
    let finished = show(Filing::Alone);
    source(&Site::carrying(Audio::Sub, 1..=12), &pool)
        .survey(&page(), &finished, Audio::Sub, Ceiling::Unknown)
        .await
        .expect("surveyed");
    notes::note_not_there_at(&pool, &scope(), "m21", 5, clock());
    let again = Site::carrying(Audio::Sub, 1..=12);
    again.fails_at.lock().unwrap().push(5);
    let answered = source(&again, &pool)
        .survey(
            &open(RequestClass::Recheck),
            &finished,
            Audio::Sub,
            Ceiling::Unknown,
        )
        .await;
    assert_eq!(reach_of(answered), Some(12));
    assert!(again.asked().contains(&5), "{:?}", again.asked());
    assert!(notes::kept_at(&pool, &scope(), "m21", 5).not_there(clock()));
}

#[tokio::test]
async fn a_check_again_asks_nothing_noted_of_a_show_not_known_to_have_finished() {
    // On air, a note holds nothing back, so a check again asks the
    // site for no noted episode beyond its walk.
    let pool = pool();
    let airing = ShowQuery {
        status: Some("current".into()),
        ..show(Filing::Alone)
    };
    source(&Site::carrying(Audio::Sub, 1..=12), &pool)
        .survey(&page(), &airing, Audio::Sub, Ceiling::Count(12))
        .await
        .expect("surveyed");
    notes::note_not_there_at(&pool, &scope(), "m21", 5, clock());
    let again = Site::carrying(Audio::Sub, 1..=12);
    source(&again, &pool)
        .survey(
            &open(RequestClass::Recheck),
            &airing,
            Audio::Sub,
            Ceiling::Count(12),
        )
        .await
        .expect("surveyed");
    assert!(!again.asked().contains(&5), "{:?}", again.asked());
}

#[tokio::test]
async fn a_check_again_asks_a_noted_episode_its_walk_asked_once() {
    // The walk asks the reach it kept, 12, which is noted missing too:
    // it is asked once.
    let pool = pool();
    let finished = show(Filing::Alone);
    source(&Site::carrying(Audio::Sub, 1..=12), &pool)
        .survey(&page(), &finished, Audio::Sub, Ceiling::Unknown)
        .await
        .expect("surveyed");
    notes::note_not_there_at(&pool, &scope(), "m21", 12, clock());
    let again = Site::carrying(Audio::Sub, 1..=12);
    source(&again, &pool)
        .survey(
            &open(RequestClass::Recheck),
            &finished,
            Audio::Sub,
            Ceiling::Unknown,
        )
        .await
        .expect("surveyed");
    assert_eq!(
        again.asked().iter().filter(|e| **e == 12).count(),
        1,
        "{:?}",
        again.asked()
    );
}

#[tokio::test]
async fn a_check_again_asks_no_noted_episode_past_the_walks_allowance() {
    // A finished show with no count on a long run: the walk spends its
    // allowance, and no noted episode is asked past it.
    let pool = pool();
    let uncounted = ShowQuery {
        episode_count: None,
        ..show(Filing::Alone)
    };
    for episode in [3, 5, 6, 7, 9, 10, 11, 13, 14, 15] {
        notes::note_not_there_at(&pool, &scope(), "m21", episode, clock());
    }
    let site = Site::carrying(Audio::Sub, (1..=2520).filter(|e| *e != 2048));
    source(&site, &pool)
        .survey(
            &open(RequestClass::Recheck),
            &uncounted,
            Audio::Sub,
            Ceiling::Unknown,
        )
        .await
        .expect("surveyed");
    assert_eq!(site.requests(), MAX_ASKS as usize, "{:?}", site.asked());
}

#[tokio::test]
async fn a_check_again_asks_a_noted_episode_of_a_shared_entry_by_its_place_on_it() {
    // The entry's episodes 3 to 5 are this show's 1 to 3, and the
    // show's 2 is noted missing: the site is asked for the entry's 4,
    // and the note, kept at the show's place on the entry, goes.
    let pool = pool();
    let shared = show(Filing::Shared { lead: 2, count: 3 });
    source(&Site::carrying(Audio::Sub, 1..=5), &pool)
        .survey(&page(), &shared, Audio::Sub, Ceiling::Count(3))
        .await
        .expect("surveyed");
    notes::note_not_there_at(&pool, &scope(), "m21@3", 2, clock());
    let again = Site::carrying(Audio::Sub, 1..=5);
    source(&again, &pool)
        .survey(
            &open(RequestClass::Recheck),
            &shared,
            Audio::Sub,
            Ceiling::Count(3),
        )
        .await
        .expect("surveyed");
    assert!(again.asked().contains(&4), "{:?}", again.asked());
    assert!(!notes::kept_at(&pool, &scope(), "m21@3", 2).not_there(clock()));
}
