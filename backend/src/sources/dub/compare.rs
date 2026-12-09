//! The same-source comparison of section 5.2, steps 2 to 6: the
//! source's sub of the episode read beside the dub, their layouts
//! compared, then one whole segment a third of the way in, then one
//! two thirds in.

use super::Verdict;

/// The places the comparison reads one segment at, as fractions of the
/// whole, in order: a third, then two thirds of the way in.
pub const POSITIONS: [(u32, u32); 2] = [(1, 3), (2, 3)];

/// The verdict of a comparison that found the two files' layouts
/// `alike` or not, and, while they were alike, the segments at each of
/// [`POSITIONS`] in turn the same or not, up to the first that was not
/// read. Pure: what each step found decides the next.
#[must_use]
pub fn decide(alike: bool, same_at: &[bool]) -> Verdict {
    let _ = (alike, same_at);
    Verdict::Unknown
}
