//! The stills a page of a list Kitsu numbers on from an earlier season
//! takes from AniList's listing ([`merge_thumbs_on`]). Split from
//! [`super`] so each file stays inside the complexity ratchet's
//! per-file bar.

use super::merge_thumbs;
use crate::meta::anilist_streaming_eps::StreamingListing;
use crate::meta::kitsu::KitsuEpisode;

/// [`merge_thumbs`] for `eps`, Kitsu's page `page` of the show. On a
/// page of a list Kitsu numbers on from an earlier season
/// ([`crate::foundation::episodes::page_numbered_on`], against
/// AniList's count), a row's number is another episode's than a listing
/// numbered within its count gives it, so such a listing fills nothing
/// there: it is the season's, numbered from 1, or a sequel's copy of
/// the season before, and its shape does not say which. A listing
/// numbering past its count, as one numbered on as Kitsu numbers it
/// does, fills by number, as everywhere else.
pub fn merge_thumbs_on(
    eps: Vec<KitsuEpisode>,
    page: u32,
    anilist: &StreamingListing,
) -> Vec<KitsuEpisode> {
    let size = usize::from(crate::commands::kitsu::EPISODES_PAGE_LIMIT);
    let on = crate::foundation::episodes::page_numbered_on(page, &eps, size, anilist.episodes);
    let within_count = anilist.episodes.is_some_and(|count| {
        anilist
            .entries
            .last_key_value()
            .is_none_or(|(highest, _)| *highest <= count)
    });
    if on && within_count {
        return eps;
    }
    merge_thumbs(eps, anilist)
}
