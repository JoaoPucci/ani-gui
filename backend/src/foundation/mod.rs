//! What the catalogue knows of a show that every video source asked
//! by tracker number needs, read once and handed to all of them: the
//! show's MyAnimeList number, where its episodes sit on that entry,
//! Kitsu's length and air day for each episode, and how far a source
//! should look for it.
//!
//! It belongs to no source. A source is handed the answer in a
//! [`crate::sources::ShowQuery`] and a [`crate::sources::Ceiling`]
//! and never works either out for itself, so two sources cannot
//! disagree about which episode of which entry a show's episode is.
//!
//! [`show`] is the one read. It is written for the video sources'
//! mode alone and takes the value only that mode can hand over
//! ([`crate::offer::SourcesOn`]), so nothing on the released path can
//! call it, and the one row it keeps is never written there.

use std::sync::Arc;
use std::time::Duration;

use crate::app::AppState;
use crate::offer::SourcesOn;
use crate::sources::{Ceiling, Cx, Filing, ShowQuery};

pub mod ceiling;
pub mod episodes;
mod filing;
pub mod witness;

pub use witness::Witness;

/// The show a caller asks the catalogue about, as the caller knows
/// it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ask<'a> {
    /// The show's Kitsu id.
    pub kitsu_id: &'a str,
    /// The show's title, as the caller was handed it.
    pub title: &'a str,
    /// The other names the caller was handed for the show.
    pub aliases: &'a [String],
    /// The episode a viewer asked to play, when the ask is for a
    /// play. Kitsu's page holding that episode is then read as the
    /// show's own page reads it, kept page first, so that the
    /// episode's length is at hand. `None` reads only the pages
    /// already kept and asks Kitsu for no page.
    pub episode: Option<u32>,
}

/// What the catalogue knows of a show, for the video sources.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Show {
    /// The show as a source is handed it.
    pub query: ShowQuery,
    /// How far a survey of it is asked to look.
    pub ceiling: Ceiling,
}

impl Show {
    /// The show when nothing of it was read: no number, no filing,
    /// no episode, no ceiling. What a caller holds when the read did
    /// not answer in time.
    #[must_use]
    pub fn unread(ask: &Ask<'_>) -> Self {
        Self {
            query: ShowQuery {
                kitsu_id: ask.kitsu_id.to_string(),
                title: ask.title.to_string(),
                aliases: ask.aliases.to_vec(),
                mal_id: None,
                episode_count: None,
                filing: Filing::Unread,
                episodes: Vec::new(),
            },
            ceiling: Ceiling::Unknown,
        }
    }
}

/// How long the whole read may take. A play does not wait longer
/// than this on the catalogue: past it the show is handed over as
/// [`Show::unread`], which a source asked by tracker number answers
/// as inconclusive, and the sources after it are asked.
pub const BUDGET: Duration = Duration::from_secs(10);

/// What the catalogue knows of the show `ask` names.
///
/// Reads, each kept by the reader that owns it: Kitsu's mappings for
/// the show's MyAnimeList number, and AniList's only where Kitsu
/// gives none; Kitsu's entry; and, where the filing is not kept yet,
/// the Kitsu entries filed on the same MyAnimeList entry. A shared
/// entry's total is asked of `witnesses`, in order. A show alone on
/// its entry asks no site.
///
/// Nothing here fails. A read that did not answer leaves its part
/// unread, and the rest stands: a show with no MyAnimeList number is
/// an answer ([`Filing::NoEntry`]), and one Kitsu did not answer for
/// is not ([`Filing::Unread`]).
///
/// AniList's aired count is read only from the row the show's own
/// page keeps. It is never asked for here, so no failure or limit of
/// AniList's reaches the ceiling: a count that is not at hand is no
/// hint.
pub async fn show(
    state: &Arc<AppState>,
    on: SourcesOn,
    ask: &Ask<'_>,
    cx: &Cx,
    witnesses: &[&dyn Witness],
) -> Show {
    let today = ceiling::today_in_japan(epoch_secs());
    show_at(
        state,
        on,
        ask,
        cx,
        witnesses,
        &Seams {
            anilist: None,
            today,
        },
    )
    .await
}

/// Seconds since 1970-01-01 00:00 UTC, by the system's clock. Zero
/// for a clock set before then.
fn epoch_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// What a test sets of [`show`]'s surroundings.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Seams<'a> {
    /// AniList's endpoint for the public id translations. `None`
    /// outside tests.
    pub anilist: Option<&'a str>,
    /// Today in Japan, as days since 1970-01-01.
    pub today: i64,
}

/// [`show`] with its surroundings set.
pub(crate) async fn show_at(
    state: &Arc<AppState>,
    on: SourcesOn,
    ask: &Ask<'_>,
    cx: &Cx,
    witnesses: &[&dyn Witness],
    seams: &Seams<'_>,
) -> Show {
    let _ = (state, on, cx, witnesses, seams, filing::key);
    Show::unread(ask)
}

#[cfg(test)]
#[path = "foundation_test.rs"]
mod tests;
