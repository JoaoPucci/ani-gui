//! A show's filing on its MyAnimeList entry, read afresh: alone there
//! as far as the hosts carry it, or a shared entry's map — split from
//! `shared.rs` so each file stays inside the complexity ratchet's
//! per-file bar.

use super::read::{hosts_carry, hosts_total, sharing};
use super::{kitsu_show_of, Kept};
use crate::account::episode_map::{Evidence, Shape, TrackerShow};
use crate::app::AppState;
use crate::meta::kitsu::KitsuAnimeRef;
use crate::scraper::gate::ScrapePriority;

/// [`map_for`] past its kept row.
pub(super) async fn read_map(
    state: &AppState,
    ours: &KitsuAnimeRef,
    mal: u32,
    confirm_at: u32,
    priority: ScrapePriority,
    anilist: Option<&str>,
) -> Option<Kept> {
    let sharing = sharing(state, ours, mal, anilist).await?;
    let Some(sharing) = sharing else {
        return Some(Kept::Unexplained);
    };
    if sharing.iter().all(|k| k.id == ours.id) {
        // The entry is the show's alone: its episodes are the entry's
        // as far as the hosts carry them there — the show's last, or
        // the one before — since a Kitsu show that spans a chain of
        // entries runs past the first's last.
        return Some(match hosts_carry(state, mal, confirm_at, priority).await? {
            Some(through) => Kept::Alone(through),
            None => Kept::Unexplained,
        });
    }
    let sum = sharing.iter().try_fold(0u32, |sum, k| {
        k.episodes
            .filter(|n| *n > 0)
            .and_then(|n| sum.checked_add(n))
    });
    let Some(sum) = sum else {
        return Some(Kept::Unexplained);
    };
    let total = hosts_total(state, mal, sum, priority).await?;
    let map = crate::account::episode_map_rules::map_show(&Evidence {
        kitsu: kitsu_show_of(ours),
        entry: TrackerShow {
            id: mal,
            episodes: total,
            ..TrackerShow::default()
        },
        sharing,
        ..Evidence::default()
    });
    Some(if map.shape == Shape::SharedEntry {
        Kept::Map(map)
    } else {
        Kept::Unexplained
    })
}
