//! How far a source asked by number goes for a show: answered from
//! its kept reach where that settles it, and walked otherwise.

use super::{at, cap, kept_answers, ByNumber};
use crate::sources::by_number::kept;
use crate::sources::by_number::reach::Reach;
use crate::sources::by_number::walk::{Step, Walk};
use crate::sources::facts::ShowScope;
use crate::sources::{
    notes, Audio, Ceiling, Cx, Numbered, ShowQuery, SiteAccess, SourceError, Survey,
};

/// A survey reaching `reach`, listing nothing else.
const fn reaching(reach: Option<u32>) -> Survey {
    Survey {
        reach,
        extras: Vec::new(),
        versions: Vec::new(),
    }
}

/// What the kept facts say where no request may be made: "not
/// carried" while it stands; how far, while the reach vouches for it;
/// that the show is there, while anything says so; and nothing
/// settled otherwise.
fn from_kept(
    reach: Option<Reach>,
    carried: Option<bool>,
    cap: Option<u32>,
    now: u64,
) -> Result<Survey, SourceError> {
    if carried == Some(false) {
        return Err(SourceError::NotCarried);
    }
    match reach {
        Some(reach) if reach.vouches(cap, now) => Ok(reaching(Some(reach.through))),
        Some(reach) if reach.through > 0 => Ok(reaching(None)),
        _ if carried == Some(true) => Ok(reaching(None)),
        _ => Err(SourceError::Inconclusive),
    }
}

/// What one walk heard.
struct Heard {
    walk: Walk,
    ended: bool,
    /// What the first episode was heard as, when it was asked.
    first: Option<bool>,
    present: Vec<u32>,
    missing: Vec<u32>,
}

impl ByNumber {
    pub(super) async fn surveyed(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        audio: Audio,
        ceiling: Ceiling,
    ) -> Result<Survey, SourceError> {
        let (entry, _) = at(show, 1)?;
        let scope = self.scope(show, audio);
        let now = self.now();
        let cap = cap(show, ceiling);
        let reach = kept::reach(&self.pool, &scope, entry);
        let carried = kept::carried(&self.pool, &scope, entry, now);
        if cx.site == SiteAccess::Closed {
            return from_kept(reach, carried, cap, now);
        }
        if kept_answers(cx) {
            if carried == Some(false) {
                return Err(SourceError::NotCarried);
            }
            if let Some(reach) = reach.filter(|reach| reach.answers(cap, now)) {
                return Ok(reaching(Some(reach.through)));
            }
        }
        // A check again is what the site says now: its walk starts as
        // a first visit's, from nothing held.
        let held = reach
            .filter(|_| kept_answers(cx))
            .map_or(0, |reach| reach.through);
        let heard = self.walked(show, audio, Walk::from(held, cap)).await?;
        self.kept_walk(&scope, show, entry, cap, &heard)
    }

    /// Walk the site from `walk`, to its end or its allowance. A
    /// failure stops it, and nothing it heard is kept.
    async fn walked(
        &self,
        show: &ShowQuery,
        audio: Audio,
        mut walk: Walk,
    ) -> Result<Heard, SourceError> {
        let (mut present, mut missing, mut first) = (Vec::new(), Vec::new(), None);
        let ended = loop {
            let episode = match walk.step() {
                Step::Ask(episode) => episode,
                Step::Ended => break true,
                Step::Cut => break false,
            };
            let has = match show.numbered(episode) {
                Numbered::At { entry, episode } => {
                    self.heard(self.pages.has(entry, episode, audio).await)?
                }
                // Not the show's on its entry: nothing to ask.
                _ => false,
            };
            if episode == 1 {
                first = Some(has);
            }
            if has {
                walk.present(episode);
                present.push(episode);
            } else {
                walk.absent(episode);
                missing.push(episode);
            }
        };
        Ok(Heard {
            walk,
            ended,
            first,
            present,
            missing,
        })
    }

    /// Keep what a walk heard, and answer with it.
    fn kept_walk(
        &self,
        scope: &ShowScope<'_>,
        show: &ShowQuery,
        entry: u32,
        cap: Option<u32>,
        heard: &Heard,
    ) -> Result<Survey, SourceError> {
        let now = self.now();
        for episode in &heard.missing {
            notes::note_not_there(&self.pool, scope, *episode, now);
        }
        for episode in &heard.present {
            notes::note_there(&self.pool, scope, *episode);
        }
        let through = heard.walk.through();
        if through == 0 && heard.first == Some(false) {
            self.learned_first(scope, show, entry, false);
            return Err(SourceError::NotCarried);
        }
        if !heard.present.is_empty() && kept::carried(&self.pool, scope, entry, now) != Some(true) {
            kept::keep_carried(&self.pool, scope, entry, true, super::finished(show), now);
        }
        let settled = heard.ended.then(|| (cap.unwrap_or(through), now));
        kept::widen(&self.pool, scope, entry, through, settled);
        Ok(reaching(Some(through)))
    }
}
