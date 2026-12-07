//! A show's MyAnimeList number.

use std::sync::Arc;

use crate::account::provider::ProviderKind;
use crate::app::AppState;

/// What reading a show's MyAnimeList number came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Number {
    /// The show is this MyAnimeList entry.
    Entry(u32),
    /// The show has no MyAnimeList number: Kitsu maps it to none, and
    /// to no AniList media that records one.
    None,
    /// The read did not answer.
    Unread,
}

/// The MyAnimeList number of Kitsu's `kitsu_id`: Kitsu's own mapping
/// first, and AniList's record for the AniList media Kitsu maps the
/// show to only where Kitsu gives no MyAnimeList number. The same
/// resolution a write to MyAnimeList makes
/// ([`crate::commands::account::resolve_native_media_id`]), so the
/// entry a source is asked by is the entry the user's list is kept
/// on.
pub(super) async fn number(state: &Arc<AppState>, kitsu_id: &str, anilist: Option<&str>) -> Number {
    let read = crate::commands::account::resolve_native_media_id(
        state,
        ProviderKind::MyAnimeList,
        kitsu_id,
        anilist,
    )
    .await;
    match read {
        Ok(Some(mal)) => Number::Entry(mal.0),
        Ok(None) => Number::None,
        Err(error) => {
            // Unread, not absent: nothing is kept of it, so the next
            // read asks again.
            tracing::debug!(
                kitsu_id,
                ?error,
                "foundation: the MyAnimeList number was not read"
            );
            Number::Unread
        }
    }
}
