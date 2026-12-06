//! What the catalogue knows of a show, asked for by code that does
//! not yet know which mode the launch runs in.
//!
//! The catalogue's reads for the video sources
//! ([`crate::foundation`]) ask Kitsu, may ask a source, and keep a
//! row of their own. None of that may happen on the released path.
//! They take the value only the video sources' mode hands over, so
//! this is the one way to them from code that holds no mode yet: it
//! reads the mode, and on the released path it answers `None` having
//! asked, read and kept nothing.

use std::sync::Arc;

use crate::app::AppState;
use crate::foundation::{Ask, Show, Witness};
use crate::sources::Cx;

use super::mode::{of, Mode};

/// What the catalogue knows of the show `ask` names, when the launch
/// runs the video sources ([`crate::foundation::show`]). `None` on
/// the released path, where nothing is asked, read or kept.
pub async fn show(
    state: &Arc<AppState>,
    ask: &Ask<'_>,
    cx: &Cx,
    witnesses: &[&dyn Witness],
) -> Option<Show> {
    // Not written yet: no mode reads the catalogue.
    let _ = (ask, cx, witnesses, crate::foundation::show);
    match of(state).await {
        Mode::Legacy | Mode::Sources(_) => None,
    }
}

#[cfg(test)]
#[path = "catalogue_test.rs"]
mod tests;
