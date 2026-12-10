//! The quiet settle of a guessed (≈) Continue card in the video
//! sources: whether the show a guessed card's play streams is the show
//! the card's history row was written by, as read by the source that
//! brings the settle ([`crate::sources::Brings::guess_settle`]). The
//! play never waits for it: its answer says where the settle stands
//! ([`GuessSettle`]), and a settle still reading carries a ticket the
//! page waits on ([`crate::commands::held_fill::wait_any`]), landed when
//! the guess settled.

use serde::Serialize;

/// Where a guessed card's quiet settle stands as its play answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SettleState {
    /// Still reading: the ticket lands when the guess settles, and
    /// ends unlanded when it does not.
    Settling,
    /// The streamed show is the row's: the guess stands for it.
    Settled,
    /// Nothing settles it: the viewer is asked.
    Ask,
}

/// What a guessed card's play tells the page of its quiet settle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct GuessSettle {
    /// Where it stands.
    pub state: SettleState,
    /// The ticket of the read still running, for [`SettleState::Settling`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ticket: Option<u64>,
}

/// What a page asks of a guessed card's settle once the read it
/// followed ended, landed or not: whether what is known now, with no
/// request to any source, settles the guess that the history row
/// `guess_row` was written by the Kitsu entry `kitsu_id`.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct GuessSettleAsk {
    /// The card's history row.
    pub guess_row: String,
    /// The Kitsu entry the card's session streams.
    pub kitsu_id: String,
}

/// Where a guessed card's quiet settle stands, as the source that
/// brings it says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Settle {
    /// The streamed show is the row's.
    Settled,
    /// Nothing settles it.
    Ask,
    /// A read is running under this ticket.
    Settling(u64),
}

impl Settle {
    /// What the page is told of it.
    #[must_use]
    pub const fn told(self) -> GuessSettle {
        match self {
            Self::Settled => GuessSettle {
                state: SettleState::Settled,
                ticket: None,
            },
            Self::Ask => GuessSettle {
                state: SettleState::Ask,
                ticket: None,
            },
            Self::Settling(ticket) => GuessSettle {
                state: SettleState::Settling,
                ticket: Some(ticket),
            },
        }
    }
}

impl Settle {
    /// `self` as the play answers it: still reading counts as settled
    /// when what the settling source `knows` now settles it, a read that
    /// landed while the play resolved. `knows` is asked of a read alone.
    #[must_use]
    pub fn answered(self, knows: impl FnOnce() -> bool) -> Self {
        match self {
            Self::Settling(_) if knows() => Self::Settled,
            other => other,
        }
    }
}

/// The source whose `brings` lists the quiet settle, if one does.
fn settler() -> Option<super::SourceId> {
    super::ORDER
        .iter()
        .copied()
        .find(|id| id.descriptor().brings.guess_settle)
}

/// What the source that brings the settle says of the guess that the
/// history row `row` was written by `show`, asked in `audio`: from what
/// it knows, or, when `reads`, from a read it starts now and that the
/// returned ticket follows. A source switched off says nothing settles
/// it; one down says only what it knows. With no such source, nothing
/// does.
#[must_use]
pub fn settle(
    state: &std::sync::Arc<crate::app::AppState>,
    on: crate::offer::SourcesOn,
    row: &str,
    show: &crate::sources::ShowQuery,
    audio: crate::sources::Audio,
    reads: bool,
) -> Settle {
    match settler() {
        Some(super::SourceId::Hianime) => {
            super::hianime::guess_settle::settle(state, on, row, show, audio, reads)
        }
        Some(super::SourceId::Megaplay | super::SourceId::Zokoanime) | None => Settle::Ask,
    }
}

/// What the settling source knows now of the guess that the row `row`
/// was written by the Kitsu entry `kitsu_id`, with no request to it: settled,
/// or nothing settles it. A source switched off knows nothing.
#[must_use]
pub fn remembered(
    state: &std::sync::Arc<crate::app::AppState>,
    on: crate::offer::SourcesOn,
    row: &str,
    kitsu_id: &str,
) -> Settle {
    match settler() {
        Some(super::SourceId::Hianime) => {
            super::hianime::guess_settle::remembered(state, on, row, kitsu_id)
        }
        Some(super::SourceId::Megaplay | super::SourceId::Zokoanime) | None => Settle::Ask,
    }
}

/// Whether what the settling source knows now settles the guess that
/// the row `row` was written by the Kitsu entry `kitsu_id`: a read
/// that landed while the play resolved.
#[must_use]
pub fn settled_now(state: &crate::app::AppState, row: &str, kitsu_id: &str) -> bool {
    match settler() {
        Some(super::SourceId::Hianime) => {
            super::hianime::guess_settle::known(&state.cache_pool, kitsu_id, row)
                == Some(Settle::Settled)
        }
        Some(super::SourceId::Megaplay | super::SourceId::Zokoanime) | None => false,
    }
}

#[cfg(test)]
#[path = "guess_test.rs"]
mod tests;
