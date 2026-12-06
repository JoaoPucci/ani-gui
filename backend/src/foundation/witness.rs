//! A source asked by tracker number, answering for one MyAnimeList
//! entry rather than for a show.
//!
//! One question in the catalogue's reading of a show cannot be
//! answered from Kitsu and the trackers' public data: how many
//! episodes a MyAnimeList entry holds when several Kitsu entries are
//! filed on it. The app reads no tracker's entry without a user's
//! account, so the entry's total is taken from a site that serves the
//! entry: it holds exactly so many when the site has the last of them
//! and not the one after.
//!
//! Any source asked by tracker number can be that site. Which ones
//! are usable is for whoever calls the catalogue to say, by the list
//! of witnesses it hands over, in the order they are to be asked. No
//! source is named here.

use crate::sources::{Cx, SourceError, SourceId};

/// A source that can say whether it holds one episode of a
/// MyAnimeList entry.
#[async_trait::async_trait]
pub trait Witness: Send + Sync {
    /// Which source this is. Kept with what its answer settled.
    fn id(&self) -> SourceId;

    /// Whether the source holds episode `episode` of MyAnimeList
    /// entry `entry`, in the original audio.
    ///
    /// # Errors
    /// As the source answers any question
    /// ([`crate::sources::SourceError`]). "Not carried" and "no such
    /// episode" are answers, and are read as not holding it. A source
    /// that could not be reached, or whose answer settles nothing,
    /// did not answer.
    async fn holds(&self, cx: &Cx, entry: u32, episode: u32) -> Result<bool, SourceError>;
}
