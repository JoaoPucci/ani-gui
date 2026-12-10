//! What a media playlist's tags say of the segment they precede: its
//! length (`#EXTINF`) and its range of what its address serves
//! (`#EXT-X-BYTERANGE`). Read by `hls_layout.rs`, split from it for
//! the per-file complexity bar.

use super::ByteRange;

/// A segment's length from its `#EXTINF`'s `rest`: seconds, finite and
/// not below zero.
pub(super) fn length(rest: &str) -> Option<f64> {
    let secs: f64 = rest.split(',').next()?.trim().parse().ok()?;
    (secs.is_finite() && secs >= 0.0).then_some(secs)
}

/// A segment's range from its `#EXT-X-BYTERANGE`'s `rest`, `len[@start]`,
/// beginning at `end` when it gives no offset. `None` for one that is no
/// number, runs past the last byte an offset can name, or names no
/// bytes: no segment to compare.
pub(super) fn byte_range(rest: &str, end: u64) -> Option<ByteRange> {
    let (len, start) = match rest.trim().split_once('@') {
        Some((len, start)) => (len, start.parse().ok()?),
        None => (rest.trim(), end),
    };
    let range = ByteRange {
        start,
        len: len.parse().ok()?,
    };
    range
        .start
        .checked_add(range.len)
        .filter(|_| range.len > 0)
        .map(|_| range)
}
