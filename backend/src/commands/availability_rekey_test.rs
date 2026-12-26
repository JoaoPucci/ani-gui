//! A verdict the picker before stamped is not served once the picker
//! has changed which listing a title matches.
//!
//! 0.19.0 read no ordinal from a number of three digits before a
//! Japanese counter, so an entry titled "Show 100期" named no season and
//! its "Show Season 100" listing was refused: the clean miss was saved
//! as "not in the catalogue" for up to seven days. The picker now reads
//! the 100, and finds the show. A saved 0.19.0 verdict served for the
//! rest of its life would keep the show out of search and Home and keep
//! its page refusing Play, so the version the verdicts are keyed under
//! moved past the one 0.19.0 wrote.

use super::tests::{cache_only_state, close_breaker};
use super::*;
use crate::scraper::provider::BrowseHit;
use crate::scraper::table_provider::{listing_of, TableProvider};
use std::sync::Arc;

/// The key 0.19.0 kept "Show 100期"'s verdict under: the version it
/// wrote (25), the entry's Kitsu id and the audio.
const SAVED_BY_0_19: &str = "availability:v25:777:sub";

fn args() -> AvailabilityArgs {
    AvailabilityArgs {
        title: "Show 100期".into(),
        mode: "sub".into(),
        alt_titles: Vec::new(),
        episode_count: Some(12),
        year: Some(2020),
        subtype: Some("TV".into()),
        kitsu_id: Some("777".into()),
        status: Some("finished".into()),
        background: false,
        bypass_cache: false,
    }
}

/// The catalogue as the oracle's `fuzz/counter-three-digits` case has
/// it: one listing, "Show Season 100", twelve episodes from 2020, its
/// card carrying the entry's title as its romanized name.
fn catalogue() -> Arc<TableProvider> {
    let table = TableProvider::new()
        .search_default(vec![BrowseHit {
            slug: "show-season-100-1".into(),
            title: "Show Season 100".into(),
            kind: Some("TV".into()),
            jname: Some("Show 100期".into()),
        }])
        .listing(1, listing_of(1, 12))
        .year(1, Some(2020));
    Arc::new((1001..=1012).fold(table, |t, row| t.mode(row, "sub", true)))
}

/// 0.19.0's clean miss, as it wrote it: no count, the provider whose
/// miss it is named, so a provider seen answering stands behind it.
fn saved_miss() -> String {
    serde_json::json!({
        "available": false,
        "episode_count": null,
        "extra_episodes": [],
        "episode_count_approximate": false,
        "gate_refused": false,
        "provider": crate::provider_set::ProviderSet::TEST_DEFAULT,
    })
    .to_string()
}

#[tokio::test]
async fn a_show_0_19_saved_as_missing_is_found_after_the_update() {
    let td = tempfile::tempdir().expect("tempdir");
    let mut state = cache_only_state(&td);
    state.providers.set_stub(catalogue());
    // The provider has answered since it last failed, so nothing but
    // the version keeps the saved miss from being served.
    close_breaker(
        state
            .providers
            .gate(crate::provider_set::ProviderSet::TEST_DEFAULT),
    );
    crate::cache::meta_cache_put(&state.cache_pool, SAVED_BY_0_19, &saved_miss(), 7 * 86_400)
        .expect("seed 0.19.0's verdict");

    let got = check_availability(&state, &args()).await.expect("answered");

    assert!(got.available, "the show 0.19.0 judged missing is found");
    assert_eq!(got.episode_count, Some(12));
}
