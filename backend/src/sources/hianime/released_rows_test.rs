//! What a viewer's app kept before the video sources existed is what
//! hianime knows of a show on its first launch with them.
//!
//! The released app keeps one row per show and audio under
//! `availability:v<N>:<kitsu id>:<audio>`: the answer of its playable
//! check, written as JSON. The rows below are written out by hand as
//! that check writes them, which the first test holds to the row this
//! build writes: the row's type and the types inside it are unchanged
//! since 0.19.0. The version is not: 0.19.0 wrote v25, and 0.20.0
//! re-keyed to v26 because its picker matches some titles to another
//! listing, so the rows a viewer's app holds when the sources first
//! come on are the ones a 0.20.0 or later release wrote.

use std::sync::Arc;

use crate::app::AppState;
use crate::commands::availability::{cache_key, AvailabilityResponse};
use crate::commands::play_native_versions::{VersionInfo, VersionKind};
use crate::offer::mode::decided;
use crate::offer::testing::{state_providing, NOWHERE};
use crate::provider_set::ProviderSet;
use crate::scraper::provider::ProviderId;
use crate::scratch::Scratch;
use crate::sources::{
    registry, Audio, Ceiling, Cx, Filing, RequestClass, ShowQuery, SiteAccess, SourceError,
    SourceId, Survey, Version,
};

/// A show found, with its count, a recap and two copies.
const FOUND: &str = r#"{"available":true,"episode_count":25,"extra_episodes":["12.5"],"episode_count_approximate":false,"provider":"hianime","versions":[{"kind":"standard","show_key":"hianime:a-show-100","has_mode":true},{"kind":"uncensored","show_key":"hianime:a-show-uncensored-101"}]}"#;
/// A show found by a play, which stamps no count.
const FOUND_BY_A_PLAY: &str = r#"{"available":true,"episode_count":null,"extra_episodes":[],"episode_count_approximate":false,"provider":"hianime"}"#;
/// A show hianime's list does not have.
const NOT_FOUND: &str = r#"{"available":false,"episode_count":null,"extra_episodes":[],"episode_count_approximate":false,"provider":"hianime"}"#;

/// A state as the app ships: the resolver walks hianime alone.
/// Nothing in these tests reaches a site: every read is of a kept
/// row.
fn shipped() -> Scratch<Arc<AppState>> {
    state_providing(NOWHERE, decided(true), ProviderSet::shipped())
}

fn keep(state: &AppState, kitsu_id: &str, audio: &str, row: &str) {
    crate::cache::meta_cache_put(&state.cache_pool, &cache_key(kitsu_id, audio), row, 3600)
        .expect("kept");
}

fn show(kitsu_id: &str) -> ShowQuery {
    ShowQuery {
        kitsu_id: kitsu_id.to_string(),
        title: "A Show".to_string(),
        aliases: Vec::new(),
        mal_id: None,
        episode_count: Some(25),
        year: None,
        subtype: None,
        status: None,
        filing: Filing::Unread,
        episodes: Vec::new(),
    }
}

const KEPT_ONLY: Cx = Cx {
    class: RequestClass::CardCheck,
    site: SiteAccess::Closed,
};

async fn kept(state: &Arc<AppState>, kitsu_id: &str, audio: Audio) -> Result<Survey, SourceError> {
    registry::source(SourceId::Hianime, state)
        .expect("hianime is a source")
        .survey(&KEPT_ONLY, &show(kitsu_id), audio, Ceiling::Count(25))
        .await
}

#[test]
fn the_rows_written_out_here_are_the_rows_the_check_writes() {
    let found = AvailabilityResponse {
        available: true,
        episode_count: Some(25),
        extra_episodes: vec!["12.5".to_string()],
        episode_count_approximate: false,
        gate_refused: false,
        provider: Some(ProviderId::Hianime),
        unsettled: None,
        versions: vec![
            VersionInfo {
                kind: VersionKind::Standard,
                show_key: "hianime:a-show-100".to_string(),
                has_mode: Some(true),
            },
            VersionInfo {
                kind: VersionKind::Uncensored,
                show_key: "hianime:a-show-uncensored-101".to_string(),
                has_mode: None,
            },
        ],
    };
    assert_eq!(serde_json::to_string(&found).expect("a row"), FOUND);
    let by_a_play = AvailabilityResponse {
        episode_count: None,
        extra_episodes: Vec::new(),
        versions: Vec::new(),
        ..found.clone()
    };
    assert_eq!(
        serde_json::to_string(&by_a_play).expect("a row"),
        FOUND_BY_A_PLAY
    );
    let not_found = AvailabilityResponse {
        available: false,
        ..by_a_play
    };
    assert_eq!(serde_json::to_string(&not_found).expect("a row"), NOT_FOUND);
    assert_eq!(cache_key("7", "sub"), "availability:v26:7:sub");
}

#[tokio::test]
async fn a_released_row_is_read_as_hianimes_own_fact_under_the_same_key() {
    let state = shipped();
    keep(&state, "7", "sub", FOUND);
    assert_eq!(
        kept(&state, "7", Audio::Sub)
            .await
            .expect("the row is read"),
        Survey {
            reach: Some(25),
            extras: vec!["12.5".to_string()],
            versions: vec![
                Version {
                    label: "standard".to_string(),
                    key: "hianime:a-show-100".to_string(),
                    in_audio: Some(true),
                },
                Version {
                    label: "uncensored".to_string(),
                    key: "hianime:a-show-uncensored-101".to_string(),
                    in_audio: None,
                },
            ],
        }
    );
    // The row is one audio's: the other has none.
    assert!(matches!(
        kept(&state, "7", Audio::Dub).await,
        Err(SourceError::Inconclusive)
    ));
}

#[tokio::test]
async fn a_row_a_play_stamped_says_the_show_is_there_and_not_how_far() {
    let state = shipped();
    keep(&state, "8", "dub", FOUND_BY_A_PLAY);
    let survey = kept(&state, "8", Audio::Dub)
        .await
        .expect("the row is read");
    assert_eq!(survey.reach, None);
    assert!(survey.holds_anything());
}

#[tokio::test(start_paused = true)]
async fn a_released_no_stands_once_hianime_has_answered_this_launch() {
    let state = shipped();
    keep(&state, "9", "sub", NOT_FOUND);
    // The released reader serves a kept "no" only while the site has
    // been seen answering since the app started, and so does this
    // one: until then the row is not an answer.
    assert!(matches!(
        kept(&state, "9", Audio::Sub).await,
        Err(SourceError::Inconclusive)
    ));
    state.providers.gate(ProviderId::Hianime).record(
        crate::scraper::gate::ScrapeOutcome::Success,
        tokio::time::Instant::now(),
    );
    assert!(matches!(
        kept(&state, "9", Audio::Sub).await,
        Err(SourceError::NotCarried)
    ));
}
