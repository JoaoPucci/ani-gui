//! Whether a file's length says it is the episode Kitsu describes.
//!
//! Two questions, both pure: whether a file is far from Kitsu's length
//! for the episode ([`far`]), and whether two files are the same length
//! ([`same`]). The thresholds are fitted to a sample of 104 files: 99
//! were within two minutes of Kitsu's length, and the wrong files and
//! long premieres were all far past four minutes and fifteen percent.

/// Off Kitsu's length by more than this is far, however short the
/// episode: four minutes.
const FAR_FLOOR_SECS: f64 = 240.0;

/// Off Kitsu's length by more than this share of it is far, however
/// long the episode.
const FAR_SHARE: f64 = 0.15;

/// Two files this close are the same length, however short: ninety
/// seconds.
const SAME_FLOOR_SECS: f64 = 90.0;

/// Two files within this share of the shorter are the same length,
/// however long.
const SAME_SHARE: f64 = 0.06;

/// Whether a file of `file_secs` seconds is far from Kitsu's length of
/// `kitsu_min` minutes: more than four minutes or fifteen percent of
/// Kitsu's length off it, whichever is larger. A length that is not a
/// number is far from every length.
#[must_use]
pub fn far(file_secs: f64, kitsu_min: u32) -> bool {
    if !file_secs.is_finite() || file_secs < 0.0 {
        return true;
    }
    let kitsu = f64::from(kitsu_min) * 60.0;
    (file_secs - kitsu).abs() > FAR_FLOOR_SECS.max(kitsu * FAR_SHARE)
}

/// Whether two files of `a_secs` and `b_secs` seconds are the same
/// length: within ninety seconds or six percent of the shorter,
/// whichever is larger. A length that is not a number is the same as
/// no length.
#[must_use]
pub fn same(a_secs: f64, b_secs: f64) -> bool {
    if !a_secs.is_finite() || !b_secs.is_finite() {
        return false;
    }
    (a_secs - b_secs).abs() <= SAME_FLOOR_SECS.max(a_secs.min(b_secs) * SAME_SHARE)
}

#[cfg(test)]
#[path = "length_check_test.rs"]
mod tests;

#[cfg(test)]
#[path = "length_check_prop_test.rs"]
mod prop_tests;
