//! Where a segment's transport stream begins, past whatever a host put
//! in front of it, so two files' segments are compared by their
//! streams. Nothing here fetches.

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
    stream_start(segment).map_or(segment, |at| &segment[at..])
}

/// Where `segment`'s transport stream begins, as [`from_sync`] finds
/// it: `None` for a segment that holds none there.
#[must_use]
pub fn stream_start(segment: &[u8]) -> Option<usize> {
    const PACKET: usize = 188;
    let begins = |at: usize| {
        let whole = (segment.len() - at) / PACKET;
        // A shorter run starts a stream only at the first byte.
        let run = if at == 0 { whole.min(RUN) } else { RUN };
        whole >= run.max(1) && (0..run).all(|k| segment[at + k * PACKET] == SYNC)
    };
    (0..segment.len().min(FRONT)).find(|&at| begins(at))
}

/// How far into a segment its stream's start is looked for.
pub const FRONT: usize = 64 * 1024;

/// How many packets in a row make a stream's start.
pub const RUN: usize = 5;

/// The byte every transport-stream packet begins with.
const SYNC: u8 = 0x47;

#[cfg(test)]
#[path = "hls_ts_start_test.rs"]
mod tests;

#[cfg(test)]
#[path = "hls_ts_start_prop_test.rs"]
mod prop_tests;
