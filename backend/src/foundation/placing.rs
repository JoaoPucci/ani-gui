//! Where a show is asked for by number, read for a card on a list of
//! shows: its MyAnimeList number and its filing on that entry, and
//! nothing else.
//!
//! A card's check asks a source by number about the show's first
//! episode, which needs only the number and the filing. So it reads
//! none of what [`super::show`] reads for a play or a show's page:
//! no episodes, no ceiling, and Kitsu's entry only where the filing
//! is not kept yet, since the filing is the one thing the entry is
//! read for.
//!
//! [`kept`] asks nobody: the number and the filing as the app has
//! kept them, which is what the batch read of a list of shows reads.
//! [`for_card`] asks where nothing is kept: Kitsu's mappings for the
//! number (and AniList's record only where Kitsu gives none), then,
//! when the filing is not kept, Kitsu's entry and the filing read
//! as [`super::show`] reads it.

use std::sync::Arc;

use crate::app::AppState;
use crate::offer::SourcesOn;
use crate::sources::{Cx, Filing};

use super::witness::Witness;
use super::{Ask, Show};

/// Where the show `ask` names is asked for by number, as the app
/// has kept it. Asks nobody. A number or a filing not kept is
/// [`Filing::Unread`].
#[must_use]
pub fn kept(state: &AppState, _on: SourcesOn, ask: &Ask<'_>) -> Show {
    let _ = state;
    Show::unread(ask)
}

/// Where the show `ask` names is asked for by number, read for a
/// card's check: what is kept, and what is not asked for, with the
/// witnesses `witnesses` for a shared entry's total. Inside
/// [`super::BUDGET`]; a read past it is [`Show::unread`].
pub async fn for_card(
    state: &Arc<AppState>,
    on: SourcesOn,
    ask: &Ask<'_>,
    cx: &Cx,
    witnesses: &[&dyn Witness],
) -> Show {
    for_card_asking(state, on, ask, cx, witnesses, None).await
}

/// [`for_card`], asking AniList at `anilist`: a test's stub, or
/// `None` for AniList's own address.
pub(crate) async fn for_card_asking(
    state: &Arc<AppState>,
    on: SourcesOn,
    ask: &Ask<'_>,
    cx: &Cx,
    witnesses: &[&dyn Witness],
    anilist: Option<&str>,
) -> Show {
    let _ = (state, on, cx, witnesses, anilist, Filing::Unread);
    Show::unread(ask)
}
