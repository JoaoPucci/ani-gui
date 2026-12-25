//! Whether a source asked by number has one episode: the question the
//! check for a file holding two episodes asks of the second.

use std::time::Duration;

use super::tests::{closed, open, pool, scope, show, source, Site};
use crate::error::AniError;
use crate::sources::health::{self, Health};
use crate::sources::{notes, Audio, Filing, RequestClass, Source, SourceError};

const WITHIN: Duration = Duration::from_secs(6);

#[tokio::test]
async fn a_missing_episode_is_one_page_and_is_noted_not_there() {
    let (site, pool) = (Site::carrying(Audio::Sub, [1, 3]), pool());
    let source = source(&site, &pool);
    let cx = open(RequestClass::ViewerPlay);
    let has = source
        .has_episode(&cx, &show(Filing::Alone), Audio::Sub, 2, WITHIN)
        .await;
    assert!(matches!(has, Ok(false)));
    assert_eq!(site.asked(), vec![2], "one page");
    let now = super::tests::clock();
    assert!(notes::kept_at(&pool, &scope(), "m21", 2).not_there(now));
}

#[tokio::test]
async fn an_episode_the_site_has_is_said_so() {
    let (site, pool) = (Site::carrying(Audio::Sub, [1, 2]), pool());
    let has = source(&site, &pool)
        .has_episode(
            &open(RequestClass::ViewerPlay),
            &show(Filing::Alone),
            Audio::Sub,
            2,
            WITHIN,
        )
        .await;
    assert!(matches!(has, Ok(true)));
}

#[tokio::test]
async fn a_not_there_noted_within_the_hour_answers_without_a_page() {
    let (site, pool) = (Site::carrying(Audio::Sub, [1, 2]), pool());
    notes::note_not_there_at(&pool, &scope(), "m21", 2, super::tests::clock());
    let has = source(&site, &pool)
        .has_episode(
            &open(RequestClass::ViewerPlay),
            &show(Filing::Alone),
            Audio::Sub,
            2,
            WITHIN,
        )
        .await;
    assert!(matches!(has, Ok(false)));
    assert_eq!(site.requests(), 0);
}

#[tokio::test]
async fn a_not_there_answers_nothing_for_a_show_not_known_to_have_finished() {
    // A site can list an episode just aired before its stream works:
    // on air, announced, or of a status not known, the page is asked
    // again whatever was noted within the hour.
    for status in [Some("current"), Some("upcoming"), Some("tba"), None] {
        let (site, pool) = (Site::carrying(Audio::Sub, [1, 2]), pool());
        notes::note_not_there_at(&pool, &scope(), "m21", 2, super::tests::clock());
        let show = crate::sources::ShowQuery {
            status: status.map(str::to_string),
            ..show(Filing::Alone)
        };
        let has = source(&site, &pool)
            .has_episode(
                &open(RequestClass::ViewerPlay),
                &show,
                Audio::Sub,
                2,
                WITHIN,
            )
            .await;
        assert!(matches!(has, Ok(true)), "{status:?}");
        assert_eq!(site.asked(), vec![2], "{status:?}");
    }
}

#[tokio::test]
async fn a_closed_site_settles_nothing_and_is_not_asked() {
    let (site, pool) = (Site::carrying(Audio::Sub, [1]), pool());
    let has = source(&site, &pool)
        .has_episode(&closed(), &show(Filing::Alone), Audio::Sub, 2, WITHIN)
        .await;
    assert!(matches!(has, Err(SourceError::Inconclusive)));
    assert_eq!(site.requests(), 0);
}

#[tokio::test]
async fn a_site_that_fails_counts_against_the_source_and_says_nothing_of_the_episode() {
    let (site, pool) = (Site::down(AniError::Network), pool());
    let source = source(&site, &pool);
    let has = source
        .has_episode(
            &open(RequestClass::ViewerPlay),
            &show(Filing::Alone),
            Audio::Sub,
            2,
            WITHIN,
        )
        .await;
    assert!(matches!(has, Err(SourceError::Unreachable(_))));
    let now = super::tests::clock();
    assert!(!notes::kept_at(&pool, &scope(), "m21", 2).not_there(now));
    assert!(matches!(
        health::kept(&pool, source.descriptor().id),
        Health::Down { .. }
    ));
}

#[tokio::test]
async fn a_show_with_no_number_is_not_asked() {
    let (site, pool) = (Site::carrying(Audio::Sub, [1]), pool());
    let has = source(&site, &pool)
        .has_episode(
            &open(RequestClass::ViewerPlay),
            &show(Filing::NoEntry),
            Audio::Sub,
            2,
            WITHIN,
        )
        .await;
    assert!(matches!(has, Err(SourceError::NotCarried)));
    assert_eq!(site.requests(), 0);
}

#[tokio::test]
async fn a_source_that_says_nothing_of_an_episode_settles_nothing() {
    // The contract's answer for a source that does not say.
    struct Silent;
    #[async_trait::async_trait]
    impl Source for Silent {
        fn descriptor(&self) -> &'static crate::sources::Descriptor {
            crate::sources::registry::ORDER[2].descriptor()
        }
        async fn carries(
            &self,
            _: &crate::sources::Cx,
            _: &crate::sources::ShowQuery,
            _: Audio,
        ) -> Result<bool, SourceError> {
            Err(SourceError::Inconclusive)
        }
        async fn survey(
            &self,
            _: &crate::sources::Cx,
            _: &crate::sources::ShowQuery,
            _: Audio,
            _: crate::sources::Ceiling,
        ) -> Result<crate::sources::Survey, SourceError> {
            Err(SourceError::Inconclusive)
        }
        async fn resolve(
            &self,
            _: &crate::sources::Cx,
            _: &crate::sources::ShowQuery,
            _: &crate::sources::EpisodeAsk,
        ) -> Result<crate::sources::Served, SourceError> {
            Err(SourceError::Inconclusive)
        }
    }
    let has = Silent
        .has_episode(
            &open(RequestClass::ViewerPlay),
            &show(Filing::Alone),
            Audio::Sub,
            2,
            WITHIN,
        )
        .await;
    assert!(matches!(has, Err(SourceError::Inconclusive)));
}
