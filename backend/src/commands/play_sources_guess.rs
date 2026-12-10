//! A guessed (≈) Continue card's play in the video sources.
//!
//! The card's history row was written by a provider's listing and
//! records no Kitsu entry; the renderer guessed one. The play streams
//! the guess (or, once another show was picked for the card from the
//! session, the show the session plays: [`PlayArgs::sources_kitsu_id`])
//! through the plan, as a guess session.
//!
//! Until the guess settles, the play's watch is the card's own row's:
//! the row keyed by the card's show key ([`PlayArgs::guess_row`]), with
//! the title it has, the episode served, and no Kitsu id. Its
//! resolution row names that key too ([`Guess::watch`]), so the
//! renderer's mark-watched records the watch there through the released
//! recorder, with the Kitsu id only when the renderer sends one — once
//! the guess settled. Nothing goes to the trackers until then: the
//! renderer writes them only for a settled guess.
//!
//! The guess settles when the row already records the streamed show,
//! or when the source that brings the quiet settle says the listing it
//! picks for that show is the row's own
//! ([`crate::sources::registry::guess`]). A row that records another
//! show, or a card whose row is gone, settles nothing. The settle is
//! started before the play resolves and never waited for: the play
//! answers where it stands.

use std::sync::Arc;

use crate::app::AppState;
use crate::commands::play::PlayArgs;
use crate::commands::play_native_record::Watch;
use crate::commands::session::CreateSessionResponse;
use crate::history::guard::Asked;
use crate::history::HistoryEntry;
use crate::offer::SourcesOn;
use crate::sources::registry::guess::{self, Settle};
use crate::sources::{Audio, Filing, ShowQuery};

/// A guessed card's play: the card's row, and the Kitsu entry the play
/// streams.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Guess<'a> {
    row: &'a str,
    kitsu: &'a str,
}

impl<'a> Guess<'a> {
    /// The guess that the card's row `row` was written by the Kitsu
    /// entry `kitsu`.
    pub(crate) const fn named(row: &'a str, kitsu: &'a str) -> Self {
        Self { row, kitsu }
    }

    /// The guess `args` asks for, streaming the Kitsu entry `kitsu`;
    /// `None` for a play no guessed card asked for.
    pub(crate) fn of(args: &'a PlayArgs, kitsu: &'a str) -> Option<Self> {
        args.guess_row.as_deref().map(|row| Self { row, kitsu })
    }

    /// Where the quiet settle stands for `args`'s play: a read started
    /// when `reads`.
    pub(crate) fn settle(
        &self,
        state: &Arc<AppState>,
        on: SourcesOn,
        args: &PlayArgs,
        reads: bool,
    ) -> Settle {
        self.by_row(state, || {
            guess::settle(
                state,
                on,
                self.row,
                &shown(args, self.kitsu),
                Audio::for_mode(&args.mode).unwrap_or(Audio::Sub),
                reads,
            )
        })
    }

    /// What is known now of the guess, with no request: the show the
    /// card's row records, else what the settling source remembers.
    /// Asked once a read the page followed ended unlanded, which is
    /// also how a ticket the backend no longer remembers ends.
    pub(crate) fn known_now(&self, state: &Arc<AppState>, on: SourcesOn) -> Settle {
        self.by_row(state, || guess::remembered(state, on, self.row, self.kitsu))
    }

    /// Settled when the card's row records the streamed show, asked when
    /// it records another or is gone, and `unrecorded` when it records
    /// none.
    fn by_row(&self, state: &AppState, unrecorded: impl FnOnce() -> Settle) -> Settle {
        match self.recorded(state) {
            Some(None) => unrecorded(),
            Some(Some(id)) if crate::history::same_kitsu_id(&id, self.kitsu) => Settle::Settled,
            Some(Some(_)) | None => Settle::Ask,
        }
    }

    /// What the card's row records: `Some(None)` for a row that records
    /// no show (or one Kitsu answered gone), `None` for a row that is
    /// not in the history, or a history that cannot be read.
    fn recorded(&self, state: &AppState) -> Option<Option<String>> {
        let rows = crate::history::read_all(&state.history_path).ok()?;
        rows.iter().any(|r| r.id == self.row).then(|| {
            crate::commands::guess_guard::line_record(&rows, self.row, Some(self.row), |id| {
                crate::commands::kitsu_gone::is_gone(state, id).unwrap_or(false)
            })
            .map(str::to_string)
        })
    }

    /// The watch of the episode `ep_no`: the card's row, under its own
    /// title. A row that is not in the history leaves the key empty,
    /// and nothing records it.
    pub(crate) fn watch(&self, state: &AppState, ep_no: String) -> Watch {
        let row = crate::history::read_all(&state.history_path)
            .ok()
            .and_then(|rows| rows.into_iter().find(|r| r.id == self.row));
        Watch {
            show_id: row.as_ref().map(|r| r.id.clone()).unwrap_or_default(),
            title: row.map(|r| r.title).unwrap_or_default(),
            ep_no,
        }
    }

    /// Write the row the play's resolve leaves on the card's row: the
    /// episode, no watch moment, and the streamed show's id only once
    /// the guess `settled`, when the cache alone accepts it
    /// ([`crate::commands::play_native_record::resolved_id`]). A row
    /// removed or watched since the play began gets nothing.
    pub(crate) fn write_resolved(
        &self,
        state: &AppState,
        watch: &Watch,
        asked: Asked<'_>,
        settled: bool,
    ) {
        if watch.show_id.is_empty() {
            return;
        }
        let kitsu_id = settled
            .then(|| {
                crate::commands::play_native_record::resolved_id(
                    state,
                    &watch.title,
                    Some(self.kitsu),
                )
            })
            .flatten();
        let entry = HistoryEntry {
            ep_no: watch.ep_no.clone(),
            id: watch.show_id.clone(),
            title: watch.title.clone(),
            watched_at: None,
            kitsu_id,
            own_number: true,
        };
        let wrote = crate::history::guard::hold(&state.history_path, |held| {
            if held.overtaken_since(asked, &watch.show_id) {
                return Ok(());
            }
            held.upsert_resolved(entry)?;
            held.played_from(&watch.show_id, asked.page);
            crate::commands::guessed_from::record(state, Some(self.row), &watch.show_id);
            Ok::<_, crate::error::AniError>(())
        });
        if let Err(e) = wrote {
            tracing::warn!(show_id = %watch.show_id, error = ?e, "history write failed after a guessed play in the video sources");
        }
    }

    /// `settle` as the play answers it ([`Settle::answered`]).
    pub(crate) fn answered(&self, state: &AppState, settle: Settle) -> Settle {
        settle.answered(|| guess::settled_now(state, self.row, self.kitsu))
    }
}

/// The session `session`, telling the page where the quiet settle of
/// its guessed play stands, and that the play stands for the card's
/// row when it settled.
pub(crate) fn told(
    session: CreateSessionResponse,
    settle: Option<Settle>,
) -> CreateSessionResponse {
    let Some(settle) = settle else {
        return session;
    };
    CreateSessionResponse {
        own_listing: settle == Settle::Settled,
        guess_settle: Some(settle.told()),
        ..session
    }
}

/// The show `args` names, as the settle asks for it: the page's own
/// account of it, with the Kitsu entry `kitsu`.
fn shown(args: &PlayArgs, kitsu: &str) -> ShowQuery {
    ShowQuery {
        kitsu_id: kitsu.to_string(),
        title: args.title.clone(),
        aliases: args.alt_titles.clone(),
        mal_id: None,
        episode_count: args.episode_count,
        year: args.year,
        subtype: args.subtype.clone(),
        status: None,
        filing: Filing::Unread,
        episodes: Vec::new(),
    }
}
