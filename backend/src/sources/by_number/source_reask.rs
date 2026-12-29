//! What a check again asks a source by number besides its walk: the
//! episodes it noted missing within the hour ([`super::survey`]).

use super::survey::Heard;
use super::ByNumber;
use crate::sources::by_number::walk::MAX_ASKS;
use crate::sources::facts::ShowScope;
use crate::sources::{notes, Audio, Cx, Numbered, ShowQuery};

impl ByNumber {
    /// `heard`, with the site asked again for each episode up to the
    /// walk's reach that the source noted missing within the hour and
    /// the walk did not ask, within what is left of the walk's
    /// allowance. Such a note holds the episode back from every check
    /// of a show known to have finished ([`notes::holds_for`]), and a
    /// check again is what the site says now; for any other show the
    /// note holds nothing and nothing more is asked. A request that
    /// fails ends the asking: what the walk heard, and what was heard
    /// since, still answer, and the failure is the source's health's
    /// to count.
    pub(super) async fn reasked(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        audio: Audio,
        scope: &ShowScope<'_>,
        mut heard: Heard,
    ) -> Heard {
        if !notes::holds_for(&self.pool, show) {
            return heard;
        }
        let left = MAX_ASKS.saturating_sub(heard.walk.asked()) as usize;
        let noted = notes::not_there_upto(&self.pool, scope, heard.walk.through(), self.now());
        let unasked: Vec<u32> = noted
            .into_iter()
            .filter(|episode| !heard.missing.contains(episode) && !heard.present.contains(episode))
            .take(left)
            .collect();
        for episode in unasked {
            let Numbered::At { entry, episode: on } = show.numbered(episode) else {
                continue;
            };
            match self.heard(cx, self.pages.has(entry, on, audio).await) {
                Ok(true) => heard.present.push(episode),
                Ok(false) => heard.missing.push(episode),
                Err(_) => break,
            }
        }
        heard
    }
}
