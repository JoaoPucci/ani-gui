//! The episodes a source is asked for to find how far it goes.
//!
//! A source asked by MyAnimeList number has no list to read, so how
//! far it goes for a show in one audio is found by asking it for
//! single episodes. [`Walk`] says which, one at a time, from what the
//! answers so far showed. It is pure: it asks nothing itself, and
//! whoever drives it may put a pacer in front of each ask.
//!
//! With a ceiling (Kitsu's count for a finished show, a hint for one
//! on air), the ceiling first: the source usually carries it, and one
//! ask ends the walk. With nothing confirmed, the first episode next,
//! since a show the source lacks there it lacks altogether. Then the
//! one before the ceiling, the usual lag. Then halving between the
//! highest episode seen and the lowest one missing.
//!
//! With no ceiling, upward from the episode held: one past it, two
//! past it, four past it, and so on until one is missing, then
//! halving as above.
//!
//! A viewer's check again holds nothing. Where the kept reach is below
//! the ceiling, or there is none, it asks for the episode the kept
//! reach names, after the ceiling, and goes on from it as above when
//! the source still has it, or from nothing with it heard missing when
//! it does not.
//!
//! A missing episode ends the run only when the one after it is
//! missing too: a hole is not the end. The first episode is the
//! exception, as a show with no first episode is read as not carried.
//!
//! Deliberately incomplete: halving reads an audio as a run from
//! episode 1 with at most single holes. Two missing in a row end the
//! run, and the episodes past them are not asked: a source carrying
//! episodes 1 to 12 and 25 to 36 is read as reaching 12. Nor are the
//! episodes below the one reached each asked.
//!
//! A walk asks at most [`MAX_ASKS`] episodes, then stops with what it
//! confirmed.

/// The most episodes one walk asks for. Halving takes about
/// `2·log2(n) + 2` asks for a first visit with no ceiling to a source
/// carrying `n` episodes with no holes, which fits any run up to 2^15;
/// the longest-running shows are under 2^11. A hole met while halving
/// costs about one halving more, so a walk over a long run with holes
/// can be cut, a first visit with no ceiling with one hole already:
/// the walk then keeps what it confirmed, without saying the run
/// ended there, and the next read walks on from it, a check again
/// once the site has the kept episode still ([`Walk::rechecking`]).
/// This bounds what one survey can cost a source's site, whatever the
/// site answers.
pub const MAX_ASKS: u32 = 32;

/// What a walk does next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// Ask for this episode.
    Ask(u32),
    /// The walk ran to its end: [`Walk::through`] is how far the
    /// source goes, as far as the walk reads it.
    Ended,
    /// The walk used its allowance before its end:
    /// [`Walk::through`] is only what it confirmed.
    Cut,
}

/// One walk over a show in one audio.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Walk {
    /// The highest episode seen, or held; 0 for none.
    seen: u32,
    /// The episode the walk started from, which upward steps are
    /// counted from.
    base: u32,
    /// The episodes heard missing.
    missing: Vec<u32>,
    /// The ceiling, when there is one.
    cap: Option<u32>,
    /// How many episodes were asked for.
    asked: u32,
    /// For a check again, the episode the kept reach names, until the
    /// site is asked for it ([`Walk::rechecking`]).
    vouch: Option<u32>,
}

impl Walk {
    /// The walk from `held`, the episode already confirmed, under
    /// `cap`.
    #[must_use]
    pub fn from(held: u32, cap: Option<u32>) -> Self {
        let seen = cap.map_or(held, |cap| held.min(cap));
        Self {
            seen,
            base: seen,
            missing: Vec::new(),
            cap,
            asked: 0,
            vouch: None,
        }
    }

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

    /// What to do next.
    #[must_use]
    pub fn step(&self) -> Step {
        match self.next() {
            None => Step::Ended,
            Some(_) if self.asked >= MAX_ASKS => Step::Cut,
            Some(episode) => Step::Ask(episode),
        }
    }

    /// The episode to ask for next, or `None` when the walk has ended.
    fn next(&self) -> Option<u32> {
        let seen = self.seen;
        if self.cap.is_some_and(|cap| seen >= cap) {
            return None;
        }
        if let Some(kept) = self.vouch {
            // After the ceiling, which usually ends the walk alone.
            if self.cap.is_none_or(|cap| self.missing.contains(&cap)) {
                return Some(kept);
            }
        }
        let Some(missing) = self.lowest_missing() else {
            return match self.cap {
                Some(cap) => Some(cap),
                None => self.upward(),
            };
        };
        if missing == seen + 1 {
            // A hole, unless the one after it is missing too, or the
            // hole is the first episode.
            let after = missing.checked_add(1)?;
            let past_cap = self.cap.is_some_and(|cap| after > cap);
            if seen == 0 || past_cap || self.missing.contains(&after) {
                return None;
            }
            return Some(after);
        }
        if seen == 0 {
            return Some(1);
        }
        if self.cap == Some(missing) {
            return Some(missing - 1);
        }
        Some(seen + (missing - seen) / 2)
    }

    /// The next upward step with no ceiling: one past the start, then
    /// twice as far past it each time.
    fn upward(&self) -> Option<u32> {
        let stride = (self.seen - self.base).max(1);
        let next = self.seen.checked_add(stride);
        match next {
            Some(next) => Some(next),
            None => self.seen.checked_add(1),
        }
    }

    /// The lowest episode heard missing above the highest seen.
    fn lowest_missing(&self) -> Option<u32> {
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

    /// The highest episode confirmed so far, or held.
    #[must_use]
    pub const fn through(&self) -> u32 {
        self.seen
    }

    /// How many episodes were asked for.
    #[must_use]
    pub const fn asked(&self) -> u32 {
        self.asked
    }
}

#[cfg(test)]
#[path = "walk_test.rs"]
mod tests;

#[cfg(test)]
#[path = "walk_prop_test.rs"]
mod prop_tests;
