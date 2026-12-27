//! A source asked by number as a play's plan asks it: within the budget
//! the play gives it, with its notes where the plan reads them, and its
//! file measured.

use std::sync::Arc;
use std::time::Duration;

use super::tests::{page, pool, show, source, stream, Site, ENTRY, KITSU, T0};
use crate::error::AniError;
use crate::scraper::direct::Staged;
use crate::scraper::provider::ResolvedStream;
use crate::sources::by_number::site::Pages;
use crate::sources::health::{self, Health};
use crate::sources::notes::{self, Spot};
use crate::sources::registry::ORDER;
use crate::sources::{Audio, Budget, Captions, EpisodeAsk, Filing, Source, SourceError};

fn ask(episode: &str, within: Duration) -> EpisodeAsk {
    EpisodeAsk {
        episode: episode.into(),
        audio: Audio::Sub,
        quality: "best".into(),
        version: None,
        captions: Captions::default(),
        budget: Budget {
            first_answer: None,
            total: within,
        },
    }
}

/// A site whose page answers after `page`, whose "has" answers after
/// `has`, and whose files measure `length`.
struct Slow {
    page: Option<Duration>,
    has: Option<Duration>,
    length: Option<f64>,
}

async fn after(wait: Option<Duration>) {
    match wait {
        Some(wait) => tokio::time::sleep(wait).await,
        None => std::future::pending().await,
    }
}

#[async_trait::async_trait]
impl Pages for Slow {
    async fn has(&self, _: u32, _: u32, _: Audio) -> Result<bool, AniError> {
        after(self.has).await;
        Ok(true)
    }

    async fn resolve(
        &self,
        _: u32,
        episode: u32,
        _: Audio,
        _: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        after(self.page).await;
        Ok((episode != 3).then(|| stream(episode)))
    }

    async fn length(&self, _: &ResolvedStream) -> Option<f64> {
        self.length
    }
}

/// `answer`, or a failed test when it never comes: a source that never
/// returns is a defect this file looks for, not a hang.
async fn settled<T>(answer: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(600), answer)
        .await
        .expect("the source returned")
}

fn slow(pages: Slow, pool: &crate::cache::SqlitePool) -> super::ByNumber {
    let pages: Arc<dyn Pages> = Arc::new(pages);
    super::ByNumber::new(ORDER[0].descriptor(), pages, pool.clone()).with_clock(super::tests::clock)
}

#[tokio::test(start_paused = true)]
async fn a_page_that_does_not_answer_within_the_budget_twice_in_a_row_is_the_site_down() {
    let pool = pool();
    let source = slow(
        Slow {
            page: None,
            has: Some(Duration::ZERO),
            length: None,
        },
        &pool,
    );
    let started = tokio::time::Instant::now();
    let failed = settled(source.resolve(
        &page(),
        &show(Filing::Alone),
        &ask("5", Duration::from_secs(6)),
    ))
    .await
    .expect_err("cut");
    assert_eq!(started.elapsed(), Duration::from_secs(6));
    assert!(
        matches!(failed, SourceError::Unreachable(AniError::Timeout)),
        "{failed:?}"
    );
    // One slow answer: counted, not yet a rest.
    assert!(matches!(
        health::kept(&pool, ORDER[0]),
        Health::Up { slow: 1, .. }
    ));
    settled(source.resolve(
        &page(),
        &show(Filing::Alone),
        &ask("5", Duration::from_secs(6)),
    ))
    .await
    .expect_err("cut again");
    assert!(matches!(health::kept(&pool, ORDER[0]), Health::Down { .. }));
}

#[tokio::test(start_paused = true)]
async fn the_question_after_a_no_shares_the_same_budget() {
    let pool = pool();
    let source = slow(
        Slow {
            page: Some(Duration::from_secs(4)),
            has: None,
            length: None,
        },
        &pool,
    );
    let started = tokio::time::Instant::now();
    let failed = settled(source.resolve(
        &page(),
        &show(Filing::Alone),
        &ask("3", Duration::from_secs(6)),
    ))
    .await
    .expect_err("cut");
    assert_eq!(started.elapsed(), Duration::from_secs(6));
    assert!(matches!(failed, SourceError::Unreachable(_)), "{failed:?}");
}

#[tokio::test(start_paused = true)]
async fn a_page_within_the_budget_serves() {
    let pool = pool();
    let source = slow(
        Slow {
            page: Some(Duration::from_secs(5)),
            has: None,
            length: None,
        },
        &pool,
    );
    let served = source
        .resolve(
            &page(),
            &show(Filing::Alone),
            &ask("5", Duration::from_secs(6)),
        )
        .await
        .expect("served");
    assert_eq!(served.stream, stream(5));
}

#[tokio::test]
async fn the_file_is_measured_through_the_site() {
    let pool = pool();
    let source = slow(
        Slow {
            page: Some(Duration::ZERO),
            has: Some(Duration::ZERO),
            length: Some(1_440.0),
        },
        &pool,
    );
    let served = source
        .resolve(
            &page(),
            &show(Filing::Alone),
            &ask("5", Duration::from_secs(6)),
        )
        .await
        .expect("served");
    assert_eq!(source.measure(&page(), &served).await, Some(1_440.0));
}

#[tokio::test]
async fn its_notes_are_kept_where_the_plan_reads_them() {
    // On a shared entry the show starts at the entry's third episode:
    // the site's "no" for the show's episode 3 is noted at the place
    // the source numbers from, which is where `spot` points.
    let site = Site::carrying(Audio::Sub, 1..=4);
    let pool = pool();
    let show = show(Filing::Shared { lead: 2, count: 3 });
    let source = source(&site, &pool);
    let missed = source
        .resolve(&page(), &show, &ask("3", Duration::from_secs(6)))
        .await;
    assert!(
        matches!(missed, Err(SourceError::NoSuchEpisode)),
        "{missed:?}"
    );
    let spot = source.spot(&show, Audio::Sub, 3).expect("a spot");
    assert_eq!(spot.source, ORDER[0]);
    assert_eq!(spot.kitsu_id, KITSU);
    assert_ne!(spot.at, "", "numbered from the show's place on {ENTRY}");
    assert!(notes::read(&pool, &spot).not_there(T0));
}

#[test]
fn a_show_with_no_place_to_number_from_has_no_spot() {
    let source = source(&Site::carrying(Audio::Sub, 1..=4), &pool());
    let unnumbered = crate::sources::ShowQuery {
        mal_id: None,
        ..show(Filing::NoEntry)
    };
    assert_eq!(source.spot(&unnumbered, Audio::Sub, 1), None::<Spot>);
    let shared = show(Filing::Shared { lead: 2, count: 3 });
    assert_eq!(
        source.spot(&shared, Audio::Sub, 4),
        None,
        "past the show's part"
    );
}
