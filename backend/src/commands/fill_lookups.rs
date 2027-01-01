//! The AniList fill lookups in flight in one app state: two views
//! filling the same show at once — the episode page and a Continue
//! Watching card, or a card's detail read and the strip's warm — share
//! one lookup and one AniList request.
//!
//! A field of the state, so whatever runs on a copy of it shares its
//! original's lookups. A held-back fill's retry runs on a copy, which
//! shares the state's cache and its clients; a lookup of its own would
//! ask AniList for what its original is already fetching into that
//! cache. For a retry the sharing runs one way: it joins a page's
//! lookup, and a page never waits on a lookup the retry leads, whose
//! request goes at a retry's rank. Two states each keep their own, so
//! one test's stalled lookup holds up no other test's. Nothing is kept
//! once a lookup's answer is out.

use std::future::Future;
use std::sync::Arc;

use crate::meta::anilist_gate::{current_class, Class};
use crate::meta::inflight::Inflight;

/// The fill lookups in flight in one app state.
#[derive(Clone, Default)]
pub struct FillLookups {
    /// Shows' thumbnail listings, by endpoint and show
    /// ([`crate::commands::anilist_eps_thumbs`]).
    pub(crate) thumbs: Arc<Inflight<crate::commands::anilist_eps_thumbs::Looked>>,
    /// Shows' AniList banners, by endpoint and show
    /// ([`crate::commands::anilist_banner_fill`]).
    pub(crate) banners: Arc<Inflight<crate::error::Result<Option<String>>>>,
}

impl FillLookups {
    /// None in flight. Production builds one at boot; tests per fixture.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }
}

/// The key a show's fill lookup is shared under, within its state: per
/// AniList endpoint (a test seam; production passes `None`) and show.
pub(crate) fn key(kitsu_id: &str, anilist_base: Option<&str>) -> String {
    format!("{}\u{0}{kitsu_id}", anilist_base.unwrap_or(""))
}

/// The key a lookup a retry leads runs under, for the lookup a page
/// would run under `key`: one no page's key can be.
fn retry_led(key: &str) -> String {
    format!("retry:{key}")
}

/// Run `start` under `key` in `lookups`, or take the answer of the
/// lookup already running under it, shared one way for a held-back
/// fill's retry ([`Class::Retry`]): a retry takes the answer of a
/// lookup already out under `key`, while one it leads runs under a key
/// of its own, which no page looks under. Its AniList request goes at a
/// retry's rank, which ranks behind every page and background request
/// and is refused where a page's would be sent, and a page handed that
/// refusal would be served without its fill. For the fill lookups here
/// and for the detail reads ([`crate::commands::DetailReads`]), whose
/// banner backfill is such a request.
pub(crate) async fn run_one_way<V, F, Fut>(lookups: &Inflight<V>, key: String, start: F) -> V
where
    V: Clone,
    F: FnOnce() -> Fut,
    Fut: Future<Output = V>,
{
    if current_class() == Class::Retry {
        lookups
            .run_joining(Some(&key), retry_led(&key), start)
            .await
    } else {
        lookups.run(key, start).await
    }
}

#[cfg(test)]
#[path = "fill_lookups_prop_test.rs"]
mod prop_tests;
