//! A card's check runs in the background: Home's rows, the search
//! page, a show page's related list, Continue's check. Its site
//! failing rests nothing; only what a viewer waits on can rest a site.
//! The card still hears the failure, which leaves its verdict not
//! known, and an answer to it still counts as the site answering.

use super::tests::{open, page, pool, show, source, Site};
use super::*;
use crate::error::AniError;
use crate::sources::health::{self, Health};
use crate::sources::registry::ORDER;
use crate::sources::{Audio, Filing, RequestClass, SourceError};

fn card() -> Cx {
    open(RequestClass::CardCheck)
}

/// The site's failures that rest it when a viewer waits on them: down
/// at once, the third that may pass, the second slow answer.
fn failures() -> [(AniError, usize); 4] {
    [
        (AniError::Network, 1),
        (AniError::Upstream { status: 403 }, 1),
        (AniError::Upstream { status: 503 }, 3),
        (AniError::Timeout, 2),
    ]
}

#[tokio::test]
async fn a_card_check_the_site_fails_rests_nothing() {
    for (error, times) in failures() {
        let pool = pool();
        let site = Site::down(error.clone());
        let s = source(&site, &pool);
        for _ in 0..times {
            let carried = s.carries(&card(), &show(Filing::Alone), Audio::Sub).await;
            assert!(
                matches!(carried, Err(SourceError::Unreachable(_))),
                "{error:?}: {carried:?}"
            );
        }
        assert_eq!(
            health::kept(&pool, ORDER[0]),
            Health::default(),
            "{error:?}"
        );
    }
}

#[tokio::test]
async fn a_card_asking_how_far_an_entry_goes_rests_nothing_when_the_site_fails() {
    for (error, times) in failures() {
        let pool = pool();
        let site = Site::down(error.clone());
        let s = source(&site, &pool);
        for _ in 0..times {
            let held = Witness::holds(&s, &card(), 21, 13).await;
            assert!(
                matches!(held, Err(SourceError::Unreachable(_))),
                "{error:?}: {held:?}"
            );
        }
        assert_eq!(
            health::kept(&pool, ORDER[0]),
            Health::default(),
            "{error:?}"
        );
    }
}

#[tokio::test]
async fn the_same_failures_a_viewer_waits_on_rest_the_site() {
    for (error, times) in failures() {
        let pool = pool();
        let site = Site::down(error.clone());
        let s = source(&site, &pool);
        for _ in 0..times {
            let _ = s.carries(&page(), &show(Filing::Alone), Audio::Sub).await;
        }
        assert!(
            matches!(health::kept(&pool, ORDER[0]), Health::Down { .. }),
            "{error:?}: {:?}",
            health::kept(&pool, ORDER[0])
        );
    }
}

#[tokio::test]
async fn a_card_check_the_site_answers_clears_a_run_of_misses() {
    let pool = pool();
    let failing = Site::down(AniError::Upstream { status: 503 });
    for _ in 0..2 {
        let _ = source(&failing, &pool)
            .carries(&page(), &show(Filing::Alone), Audio::Sub)
            .await;
    }
    assert!(matches!(
        health::kept(&pool, ORDER[0]),
        Health::Up { misses: 2, .. }
    ));
    let up = Site::carrying(Audio::Sub, 1..=12);
    let carried = source(&up, &pool)
        .carries(&card(), &show(Filing::Alone), Audio::Sub)
        .await;
    assert!(matches!(carried, Ok(true)), "{carried:?}");
    assert!(matches!(
        health::kept(&pool, ORDER[0]),
        Health::Up {
            misses: 0,
            slow: 0,
            ..
        }
    ));
}
