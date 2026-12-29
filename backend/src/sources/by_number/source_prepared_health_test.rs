//! A play the app prepares (the player's next episode, an episode a
//! page warms ahead of a click, the dub's sampled check) has nobody
//! waiting on it: its site failing rests nothing, as a card's check's
//! does. The play still hears the failure, and a site answering it
//! still counts as an answer.

use super::tests::{open, pool, show, source, Site};
use crate::error::AniError;
use crate::sources::health::{self, Health};
use crate::sources::registry::ORDER;
use crate::sources::{Audio, EpisodeAsk, Filing, RequestClass, Source, SourceError};

fn ask(episode: &str) -> EpisodeAsk {
    EpisodeAsk {
        episode: episode.into(),
        audio: Audio::Sub,
        quality: "best".into(),
        version: None,
        captions: crate::sources::contract::Captions::default(),
        budget: crate::sources::contract::Budget::default(),
    }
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
async fn a_prepared_play_the_site_fails_rests_nothing() {
    for (error, times) in failures() {
        let pool = pool();
        let site = Site::down(error.clone());
        let s = source(&site, &pool);
        for _ in 0..times {
            let played = s
                .resolve(
                    &open(RequestClass::Preparing),
                    &show(Filing::Alone),
                    &ask("3"),
                )
                .await;
            assert!(
                matches!(played, Err(SourceError::Unreachable(_))),
                "{error:?}: {played:?}"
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
async fn the_same_failures_on_a_play_a_viewer_waits_on_rest_the_site() {
    for (error, times) in failures() {
        let pool = pool();
        let site = Site::down(error.clone());
        let s = source(&site, &pool);
        for _ in 0..times {
            let _ = s
                .resolve(
                    &open(RequestClass::ViewerPlay),
                    &show(Filing::Alone),
                    &ask("3"),
                )
                .await;
        }
        assert!(
            matches!(health::kept(&pool, ORDER[0]), Health::Down { .. }),
            "{error:?}: {:?}",
            health::kept(&pool, ORDER[0])
        );
    }
}

#[tokio::test]
async fn a_prepared_play_the_site_answers_brings_a_resting_source_up() {
    let pool = pool();
    let failing = Site::down(AniError::Network);
    let _ = source(&failing, &pool)
        .resolve(
            &open(RequestClass::ViewerPlay),
            &show(Filing::Alone),
            &ask("3"),
        )
        .await;
    assert!(matches!(health::kept(&pool, ORDER[0]), Health::Down { .. }));
    let up = Site::carrying(Audio::Sub, 1..=12);
    source(&up, &pool)
        .resolve(
            &open(RequestClass::Preparing),
            &show(Filing::Alone),
            &ask("3"),
        )
        .await
        .expect("served");
    assert!(matches!(
        health::kept(&pool, ORDER[0]),
        Health::Up {
            misses: 0,
            slow: 0,
            ..
        }
    ));
}
