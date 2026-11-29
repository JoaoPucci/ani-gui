//! The reads behind a shared entry's placement: the Kitsu entries
//! filed on it, and its total as the hosts answer it — split from
//! `shared.rs` so each file stays inside the complexity ratchet's
//! per-file bar.

use super::kitsu_show_of;
use crate::account::episode_map::KitsuShow;
use crate::account::provider::{ProviderKind, ProviderMediaId};
use crate::app::AppState;
use crate::meta::kitsu::KitsuAnimeRef;
use crate::scraper::direct::{pack, DirectShow};
use crate::scraper::gate::ScrapePriority;
use crate::scraper::provider::ProviderId;

/// Every Kitsu entry filed on MyAnimeList entry `mal` — those Kitsu
/// maps to it whose own id resolution lands there, and `ours` — or
/// `Some(None)` when Kitsu's page did not hold every mapping, which
/// leaves the set unknown. `None` for a read that failed.
pub(super) async fn sharing(
    state: &AppState,
    ours: &KitsuAnimeRef,
    mal: u32,
    anilist: Option<&str>,
) -> Option<Option<Vec<KitsuShow>>> {
    let mapped = state
        .kitsu
        .anime_by_external_id("myanimelist/anime", mal)
        .await
        .inspect_err(|error| {
            tracing::debug!(
                mal,
                ?error,
                "direct route: Kitsu's mappings to the entry were not read"
            )
        })
        .ok()?;
    if !mapped.complete {
        return Some(None);
    }
    let mut shows = vec![kitsu_show_of(ours)];
    for anime in mapped.entries.iter().filter(|a| a.id != ours.id) {
        let lands = crate::commands::account::resolve_native_media_id(
            state,
            ProviderKind::MyAnimeList,
            &anime.id,
            anilist,
        )
        .await
        .ok()?;
        if lands == Some(ProviderMediaId(mal)) {
            shows.push(kitsu_show_of(anime));
        }
    }
    Some(Some(shows))
}

/// The entry's total as the hosts answer it: `Some(Some(sum))` when
/// they carry episode `sum` in sub and not `sum + 1`, `Some(None)` when
/// they answer otherwise, `None` when they did not answer.
pub(super) async fn hosts_total(
    state: &AppState,
    mal: u32,
    sum: u32,
    priority: ScrapePriority,
) -> Option<Option<u32>> {
    let probe = DirectShow {
        kitsu_id: String::new(),
        title: String::new(),
        listing: Vec::new(),
    };
    let client =
        crate::commands::providers::client_for(state, ProviderId::Megaplay, priority, Some(&probe))
            .ok()?;
    let last = client.has_mode(pack(mal, sum), "sub").await.ok()?;
    if !last {
        return Some(None);
    }
    let past = client
        .has_mode(pack(mal, sum.checked_add(1)?), "sub")
        .await
        .ok()?;
    Some((!past).then_some(sum))
}
