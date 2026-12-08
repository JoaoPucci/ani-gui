//! What a walk is told, and the steps it works out from it: the
//! answers to its asks, a check again's ask for what was kept, and the
//! upward and halving bounds ([`super::Walk`]).

use super::Walk;

impl Walk {
    /// The walk of a check again under `cap`, where `kept` is the
    /// episode the kept reach names. Nothing is held. Where `kept` is
    /// above 0 and below the ceiling, or there is none, the site is
    /// asked for it before anything else but the ceiling: the walk goes
    /// on from `kept` when the site still has it, and from nothing with
    /// `kept` heard missing when it does not. Otherwise it is a first
    /// visit's walk. So a check again says what the site has now, and
    /// gets past where a walk cut by its allowance stopped while the
    /// site still has what was seen.
    #[must_use]
    pub fn rechecking(kept: u32, cap: Option<u32>) -> Self {
        let vouch = (kept > 0 && cap.is_none_or(|cap| kept < cap)).then_some(kept);
        Self {
            vouch,
            ..Self::from(0, cap)
        }
    }

    /// For a check again, the kept episode when it is to be asked now:
    /// after the ceiling, which usually ends the walk alone.
    pub(super) fn vouched(&self) -> Option<u32> {
        self.vouch
            .filter(|_| self.cap.is_none_or(|cap| self.missing.contains(&cap)))
    }

    /// The next upward step with no ceiling: one past the start, then
    /// twice as far past it each time.
    pub(super) fn upward(&self) -> Option<u32> {
        let stride = (self.seen - self.base).max(1);
        let next = self.seen.checked_add(stride);
        match next {
            Some(next) => Some(next),
            None => self.seen.checked_add(1),
        }
    }

    /// The lowest episode heard missing above the highest seen.
    pub(super) fn lowest_missing(&self) -> Option<u32> {
        self.missing
            .iter()
            .copied()
            .filter(|m| *m > self.seen)
            .min()
    }

    /// The source has `episode`.
    pub fn present(&mut self, episode: u32) {
        self.asked += 1;
        if self.vouch.take_if(|kept| *kept == episode).is_some() {
            // Still there: on from it, as a read from what is held.
            self.base = episode;
        }
        self.seen = self.seen.max(episode);
    }

    /// The source does not have `episode`.
    pub fn absent(&mut self, episode: u32) {
        self.asked += 1;
        self.vouch.take_if(|kept| *kept == episode);
        if !self.missing.contains(&episode) {
            self.missing.push(episode);
        }
    }
}
