//! The grouping read's AniList step, batched: which AniList media record
//! a MyAnimeList id, for many ids in one `Page { media(idMal_in:) }`
//! ([`crate::meta::anilist_batch`]).
//!
//! The read behind a card check — who is filed on the show's MyAnimeList
//! entry ([`crate::commands::tracker_map::owners_of_mal_entry`]) — asks
//! this once per show, and a launch checks dozens of shows. Each asked
//! alone, the asks spent the gate's background share within seconds. A
//! page of ids answers each id as that id's own page does (AniList's own
//! answers, `tests/fixtures/tracker-map/wire/anilist-mals-*.json`), so
//! lookups that miss together share requests through the batch's lanes:
//! the one that opens a lane goes as soon as the gate takes it, and
//! those arriving while it is open ride the next page. A background
//! lookup the gate holds for its turn waits for that turn as a single
//! read would, and lookups arriving meanwhile join it. A show page or a
//! play opening a lane waits for nothing; one arriving while a lane is
//! open waits at most the lane's window.
//!
//! An id several media record comes back as one node per media. A whole
//! page lists every media recording each id it was asked for, so the
//! batch answers such an id with all of them, in AniList id order, as
//! its own read would ([`Kind::merged`]), and asks nothing more for it.

use crate::error::Result;
use crate::meta::anilist_batch::{coalesced, Kind, Lanes, Want};
use crate::meta::anilist_gate::Purpose;

/// The grouping read's AniList step, batched. A show's answer is every
/// media recording its MAL id, empty when none does.
pub(crate) struct Recording;

impl Kind for Recording {
    const PURPOSE: Purpose = Purpose::TrackerMap;
    type Out = Vec<u32>;
    const BY_MAL_GQL: &'static str = "query MediaIdsByMals($malIds: [Int]) { \
        Page(page: 1, perPage: 50) { pageInfo { hasNextPage } \
            media(idMal_in: $malIds, type: ANIME) { idMal id } \
        } \
    }";
    // Never asked: every lookup names a MAL id, and one AniList's MAL
    // page does not list is answered as recorded by none.
    const BY_ID_GQL: &'static str = "query MediaIdsByIds($ids: [Int]) { \
        Page(page: 1, perPage: 50) { pageInfo { hasNextPage } \
            media(id_in: $ids, type: ANIME) { id } \
        } \
    }";
    const FIELDS: &'static [&'static str] = &["id"];

    fn lanes() -> &'static Lanes<Vec<u32>> {
        static LANES: std::sync::LazyLock<Lanes<Vec<u32>>> =
            std::sync::LazyLock::new(Default::default);
        &LANES
    }

    fn read(node: serde_json::Value) -> Option<Vec<u32>> {
        let id = node.get("id")?.as_u64()?;
        u32::try_from(id).ok().map(|id| vec![id])
    }

    // A whole page lists every media recording each id it was asked
    // for, so a show several record is answered by them all, as its own
    // page would answer it: in AniList id order.
    fn merged(listings: Vec<Vec<u32>>) -> Option<Vec<u32>> {
        let mut ids: Vec<u32> = listings.into_iter().flatten().collect();
        ids.sort_unstable();
        ids.dedup();
        Some(ids)
    }

    async fn single(
        client: &reqwest::Client,
        want: Want,
        base_override: Option<&str>,
    ) -> Result<Vec<u32>> {
        match want.mal {
            Some(mal) => super::anilist::media_ids_recording_mal(client, mal, base_override).await,
            None => Ok(Vec::new()),
        }
    }
}

/// Every AniList media recording MAL's `mal`, asked with the other
/// lookups of `lane` that miss at the same time.
///
/// # Errors
/// As [`super::anilist::media_ids_recording_mal`], from whichever request
/// asked for it; [`crate::error::AniError::Network`] when the batch was
/// lost before it answered.
pub(crate) async fn recording_coalesced(
    client: &reqwest::Client,
    lane: &str,
    mal: u32,
    base_override: Option<&str>,
) -> Result<Vec<u32>> {
    let want = Want {
        mal: Some(mal),
        anilist: None,
    };
    coalesced::<Recording>(client, lane, want, base_override).await
}

#[cfg(test)]
#[path = "anilist_recording_prop_test.rs"]
mod prop_tests;
