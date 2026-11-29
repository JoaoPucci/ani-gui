//! The walks take a title pick only once the provider vouches for it
//! by the show's id; a provider checking by id lets the genre decide
//! nothing. Cases F1M1-11, F1M1-13 and F1M0-5 of `.handoff/dr/cases.md`.

use super::super::play_native_test_provider::{scripted, THE_SHOW};
use super::*;
use crate::scraper::table_provider::{Answer, Asked, TableProvider};

async fn resolve(provider: &TableProvider, alts: &[String]) -> Result<NativeResolved, NativeError> {
    resolve_native(
        provider,
        NativeResolveRequest {
            title: "the show",
            alt_titles: alts,
            episode: "2",
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(3),
            year: None,
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        &mut |_| {},
    )
    .await
}

#[tokio::test]
async fn a_pick_the_provider_does_not_vouch_for_is_never_played() {
    let provider = scripted(&[("the show", THE_SHOW)]).vouching("the-show-77", false);
    let ne = resolve(&provider, &[]).await.expect_err("refused");
    assert!(!ne.clean_miss, "a refused pick is no clean miss");
    assert!(
        !provider
            .asked()
            .iter()
            .any(|a| matches!(a, Asked::Master(..))),
        "no episode of a refused pick is asked"
    );
}

#[tokio::test]
async fn a_vouched_pick_plays_as_before() {
    let provider = scripted(&[("the show", THE_SHOW)]).vouching("the-show-77", true);
    assert!(resolve(&provider, &[]).await.is_ok());
}

#[tokio::test]
async fn a_failed_check_is_transient_and_a_block_ends_the_walk() {
    let transient = scripted(&[("the show", THE_SHOW)])
        .vouching("the-show-77", Answer::fails(|| AniError::Network));
    let ne = resolve(&transient, &[]).await.expect_err("transient");
    assert!(
        crate::commands::providers::fails_over(&ne.error),
        "{:?}",
        ne.error
    );
    let blocked = scripted(&[("the show", THE_SHOW)]).vouching(
        "the-show-77",
        Answer::fails(|| AniError::Upstream { status: 403 }),
    );
    let ne = resolve(&blocked, &[]).await.expect_err("blocked");
    assert!(ne.error.is_provider_block(), "{:?}", ne.error);
}

#[tokio::test]
async fn the_pick_walk_refuses_an_unvouched_pick_too() {
    let provider = scripted(&[("the show", THE_SHOW)]).vouching("the-show-77", false);
    let ne = super::super::play_native_walk::pick_native_walk(
        &provider,
        "the show",
        &[],
        Some(3),
        None,
        None,
        None,
    )
    .await
    .expect_err("refused");
    assert!(!ne.clean_miss);
    assert!(
        ne.refused_by_name,
        "the catalogue lists nothing that is the show"
    );
}

#[tokio::test]
async fn checked_by_id_a_listing_filed_under_hentai_is_picked() {
    // F1M1-13: the id, not the genre, says it is the show.
    let provider = scripted(&[("the show", THE_SHOW)])
        .genres("the-show-77", &["Hentai"])
        .unscreened();
    assert!(resolve(&provider, &[]).await.is_ok());
}

#[tokio::test]
async fn screened_a_listing_filed_under_hentai_is_never_picked() {
    // F1M0-5: no id to check by, today's guard.
    let provider = scripted(&[("the show", THE_SHOW)]).genres("the-show-77", &["Hentai"]);
    assert!(resolve(&provider, &[]).await.is_err());
}
