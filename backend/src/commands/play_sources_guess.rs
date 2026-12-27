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

    /// What is known now of the guess, with no request to any source:
    /// the show the card's row records as it stands now, else what the
    /// settling source remembers. Asked once a read the page followed
    /// ended, landed or not (a ticket the backend no longer remembers
    /// ends unlanded), and before a late record still due is made.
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
    /// title. A row that is not in the history — removed, or a history
    /// that could not be read — leaves the key empty, and mark-watched
    /// looks for the card's row again as it records.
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

    /// `settle` as the play answers it: the card's row read again as it
    /// stands now ([`Self::by_row`]), as the viewer may have linked the
    /// card while the play resolved; for a row that still records no
    /// show, what the play started with, a read that landed meanwhile
    /// counting as settled ([`Settle::answered`]).
    pub(crate) fn answered(&self, state: &AppState, settle: Settle) -> Settle {
        self.by_row(state, || {
            settle.answered(|| guess::settled_now(state, self.row, self.kitsu))
        })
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

#[path = "play_sources_guess_write.rs"]
mod write;
