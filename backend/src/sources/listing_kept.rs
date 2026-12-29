//! What a source with a list of shows of its own answers from what it
//! keeps, with no request made.

use super::row::{entry, read};
use super::ListingSource;
use crate::commands::availability;
use crate::sources::{Audio, RequestClass, ShowQuery, SourceError, Survey};

impl ListingSource {
    /// The source's kept row for `show` in `audio`, read as what the
    /// source says to a request of `class`. No request is made.
    ///
    /// A check again, a viewer's or the quiet one, is told the row
    /// that says the show is there past its window: it reaches a source
    /// closed to it only when the source cannot be asked or its site
    /// has just failed the ask, and what it is told then is read for what
    /// exists and cannot be played now, never for what plays.
    pub(super) fn kept(
        &self,
        show: &ShowQuery,
        audio: Audio,
        class: RequestClass,
    ) -> Result<Survey, SourceError> {
        let row = |id: &str| {
            availability::kept_row(&self.state, id, audio.mode()).or_else(|| {
                (!class.kept_answers())
                    .then(|| availability::seen_row(&self.state, id, audio.mode()))
                    .flatten()
            })
        };
        entry(show)
            .and_then(row)
            .map_or(Err(SourceError::Inconclusive), |row| {
                read(&row, self.provider)
            })
    }
}
