//! One show's AniList banner lookup, shared: the detail read's backfill
//! and a Continue strip's warm ask for a show's banner through here, so
//! a detail read while the warm's lookup is out takes its answer
//! instead of asking AniList again. So does a held-back detail's retry,
//! which runs on a copy of the state, though a page never waits on a
//! lookup a retry leads ([`crate::commands::FillLookups`]). Each lookup
//! goes through the
//! banner lane ([`crate::meta::anilist_media::banner_coalesced`]) as a
//! background fill. Nothing is remembered once the answer is out:
//! whatever keeps it is the caller's business.

use crate::app::AppState;
use crate::error::Result;

/// AniList's `bannerImage` for a Kitsu anime, reached through the ids
/// Kitsu's mappings carry. `Ok(None)` when AniList has no banner or no
/// media; `Err` when a step got no answer.
///
/// # Errors
/// Kitsu's mappings read failing, or AniList's lookup getting no answer.
pub(crate) async fn banner_for_show(
    state: &AppState,
    kitsu_id: &str,
    anilist_base: Option<&str>,
) -> Result<Option<String>> {
    // Shared within the state ([`crate::commands::FillLookups`]): a
    // held-fill retry's copy of the state joins a lookup (never the
    // reverse, below), while two states (two tests) never share.
    let shared = shared_key(kitsu_id, anilist_base);
    let lane = crate::commands::strip_warm::fill_lane(state, anilist_base);
    let lookup = || async {
        let ids = crate::commands::external_ids::external_ids_for(state, kitsu_id).await?;
        // Neither id: nothing to ask AniList, as the single lookup
        // asks nothing; no lane is opened for it.
        if ids.mal.is_none() && ids.anilist.is_none() {
            return Ok(None);
        }
        let want = crate::meta::anilist_batch::Want {
            mal: ids.mal,
            anilist: ids.anilist,
        };
        // The detail renders without it: a background fill.
        crate::meta::anilist_gate::in_background(crate::meta::anilist_media::banner_coalesced(
            &state.meta_http,
            &lane,
            want,
            anilist_base,
        ))
        .await
    };
    let lookups = &state.fill_lookups.banners;
    if crate::meta::anilist_gate::current_class() == crate::meta::anilist_gate::Class::Retry {
        // A retry takes the answer of a page's or the warm's lookup
        // already out, but a lookup it leads is its own: its request goes
        // at a retry's rank, which stands back for every other request
        // and is refused where a page's would be sent, and a page handed
        // that refusal would be served without its banner.
        let led = format!("retry:{shared}");
        lookups.run_joining(Some(&shared), led, lookup).await
    } else {
        lookups.run(shared, lookup).await
    }
}

/// The key a show's banner lookup is shared under, within its state:
/// per endpoint and show.
fn shared_key(kitsu_id: &str, anilist_base: Option<&str>) -> String {
    format!("{}\u{0}{kitsu_id}", anilist_base.unwrap_or(""))
}

/// How many callers wait on the banner lookup of `kitsu_id` a page or
/// the warm of `state` leads now, beside the one running it.
#[cfg(test)]
pub(crate) fn sharing(state: &AppState, kitsu_id: &str, anilist_base: Option<&str>) -> usize {
    state
        .fill_lookups
        .banners
        .sharing(&shared_key(kitsu_id, anilist_base))
}
