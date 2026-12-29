//! Whether a source asked by number has one episode: one page, or
//! what it noted of the episode within the hour.

use super::{at, kept_answers, place, ByNumber};
use crate::sources::{notes, Audio, Cx, ShowQuery, SiteAccess, SourceError};

impl ByNumber {
    /// Whether the site has the show's episode `number` in `audio`:
    /// a "not there" noted within the hour answers no request, for a
    /// show known to have finished ([`notes::holds_for`]), and
    /// otherwise the site's page for it is asked within `within`, its
    /// answer noted and its outcome counted in the source's health.
    /// An episode with no place on the show's entry, or a show whose
    /// filing says nothing, is answered as [`super::Source::resolve`]
    /// answers it, with no request.
    pub(super) async fn has_one(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        audio: Audio,
        number: u32,
        within: std::time::Duration,
    ) -> Result<bool, SourceError> {
        let (entry, episode) = at(show, number)?;
        let scope = self.scope(show, audio);
        let here = place(show, entry).named();
        if kept_answers(cx)
            && notes::holds_for(&self.pool, show)
            && notes::kept_at(&self.pool, &scope, &here, number).not_there(self.now())
        {
            return Ok(false);
        }
        if cx.site == SiteAccess::Closed {
            return Err(SourceError::Inconclusive);
        }
        let by = tokio::time::Instant::now() + within;
        let has = self.heard(cx, self.pages.has_by(entry, episode, audio, by).await)?;
        if has {
            notes::note_there_anywhere(&self.pool, &scope, number);
        } else {
            notes::note_not_there_at(&self.pool, &scope, &here, number, self.now());
        }
        Ok(has)
    }
}
