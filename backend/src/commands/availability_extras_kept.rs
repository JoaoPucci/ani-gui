//! What a row written for an answer keeps of the row before it: the
//! extras and the versions a listing that names neither (the direct
//! route's) cannot vouch for ([`super`]). Split from
//! `availability_extras.rs` so each file stays inside the complexity
//! ratchet's per-file bar.

use crate::app::AppState;
use crate::commands::availability::{cache_key, AvailabilityResponse};
use crate::scraper::provider::ProviderId;

/// Whether `provider`'s listing names a show's extras: every provider's
/// does but the direct route's.
#[must_use]
pub(super) fn names_extras(provider: Option<ProviderId>) -> bool {
    provider != Some(ProviderId::Megaplay)
}

/// The extras a row written for an answer carries, and whether they
/// are unread: `listed`, read, when the answer is a negative or comes
/// from a listing that names extras; otherwise those of the positive
/// row standing for `kitsu_id` in `mode`, unread unless a listing that
/// names extras gave them, and none, unread, when no positive row
/// stands.
#[must_use]
pub(crate) fn kept_for(
    state: &AppState,
    kitsu_id: Option<&str>,
    mode: &str,
    (available, provider): (bool, Option<ProviderId>),
    listed: Vec<String>,
) -> (Vec<String>, bool) {
    if !available || names_extras(provider) {
        return (listed, false);
    }
    let standing = kitsu_id
        .filter(|id| !id.is_empty())
        .and_then(|id| row(state, &cache_key(id, mode)))
        .filter(|row| row.available);
    match standing {
        Some(row) => {
            // A count-less row from a listing that names extras was
            // written without reading them.
            let unread =
                row.extras_unread || (row.episode_count.is_none() && names_extras(row.provider));
            (row.extra_episodes, unread)
        }
        None => (Vec::new(), true),
    }
}

/// The versions a row written for an answer names: `listed`, unless
/// the answer is a positive from a listing that names none (the direct
/// route plays an entry's one copy), which keeps those of the positive
/// row standing at `key`. A route answer is no evidence that hianime
/// lists one copy only.
#[must_use]
pub(crate) fn kept_versions(
    state: &AppState,
    key: &str,
    (available, provider): (bool, Option<ProviderId>),
    listed: Vec<crate::commands::play_native_versions::VersionInfo>,
) -> Vec<crate::commands::play_native_versions::VersionInfo> {
    if !available || names_extras(provider) || !listed.is_empty() {
        return listed;
    }
    row(state, key)
        .filter(|r| r.available)
        .map(|r| r.versions)
        .unwrap_or_default()
}

fn row(state: &AppState, key: &str) -> Option<AvailabilityResponse> {
    let body = crate::cache::meta_cache_get(&state.cache_pool, key)
        .ok()
        .flatten()?;
    serde_json::from_str(&body).ok()
}
