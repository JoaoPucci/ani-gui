//! The vocabulary the resolver speaks to the loading overlay.
//!
//! Resolving a stream takes several seconds — a search, a listing, an
//! episode's languages row, then the embed — so the play and download
//! commands report their position as they go and the API layer relays
//! each one as an SSE `progress` event.
//!
//! Every variant is structured rather than prose. The resolver runs in
//! the backend, which never returns localized strings: it names the
//! provider or the show it matched, and the renderer interpolates that
//! into its own copy. A play in the video sources says only that it is
//! still working, and names no site.

use serde::{Deserialize, Serialize};

/// One step of a native resolve, as the renderer's loading overlay
/// consumes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum ProgressLine {
    /// The resolver started searching a provider.
    Searching {
        /// Provider label (`hianime`).
        provider: String,
    },
    /// The resolver picked a show out of the search results.
    Matched {
        /// The picked show's display title.
        title: String,
    },
    /// The resolver has the episode's embeds in hand and is about to
    /// extract a playable URL from them.
    LinksFetched {
        /// Provider label (`hianime`).
        provider: String,
    },
    /// A play in the video sources is still working: nothing served
    /// yet, five seconds in. It names no source: which site is asked
    /// is not the viewer's concern.
    StillWorking,
}
