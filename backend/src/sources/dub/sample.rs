//! Which first dub plays the self-check samples (section 5.4): every
//! [`EVERY`]th one per source on an install, starting from an offset
//! of the install's own, so that installs do not all sample the same
//! plays.

/// One play in this many is sampled.
pub const EVERY: u64 = 20;

/// Whether the play counted after `seen` earlier ones, on an install
/// whose offset is `offset`, is sampled. Any offset is read modulo
/// [`EVERY`]; an install drawn offset 0 samples its first play.
#[must_use]
pub const fn sampled(seen: u64, offset: u64) -> bool {
    (seen % EVERY + offset % EVERY).is_multiple_of(EVERY)
}

/// How many checks must come back clean, every counted play checked,
/// before a source whose record was set aside is sampled again.
pub const RECHECK: u64 = 20;

/// The recheck of a source after a set-aside, `rechecking` clean checks
/// in (`None`: none runs), once a check finds `found`: one more clean
/// check, over at the [`RECHECK`]th; over at a hit, which puts the
/// source under the full check for good; and as it was after a check
/// that could not say, which shows nothing clean.
#[must_use]
pub const fn rechecked(rechecking: Option<u64>, found: &super::install::Found) -> Option<u64> {
    use super::install::Found;
    match (rechecking, found) {
        (None, _) | (Some(_), Found::Hit(_)) => None,
        (Some(clean), Found::Unknown) => Some(clean),
        (Some(clean), Found::Clean) => {
            let clean = clean.saturating_add(1);
            if clean >= RECHECK {
                None
            } else {
                Some(clean)
            }
        }
    }
}

#[cfg(test)]
#[path = "sample_prop_test.rs"]
mod prop_tests;
