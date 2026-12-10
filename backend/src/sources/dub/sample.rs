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

#[cfg(test)]
#[path = "sample_prop_test.rs"]
mod prop_tests;
