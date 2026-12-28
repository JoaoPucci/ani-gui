//! How far a source asked by number goes for a show: answered from
//! its kept reach where that settles it, and walked otherwise.

use super::told::{from_kept, reaching};
use super::{at, cap, kept_answers, place, ByNumber};
use crate::sources::by_number::kept;
use crate::sources::by_number::reach::Reach;
use crate::sources::by_number::walk::{Step, Walk};
use crate::sources::facts::ShowScope;
use crate::sources::{
    notes, Audio, Ceiling, Cx, Filing, Numbered, ShowQuery, SiteAccess, SourceError, Survey,
};

/// What one walk heard.
pub(super) struct Heard {
    pub(super) walk: Walk,
    ended: bool,
    /// What the first episode was heard as, when it was asked.
    first: Option<bool>,
    pub(super) present: Vec<u32>,
    pub(super) missing: Vec<u32>,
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
        let reach = kept::reach(&self.pool, &scope, place(show, entry)).map(|r| within(show, r));
        let carried = kept::carried(&self.pool, &scope, place(show, entry), now);
        if cx.site == SiteAccess::Closed {
            return from_kept(reach, carried, cap, now, cx.class);
        }
        if kept_answers(cx) {
            if carried == Some(false) {
                return Err(SourceError::NotCarried);
            }
            if let Some(reach) = reach.filter(|reach| reach.answers(cap, now)) {
                return Ok(reaching(Some(reach.through)));
            }
        }
        // A check again is what the site says now: nothing is held, and
        // the site is asked again for the episode the kept reach names,
        // so a walk cut by its allowance is got past on the next check,
        // and for each episode it noted missing ([`Self::reasked`]).
        let held = reach.map_or(0, |reach| reach.through);
        let heard = if kept_answers(cx) {
            self.walked(cx, show, audio, Walk::from(held, cap)).await?
        } else {
            let heard = self
                .walked(cx, show, audio, Walk::rechecking(held, cap))
                .await?;
            self.reasked(cx, show, audio, &scope, heard).await
        };
        self.kept_walk(&scope, show, entry, cap, &heard)
    }

    /// Walk the site from `walk`, to its end or its allowance. A
    /// failure stops it, and nothing it heard is kept.
    async fn walked(
        &self,
        cx: &Cx,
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
                    self.heard(cx, self.pages.has(entry, episode, audio).await)?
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
        let at = place(show, entry).named();
        for episode in &heard.missing {
            notes::note_not_there_at(&self.pool, scope, &at, *episode, now);
        }
        for episode in &heard.present {
            notes::note_there_anywhere(&self.pool, scope, *episode);
        }
        let through = heard.walk.through();
        if through == 0 && heard.first == Some(false) {
            self.learned_first(scope, show, entry, false);
            return Err(SourceError::NotCarried);
        }
        if !heard.present.is_empty()
            && kept::carried(&self.pool, scope, place(show, entry), now) != Some(true)
        {
            kept::keep_carried(
                &self.pool,
                scope,
                place(show, entry),
                super::finished(show),
                now,
            );
        }
        let settled = heard.ended.then(|| (cap.unwrap_or(through), now));
        kept::widen(&self.pool, scope, place(show, entry), through, settled);
        Ok(reaching(Some(through)))
    }
}

/// `reach` read no further than the show's part of a shared entry:
/// where the show starts on it is what the facts are kept by, and how
/// many of its episodes are the show's can change under a kept reach.
pub(super) fn within(show: &ShowQuery, reach: Reach) -> Reach {
    match show.filing {
        Filing::Shared { count, .. } => Reach {
            through: reach.through.min(count),
            ..reach
        },
        _ => reach,
    }
}
