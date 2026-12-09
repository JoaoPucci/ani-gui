//! What two files' playlists are compared by when one may be a copy
//! of the other: the segments a media playlist lists, whether two
//! lists are cut alike, which segment plays a given way in, the
//! rendition two masters both offer at their lowest, and a segment's
//! bytes from where its transport stream begins. Nothing here fetches.

/// One segment of a media playlist.
#[derive(Debug, Clone, PartialEq)]
pub struct Segment {
    /// Its length in seconds, as its `#EXTINF` says.
    pub secs: f64,
    /// Its address, joined to the URL the playlist was served from.
    pub url: String,
}

/// The segments `playlist`, served from `served_from`, lists, in
/// order. `None` for anything that is not a media playlist listing at
/// least one segment, and for one a segment of which has a length that
/// is not a number or an address that does not join.
#[must_use]
pub fn segments(playlist: &str, served_from: &str) -> Option<Vec<Segment>> {
    let _ = (playlist, served_from);
    None
}

/// Whether `a` and `b` are cut alike: as many segments, each as long
/// as the other's at its place.
#[must_use]
pub fn same_layout(a: &[Segment], b: &[Segment]) -> bool {
    let _ = (a, b);
    false
}

/// The index of the segment of `segments` playing `num`/`den` of the
/// way through the whole. `None` for no segments, a `den` of zero, or
/// a fraction past the whole.
#[must_use]
pub fn at_fraction(segments: &[Segment], num: u32, den: u32) -> Option<usize> {
    let _ = (segments, num, den);
    None
}

/// The renditions of masters `a`, served from `a_from`, and `b`,
/// served from `b_from`, at the lowest height both offer, each joined
/// to where its master was served from. `None` when they share no
/// height, or a rendition's address does not join.
#[must_use]
pub fn lowest_common(a: &str, a_from: &str, b: &str, b_from: &str) -> Option<(String, String)> {
    let _ = (a, a_from, b, b_from);
    None
}

/// `segment` from its first transport-stream sync byte: the first
/// `0x47` that the packets after it, 188 bytes apart, also begin with
/// as far as the segment goes. A host may put something else in front
/// of the stream, such as an image header. A segment with no such
/// byte is itself.
#[must_use]
pub fn from_sync(segment: &[u8]) -> &[u8] {
    segment
}

#[cfg(test)]
#[path = "hls_layout_test.rs"]
mod tests;

#[cfg(test)]
#[path = "hls_layout_prop_test.rs"]
mod prop_tests;
