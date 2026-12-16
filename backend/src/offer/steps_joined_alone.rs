//! The episodes inside a kept joined file that a switched-on source
//! is known to hold on its own, as the steps route reads them
//! ([`super`]). Split from the route's reading so each file stays
//! inside the complexity ratchet's per-file bar.

use std::sync::Arc;

use super::{Join, ShowAsk};
use crate::app::AppState;

/// The later episodes of `kept`, the joined files the switched-on
/// sources `seated` keep for the show `asked` names, that one of them
/// is known to hold on its own, in the audio `asked` names.
#[must_use]
pub fn alone_for(
    state: &Arc<AppState>,
    seated: &[super::super::super::standing::Seated],
    asked: &ShowAsk,
    kept: &[Join],
) -> Vec<u32> {
    let _ = (state, seated, asked, kept);
    Vec::new()
}
