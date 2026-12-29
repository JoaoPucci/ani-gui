//! What a source asked by number hears from its site: each request's
//! outcome recorded as the source's health, and what the site said of
//! the show kept as the source's facts. And what those facts say
//! alone, where no request may be made.

use super::{finished, place, ByNumber};
use crate::error::AniError;
use crate::sources::by_number::kept;
use crate::sources::by_number::reach::Reach;
use crate::sources::facts::ShowScope;
use crate::sources::health::{self, Outcome};
use crate::sources::{notes, Cx, RequestClass, ShowQuery, SourceError, Survey};

impl ByNumber {
    /// `answer`, from one request to the site for `cx`, as the source
    /// gives it, with its outcome recorded as the source's health.
    pub(super) fn heard<T>(&self, cx: &Cx, answer: Result<T, AniError>) -> Result<T, SourceError> {
        match answer {
            Ok(value) => {
                self.answered();
                Ok(value)
            }
            Err(error) => Err(self.failed(cx, error)),
        }
    }

    /// Record that the site answered.
    pub(super) fn answered(&self) {
        health::record(
            &self.pool,
            self.descriptor.id,
            Outcome::Answered,
            self.now(),
        );
    }

    /// `error`, from a request to the site for `cx`, as the source
    /// gives it: a failure of the site's is
    /// [`SourceError::Unreachable`], and counts against the source
    /// only when a viewer waits on `cx` ([`health::failure_counts`]);
    /// anything else settles nothing and counts for nothing.
    pub(super) fn failed(&self, cx: &Cx, error: AniError) -> SourceError {
        match health::failure_of(&error) {
            Some(failure) => {
                if health::failure_counts(cx.class) {
                    health::record(
                        &self.pool,
                        self.descriptor.id,
                        Outcome::Failed(failure),
                        self.now(),
                    );
                }
                SourceError::Unreachable(error)
            }
            None => SourceError::Inconclusive,
        }
    }

    /// Keep what the site said of the show's first episode: that the
    /// show is carried, or, for a source never seen with an episode of
    /// it at its place, that it is not.
    pub(super) fn learned_first(
        &self,
        scope: &ShowScope<'_>,
        show: &ShowQuery,
        entry: u32,
        has: bool,
    ) {
        let now = self.now();
        // What was seen only widens: a source seen with episodes is
        // not kept as not carrying the show because it briefly
        // answered no for its first.
        if has {
            kept::keep_carried(&self.pool, scope, place(show, entry), finished(show), now);
            kept::widen(&self.pool, scope, place(show, entry), 1, None);
            notes::note_there_anywhere(&self.pool, scope, 1);
        } else {
            kept::keep_not_carried(&self.pool, scope, place(show, entry), now);
            notes::note_not_there_at(&self.pool, scope, &place(show, entry).named(), 1, now);
        }
    }

    /// Keep that the site was seen with the show's episode `episode`.
    pub(super) fn seen(&self, scope: &ShowScope<'_>, show: &ShowQuery, entry: u32, episode: u32) {
        let now = self.now();
        kept::widen(&self.pool, scope, place(show, entry), episode, None);
        if kept::carried(&self.pool, scope, place(show, entry), now) != Some(true) {
            kept::keep_carried(&self.pool, scope, place(show, entry), finished(show), now);
        }
        notes::note_there_anywhere(&self.pool, scope, episode);
    }
}

/// A survey reaching `reach`, listing nothing else.
pub(super) const fn reaching(reach: Option<u32>) -> Survey {
    Survey {
        reach,
        extras: Vec::new(),
        versions: Vec::new(),
    }
}

/// What the kept facts say where no request may be made, for a
/// request of `class`: "not carried" while it stands; how far, while
/// the reach vouches for it; that the show is there, while anything
/// says so; and nothing settled otherwise.
///
/// A check again, a viewer's or the quiet one, is told how far the
/// source was seen, however long ago that walk was, for as long as the
/// reach is kept (thirty days after it was last written). It reaches a
/// source closed to it only when the source cannot be asked or its site
/// has just failed the ask, and what it is told then is read for what
/// exists and cannot be played now, never for what plays.
pub(super) fn from_kept(
    reach: Option<Reach>,
    carried: Option<bool>,
    cap: Option<u32>,
    now: u64,
    class: RequestClass,
) -> Result<Survey, SourceError> {
    if carried == Some(false) {
        return Err(SourceError::NotCarried);
    }
    let seen = |reach: Reach| !class.kept_answers() && reach.through > 0;
    match reach {
        Some(reach) if reach.vouches(cap, now) || seen(reach) => Ok(reaching(Some(reach.through))),
        Some(reach) if reach.through > 0 => Ok(reaching(None)),
        _ if carried == Some(true) => Ok(reaching(None)),
        _ => Err(SourceError::Inconclusive),
    }
}
