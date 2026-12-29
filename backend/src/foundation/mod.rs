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
//! [`show`] is the one read. It answers from `identity` (the
//! number), `filing` (where the episodes sit, with [`witness`] for a
//! shared entry's total), `at_hand` and [`episodes`] (Kitsu's facts,
//! from the pages the app keeps, with `page_fact` for how many rows
//! Kitsu served on a page) and [`ceiling`] (how far to look).
//!
//! It is written for the video sources' mode alone and takes the
//! value only that mode can hand over ([`crate::offer::SourcesOn`]),
//! so nothing on the released path can call it, and the rows it
//! keeps of its own are never written there: a show's filing
//! (`foundation:filing:v1:`), the count of rows Kitsu served on a
//! page it fetched (`foundation:episode-page:v1:`), and its own copy
//! of a show's Kitsu entry where the page's is not kept
//! (`foundation:entry:v1:`).

use std::sync::Arc;

use crate::app::AppState;
use crate::offer::SourcesOn;
use crate::sources::{Ceiling, Cx, Filing, ShowQuery};

mod at_hand;
mod began;
mod budget;
pub mod ceiling;
mod entry;
pub mod episodes;
mod filing;
mod identity;
mod page_fact;
pub mod placing;
pub mod witness;

pub(crate) use at_hand::forget as forget_episode_pages;
pub(crate) use at_hand::length_minutes_in as kept_length_minutes_in;
pub use budget::BUDGET;
pub(crate) use entry::key as entry_copy_key;
pub(crate) use filing::forget as forget_filings;
pub(crate) use filing::forget_again as forget_filings_again;
use identity::Number;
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
    /// play. Kitsu's page holding that episode is then read, so that
    /// the episode's length is at hand: the kept page when there is
    /// one, one request to Kitsu when there is not, kept as the page
    /// the show's own page reads. `None` reads only the pages already
    /// kept and asks Kitsu for no page.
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
                year: None,
                subtype: None,
                status: None,
                filing: Filing::Unread,
                episodes: Vec::new(),
            },
            ceiling: Ceiling::Unknown,
        }
    }
}

/// What the catalogue knows of the show `ask` names.
///
/// Reads, each kept by the reader that owns it: Kitsu's mappings for
/// the show's MyAnimeList number, and AniList's only where Kitsu
/// gives none; Kitsu's entry, asking AniList for no banner, kept
/// as the page's own where none is left to ask for and as this
/// read's own copy otherwise (`entry`); where the filing is not
/// kept yet, the Kitsu entries filed on the same MyAnimeList entry,
/// found through Kitsu's mappings and the AniList media recording
/// the number; and, for a play, Kitsu's page of episodes holding the
/// one asked for, where it is not kept yet, with the count of rows
/// Kitsu served on it kept beside it (`page_fact`). A shared
/// entry's total is asked of `witnesses`, in order. A show alone on
/// its entry asks no site.
///
/// The readers that take one of Kitsu's answers also fetch, apart
/// from the read and without holding it up, the images that answer
/// names by an address that expires, as they do for any caller and
/// whether or not the answer is then kept: a kept row is the show's
/// page's too, and its pictures would not load later otherwise.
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
    show_asking(state, on, ask, cx, witnesses, None).await
}

/// [`show`], asking AniList at `anilist`: a test's stub, or `None`
/// for AniList's own address. The day is the clock's either way.
pub(crate) async fn show_asking(
    state: &Arc<AppState>,
    on: SourcesOn,
    ask: &Ask<'_>,
    cx: &Cx,
    witnesses: &[&dyn Witness],
    anilist: Option<&str>,
) -> Show {
    let today = ceiling::today_in_japan(epoch_secs());
    show_at(state, on, ask, cx, witnesses, &Seams { anilist, today }).await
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
    let placing = placed(state, on, ask, cx, witnesses, seams);
    // The page has what the placing leaves of the budget, and is cut
    // apart from it: a page that does not come costs what it would
    // have said, and what the placing read stands.
    let page = read_page_of(state, on, ask);
    let Some((placed, page_read)) = budget::within(BUDGET, placing, page).await else {
        // Cut short: what a finished read kept stays kept by its own
        // reader, and no filing was written, since writing it is the
        // last thing the placing does.
        tracing::debug!(
            kitsu_id = ask.kitsu_id,
            "foundation: the read outlasted its budget"
        );
        return Show::unread(ask);
    };
    if !page_read {
        tracing::debug!(
            kitsu_id = ask.kitsu_id,
            "foundation: Kitsu's page of episodes outlasted the budget"
        );
    }
    shown(state, ask, placed, seams.today)
}

/// What was read of where a show is asked for by number.
struct Placed {
    number: Number,
    /// Kitsu's entry, when it was read.
    detail: Option<crate::meta::kitsu::KitsuAnimeRef>,
    filing: Filing,
}

/// The show's MyAnimeList number, Kitsu's entry, and where the
/// show's episodes sit on the number's entry.
async fn placed(
    state: &Arc<AppState>,
    on: SourcesOn,
    ask: &Ask<'_>,
    cx: &Cx,
    witnesses: &[&dyn Witness],
    seams: &Seams<'_>,
) -> Placed {
    let number = identity::number(state, ask.kitsu_id, seams.anilist).await;
    let detail = entry::entry(state, on, ask.kitsu_id, seams.anilist).await;
    let filing = match (number, &detail) {
        (Number::None, _) => Filing::NoEntry,
        (Number::Entry(mal), Some(ours)) => {
            let reading = filing::Reading {
                state,
                cx,
                witnesses,
                anilist: seams.anilist,
            };
            filing::filing(&reading, on, ours, mal).await
        }
        // The number, or the entry the rule orders the parts by, was
        // not read.
        (Number::Unread, _) | (Number::Entry(_), None) => Filing::Unread,
    };
    Placed {
        number,
        detail,
        filing,
    }
}

/// The show a source is handed: what was read of its address, with
/// Kitsu's facts of its episodes and the ceiling, both from what the
/// cache holds now.
fn shown(state: &AppState, ask: &Ask<'_>, placed: Placed, today: i64) -> Show {
    let Placed {
        number,
        detail,
        filing,
    } = placed;
    let count = detail.as_ref().and_then(|d| d.episode_count);
    let listed = at_hand::episodes(&state.cache_pool, ask.kitsu_id, count);
    let ceiling = ceiling::ceiling(&ceiling::Evidence {
        finished: detail
            .as_ref()
            .is_some_and(|d| d.status.as_deref() == Some("finished")),
        count: detail.as_ref().and_then(|d| d.episode_count),
        episodes: &listed.episodes,
        list_end: listed.end,
        anilist_aired: at_hand::anilist_aired(&state.cache_pool, ask.kitsu_id),
        today,
    });
    let mal_id = match number {
        Number::Entry(mal) => Some(mal),
        Number::None | Number::Unread => None,
    };
    Show {
        query: ShowQuery {
            mal_id,
            episode_count: detail.as_ref().and_then(|d| d.episode_count),
            year: detail
                .as_ref()
                .and_then(|d| d.start_date.as_deref())
                .and_then(began::year),
            status: detail.as_ref().and_then(|d| d.status.clone()),
            subtype: detail.and_then(|d| d.subtype),
            filing,
            episodes: listed.episodes,
            ..Show::unread(ask).query
        },
        ceiling,
    }
}

/// For a play, read Kitsu's page holding the episode asked for: the
/// kept page when there is one, one request to Kitsu when there is
/// not, kept as the page the show's own page reads. Kitsu's own rows:
/// the stills the show's page fills in from AniList are not looked
/// up, since a play shows none. A page Kitsu does not answer for is
/// left unread, and what it would have said is then missing: the
/// episode's length, and for a show on air the dates the ceiling's
/// hint reads.
///
/// A page this read is the one to fetch has the count of rows Kitsu
/// served recorded beside it (`page_fact`): where Kitsu's list
/// ends is read off that count, and a kept page does not hold it.
async fn read_page_of(state: &AppState, on: SourcesOn, ask: &Ask<'_>) {
    let size = u32::from(crate::commands::kitsu::EPISODES_PAGE_LIMIT);
    let Some(page) = ask.episode.and_then(|e| episodes::page_holding(e, size)) else {
        return;
    };
    match crate::commands::kitsu::kitsu_episode_page_served(state, ask.kitsu_id, page).await {
        Ok((episodes, Some(served))) => {
            page_fact::record(&state.cache_pool, on, ask.kitsu_id, page, &episodes, served);
        }
        // A kept page answered, and nothing says how many rows Kitsu
        // served on it.
        Ok((_, None)) => {}
        Err(error) => tracing::debug!(
            kitsu_id = ask.kitsu_id,
            page,
            ?error,
            "foundation: Kitsu's page of episodes was not read"
        ),
    }
}

#[cfg(test)]
#[path = "e2e_rows_test.rs"]
mod e2e_rows_tests;

#[cfg(test)]
#[path = "foundation_test.rs"]
mod tests;
