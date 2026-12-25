//! What the catalogue knows of a show, asked for by code that does
//! not yet know which mode the launch runs in.
//!
//! The catalogue's reads for the video sources
//! ([`crate::foundation`]) ask Kitsu, may ask a source, and keep
//! rows of their own: a show's filing, the count of rows Kitsu
//! served on a page they fetched, and a copy of an entry the page
//! may not keep. None of that may happen on the released path.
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
    show_asking(state, ask, cx, witnesses, None).await
}

/// [`show`], asking AniList at `anilist`: a test's stub, or `None`
/// for AniList's own address.
pub(crate) async fn show_asking(
    state: &Arc<AppState>,
    ask: &Ask<'_>,
    cx: &Cx,
    witnesses: &[&dyn Witness],
    anilist: Option<&str>,
) -> Option<Show> {
    match of(state).await {
        Mode::Legacy => None,
        Mode::Sources(on) => {
            Some(crate::foundation::show_asking(state, on, ask, cx, witnesses, anilist).await)
        }
    }
}

#[cfg(test)]
#[path = "catalogue_test.rs"]
mod tests;
