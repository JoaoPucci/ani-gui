//! The watchdog of a play (see [`super::WATCHDOG`]): split from the
//! walk so each file stays inside the complexity ratchet's per-file
//! bar.

use super::{DEADLINE, WATCHDOG};
use crate::sources::SourceId;

/// When a play began, as its watchdog counts: the moment it is due,
/// and whether `on_still` has been told.
#[derive(Debug)]
pub struct Since {
    pub(super) due: tokio::time::Instant,
    /// When the play's minute is up ([`super::DEADLINE`]).
    deadline: tokio::time::Instant,
    /// The source `on_still` was told of before the plan ran, if it
    /// was: the plan's first step does not tell it of that one again.
    pub(super) told: Option<Option<SourceId>>,
}

impl Since {
    /// A play beginning now.
    #[must_use]
    pub fn now() -> Self {
        Self::began(tokio::time::Instant::now())
    }

    /// A play that began at `at`.
    #[must_use]
    pub fn began(at: tokio::time::Instant) -> Self {
        Self {
            due: at + WATCHDOG,
            deadline: at + DEADLINE,
            told: None,
        }
    }

    /// When the play's minute is up.
    #[must_use]
    pub const fn deadline(&self) -> tokio::time::Instant {
        self.deadline
    }
}

/// `work`, done before any source is asked, with `on_still` told of
/// `first` if the watchdog comes due meanwhile.
pub async fn before<F: std::future::Future>(
    work: F,
    since: &mut Since,
    first: Option<SourceId>,
    on_still: &mut (dyn FnMut(SourceId) + Send),
) -> F::Output {
    if since.told.is_some() {
        return work.await;
    }
    tokio::pin!(work);
    tokio::select! {
        out = &mut work => return out,
        () = tokio::time::sleep_until(since.due) => {}
    }
    if let Some(id) = first {
        on_still(id);
    }
    since.told = Some(first);
    work.await
}

/// The watchdog: tells `on_still`, once a play has run [`WATCHDOG`]
/// with nothing served, which source it is asking, and again at each
/// source asked after. What the page is shown of it is the caller's,
/// and names no site.
pub(super) struct Watch<'f> {
    pub(super) due: tokio::time::Instant,
    pub(super) told: bool,
    /// The source `on_still` was last told of before the plan ran.
    pub(super) last: Option<SourceId>,
    pub(super) on_still: &'f mut (dyn FnMut(SourceId) + Send),
}

impl Watch<'_> {
    /// A source is about to be asked.
    pub(super) fn asking(&mut self, id: SourceId) {
        if self.told && self.last.take() != Some(id) {
            (self.on_still)(id);
        }
    }

    /// `work`, done for `id`, with `on_still` told if the watchdog comes
    /// due meanwhile.
    pub(super) async fn over<F: std::future::Future>(
        &mut self,
        id: SourceId,
        work: F,
    ) -> F::Output {
        tokio::pin!(work);
        loop {
            tokio::select! {
                out = &mut work => return out,
                () = tokio::time::sleep_until(self.due), if !self.told => {
                    self.told = true;
                    (self.on_still)(id);
                }
            }
        }
    }
}
