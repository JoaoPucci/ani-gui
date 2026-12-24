//! Where a show is asked for by number, read for a card on a list of
//! shows: its MyAnimeList number and its filing on that entry, with
//! Kitsu's count, status, kind and year as its entry is kept.
//!
//! A card's check asks a source by number about the show's first
//! episode, which needs only the number and the filing. So it reads
//! none of what [`super::show`] reads for a play or a show's page:
//! no episodes, no ceiling, and asks Kitsu for its entry only where
//! the filing is not kept yet, since the filing is the one thing the
//! entry is asked for. The rules a verdict is read under read the
//! count and the status, though: a show of one episode only the
//! listing source claims ([`crate::offer::embeds`]), and a finished
//! show's episodes a play found missing ([`crate::offer::noted`]). So
//! both readings take them from Kitsu's entry where it is kept, and a
//! card's check, the answer it is told into and the batch read one show
//! by them. A card's check falls back on what the page handed it where
//! no entry is kept; the batch has nothing handed to it
//! ([`crate::offer::answer::kept_verdicts`] says what it does then).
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
use crate::sources::{Cx, Filing, ShowQuery};

use super::identity::{self, Number};
use super::witness::Witness;
use super::{entry, filing, Ask, Show};

/// Where the show `ask` names is asked for by number, as the app
/// has kept it, with Kitsu's count, status, kind and year as its kept
/// entry gives them ([`entry::kept`]). Asks nobody. A number or a
/// filing not kept is [`Filing::Unread`], and a fact of an entry not
/// kept is not known.
#[must_use]
pub fn kept(state: &AppState, _on: SourcesOn, ask: &Ask<'_>) -> Show {
    let pool = &state.cache_pool;
    let (mal_id, filing) = match identity::kept(pool, ask.kitsu_id) {
        Number::Entry(mal) => (
            Some(mal),
            filing::kept(pool, ask.kitsu_id, mal).unwrap_or(Filing::Unread),
        ),
        Number::None => (None, Filing::NoEntry),
        Number::Unread => (None, Filing::Unread),
    };
    with_kept_facts(state, ask.kitsu_id, placed(ask, mal_id, filing))
}

/// `show`, with Kitsu's count, status, kind and year as its entry for
/// `kitsu_id` is kept ([`entry::kept`]); as it was when none is kept.
fn with_kept_facts(state: &AppState, kitsu_id: &str, mut show: Show) -> Show {
    if let Some(entry) = entry::kept(state, kitsu_id) {
        let query = &mut show.query;
        query.episode_count = entry.episode_count;
        query.year = entry.start_date.as_deref().and_then(super::began::year);
        query.status = entry.status;
        query.subtype = entry.subtype;
    }
    show
}

/// The show `ask` names, on MyAnimeList entry `mal_id` filed as
/// `filing`, and nothing else read of it.
fn placed(ask: &Ask<'_>, mal_id: Option<u32>, filing: Filing) -> Show {
    let unread = Show::unread(ask);
    Show {
        query: ShowQuery {
            mal_id,
            filing,
            ..unread.query
        },
        ..unread
    }
}

/// Where the show `ask` names is asked for by number, read for a
/// card's check: what is kept, and what is not asked for, with the
/// witnesses `witnesses` for a shared entry's total, and Kitsu's count,
/// status, kind and year as [`kept`] reads them. Inside
/// [`super::BUDGET`]; a read past it is [`Show::unread`] with those
/// facts.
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
    let read = async {
        let mal = match identity::number(state, ask.kitsu_id, anilist).await {
            Number::Entry(mal) => mal,
            Number::None => return placed(ask, None, Filing::NoEntry),
            Number::Unread => return Show::unread(ask),
        };
        if let Some(filing) = filing::kept(&state.cache_pool, ask.kitsu_id, mal) {
            return placed(ask, Some(mal), filing);
        }
        // The filing is read as the full read reads it, from Kitsu's
        // entry for the show.
        let Some(ours) = entry::entry(state, on, ask.kitsu_id, anilist).await else {
            return placed(ask, Some(mal), Filing::Unread);
        };
        let reading = filing::Reading {
            state,
            cx,
            witnesses,
            anilist,
        };
        placed(
            ask,
            Some(mal),
            filing::filing(&reading, on, &ours, mal).await,
        )
    };
    let show = tokio::time::timeout(super::BUDGET, read)
        .await
        .unwrap_or_else(|_| {
            tracing::debug!(
                kitsu_id = ask.kitsu_id,
                "card read past its budget; left unread"
            );
            Show::unread(ask)
        });
    with_kept_facts(state, ask.kitsu_id, show)
}
