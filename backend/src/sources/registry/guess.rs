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
