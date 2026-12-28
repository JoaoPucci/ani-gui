//! What a source with a list of its own remembers, as its listing
//! source asks it: an episode served from what the source learned of
//! the show, with no request to its own site.
//!
//! The source's own module keeps what it learned and decides what it
//! may serve from it; [`super::ListingSource`] decides when it is
//! asked. Its site closed to the request, the memory is all it is
//! asked. Open, the memory is asked first for what only the source's
//! list knows of: an extra, an episode past the catalogue's count, a
//! copy other than the numbered one. It takes a third of the ask's
//! budget at most, handed that third as its budget, and the site is
//! asked within the rest ([`super::own::left_after`]).

use async_trait::async_trait;

use super::{Audio, Cx, EpisodeAsk, Served, ShowQuery};
use crate::sources::Captioned;
use crate::sources::KeptPlayable;

/// What a source remembers of the shows its list taught it.
#[async_trait]
pub trait Memory: Send + Sync {
    /// Whether `ask` of `show` is one the memory is asked before the
    /// site: an extra, an episode past the catalogue's count, or a
    /// copy other than the numbered one.
    fn first(&self, show: &ShowQuery, ask: &EpisodeAsk) -> bool;

    /// `ask` of `show`, served from what the source remembers, with no
    /// request to its own site, within `ask`'s budget. `None` when
    /// nothing remembered serves it, or the memory may not be read.
    async fn serve(&self, show: &ShowQuery, ask: &EpisodeAsk) -> Option<Served>;

    /// What of `show` in `audio` the memory can serve, asking its own
    /// site nothing ([`crate::sources::Source::kept_playable`]).
    fn kept_playable(&self, show: &ShowQuery, audio: Audio) -> KeptPlayable;

    /// The pages the source's rows named for `show`'s whole episode
    /// `episode` in `audio` embed, as the memory kept them, or as the
    /// site answers when nothing is kept and `cx` leaves it open
    /// ([`crate::sources::Source::embeds`]). `None` when neither says.
    async fn embeds(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        audio: Audio,
        episode: u32,
    ) -> Option<Vec<String>> {
        let _ = (cx, show, audio, episode);
        None
    }

    /// `ask` of `show`, from the first of the rows the memory kept for
    /// the episode, or the site answers for it as [`Self::embeds`]
    /// reads them, whose file has the viewer's subtitle language, every
    /// row whose page `passed` names left out
    /// ([`crate::sources::Source::captioned`]).
    async fn captioned(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        ask: &EpisodeAsk,
        passed: &crate::sources::Passed,
    ) -> Captioned {
        let _ = (cx, show, ask, passed);
        Captioned::Unknown
    }

    /// How long `served` plays, when the memory served it: measured by
    /// the site whose address served it, not the source's own.
    /// `None` for a stream the memory did not serve; `Some(None)` for
    /// one it served whose length could not be read.
    async fn measure(&self, served: &Served) -> Option<Option<f64>>;
}

/// What `memory` serves of the rows its list names for `ask` of `show`
/// ([`Memory::captioned`]); a source that remembers nothing cannot say.
pub(super) async fn captioned_by(
    memory: Option<&dyn Memory>,
    cx: &Cx,
    show: &ShowQuery,
    ask: &EpisodeAsk,
    passed: &crate::sources::Passed,
) -> Captioned {
    match memory {
        Some(memory) => memory.captioned(cx, show, ask, passed).await,
        None => Captioned::Unknown,
    }
}
