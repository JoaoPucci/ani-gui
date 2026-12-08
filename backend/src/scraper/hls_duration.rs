//! How long a media playlist plays: the sum of its segments' lengths.

/// How long the media playlist `playlist` plays, in seconds: the sum
/// of its `#EXTINF` durations. `None` for anything that is not a media
/// playlist with at least one segment of a readable length: a page, a
/// master (whose rows are renditions, not segments), or a playlist a
/// segment of which names a length that is not a number.
#[must_use]
pub fn media_duration(playlist: &str) -> Option<f64> {
    let _ = playlist;
    None
}

#[cfg(test)]
#[path = "hls_duration_test.rs"]
mod tests;

#[cfg(test)]
#[path = "hls_duration_prop_test.rs"]
mod prop_tests;
