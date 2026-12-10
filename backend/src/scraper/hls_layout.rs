//! How a media playlist is cut, for comparing two files' playlists
//! when one may be a copy of the other: the segments it lists, whether
//! two lists are cut alike, and which segment plays a given way in.
//! The rendition two masters share is in `hls_lowest_common.rs`, and
//! where a segment's stream begins in `hls_ts_start.rs`. Nothing here
//! fetches.

/// One segment of a media playlist.
#[derive(Debug, Clone, PartialEq)]
pub struct Segment {
    /// Its length in seconds, as its `#EXTINF` says.
    pub secs: f64,
    /// Its address, joined to the URL the playlist was served from.
    pub url: String,
    /// Its bytes within what its address serves, as its
    /// `#EXT-X-BYTERANGE` says; `None` for all of them.
    pub range: Option<ByteRange>,
}

/// A run of bytes within what an address serves: `len` of them from
/// `start`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ByteRange {
    /// The first byte's offset.
    pub start: u64,
    /// How many bytes.
    pub len: u64,
}

/// The segments `playlist`, served from `served_from`, lists, in
/// order. `None` for anything that is not a media playlist listing at
/// least one segment, and for one a segment of which has a length or a
/// range that is not a number, or an address that does not join. A
/// range with no offset follows the range before it, as hls.js reads
/// it.
#[must_use]
pub fn segments(playlist: &str, served_from: &str) -> Option<Vec<Segment>> {
    if !super::is_hls_playlist(playlist) {
        return None;
    }
    let base = url::Url::parse(served_from).ok()?;
    let mut listed = Vec::new();
    let (mut secs, mut range, mut end) = (None, None, 0);
    for line in playlist.lines().map(str::trim) {
        if let Some(rest) = line.strip_prefix("#EXTINF:") {
            // The first length before an address is the segment's.
            if secs.is_none() {
                secs = Some(length(rest)?);
            }
        } else if let Some(rest) = line.strip_prefix("#EXT-X-BYTERANGE:") {
            range = Some(byte_range(rest, end)?);
        } else if line.is_empty() || line.starts_with('#') {
            continue;
        } else if let Some(secs) = secs.take() {
            let range = range.take();
            end = range.map_or(end, |r| r.start + r.len);
            let url = base.join(line).ok()?.to_string();
            listed.push(Segment { secs, url, range });
        }
    }
    (secs.is_none() && !listed.is_empty()).then_some(listed)
}

/// A segment's length from its `#EXTINF`'s `rest`: seconds, finite and
/// not below zero.
fn length(rest: &str) -> Option<f64> {
    let secs: f64 = rest.split(',').next()?.trim().parse().ok()?;
    (secs.is_finite() && secs >= 0.0).then_some(secs)
}

/// A segment's range from its `#EXT-X-BYTERANGE`'s `rest`, `len[@start]`,
/// beginning at `end` when it gives no offset. `None` for one that is no
/// number or runs past the last byte an offset can name.
fn byte_range(rest: &str, end: u64) -> Option<ByteRange> {
    let (len, start) = match rest.trim().split_once('@') {
        Some((len, start)) => (len, start.parse().ok()?),
        None => (rest.trim(), end),
    };
    let range = ByteRange {
        start,
        len: len.parse().ok()?,
    };
    range.start.checked_add(range.len).map(|_| range)
}

/// Whether `a` and `b` are cut alike: as many segments, each as long
/// as the other's at its place.
#[must_use]
pub fn same_layout(a: &[Segment], b: &[Segment]) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b)
            .all(|(x, y)| x.secs.to_bits() == y.secs.to_bits())
}

/// The index of the segment of `segments` playing `num`/`den` of the
/// way through the whole. `None` for no segments, a `den` of zero, or
/// a fraction past the whole.
#[must_use]
pub fn at_fraction(segments: &[Segment], num: u32, den: u32) -> Option<usize> {
    if segments.is_empty() || den == 0 || num > den {
        return None;
    }
    let total: f64 = segments.iter().map(|s| s.secs).sum();
    let moment = total * f64::from(num) / f64::from(den);
    let mut start = 0.0;
    for (i, segment) in segments.iter().enumerate() {
        if moment < start + segment.secs {
            return Some(i);
        }
        start += segment.secs;
    }
    Some(segments.len() - 1)
}

#[cfg(test)]
#[path = "hls_layout_test.rs"]
mod tests;

#[cfg(test)]
#[path = "hls_layout_prop_test.rs"]
mod prop_tests;
