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
    if !super::is_hls_playlist(playlist) {
        return None;
    }
    let base = url::Url::parse(served_from).ok()?;
    let mut listed = Vec::new();
    let mut lines = playlist.lines().map(str::trim);
    while let Some(line) = lines.next() {
        let Some(rest) = line.strip_prefix("#EXTINF:") else {
            continue;
        };
        let secs: f64 = rest.split(',').next()?.trim().parse().ok()?;
        if !secs.is_finite() || secs < 0.0 {
            return None;
        }
        let uri = lines
            .by_ref()
            .find(|l| !l.is_empty() && !l.starts_with('#'))?;
        let url = base.join(uri).ok()?.to_string();
        listed.push(Segment { secs, url });
    }
    (!listed.is_empty()).then_some(listed)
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

/// The renditions of masters `a`, served from `a_from`, and `b`,
/// served from `b_from`, at the lowest height both offer, each joined
/// to where its master was served from. `None` when they share no
/// height, or a rendition's address does not join.
#[must_use]
pub fn lowest_common(a: &str, a_from: &str, b: &str, b_from: &str) -> Option<(String, String)> {
    let theirs = super::parse_master_variants(b);
    // Highest first: the last height `a` shares with `b` is the lowest.
    let (mine, other) = super::parse_master_variants(a)
        .into_iter()
        .rev()
        .find_map(|v| {
            let other = theirs.iter().rev().find(|w| w.height == v.height)?;
            Some((v.url, other.url.clone()))
        })?;
    let joined = |from: &str, uri: &str| {
        url::Url::parse(from)
            .and_then(|base| base.join(uri))
            .ok()
            .map(|u| u.to_string())
    };
    Some((joined(a_from, &mine)?, joined(b_from, &other)?))
}

/// `segment` from where its transport stream begins: the first place,
/// within its first `FRONT` bytes, where a run of packets starts, each
/// with its sync byte `0x47` 188 bytes after the last. The run is
/// `RUN` packets, or, at the segment's first byte, every whole packet
/// when there are fewer, and at least one. A host may put something
/// else in front of the stream, such as an image header. A segment
/// where no run starts there, an fMP4 or encrypted one, is itself,
/// whatever bytes it holds.
#[must_use]
pub fn from_sync(segment: &[u8]) -> &[u8] {
    const PACKET: usize = 188;
    let begins = |at: usize| {
        let whole = (segment.len() - at) / PACKET;
        // A shorter run starts a stream only at the first byte.
        let run = if at == 0 { whole.min(RUN) } else { RUN };
        whole >= run.max(1) && (0..run).all(|k| segment[at + k * PACKET] == SYNC)
    };
    (0..segment.len().min(FRONT))
        .find(|&at| begins(at))
        .map_or(segment, |at| &segment[at..])
}

/// How far into a segment its stream's start is looked for.
pub const FRONT: usize = 64 * 1024;

/// How many packets in a row make a stream's start.
pub const RUN: usize = 5;

/// The byte every transport-stream packet begins with.
const SYNC: u8 = 0x47;

#[cfg(test)]
#[path = "hls_layout_test.rs"]
mod tests;

#[cfg(test)]
#[path = "hls_layout_prop_test.rs"]
mod prop_tests;
