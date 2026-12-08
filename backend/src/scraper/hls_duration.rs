//! How long a media playlist plays: the sum of its segments' lengths.

/// How long the media playlist `playlist` plays, in seconds: the sum
/// of its `#EXTINF` durations. `None` for anything that is not a media
/// playlist with at least one segment of a readable length: a page, a
/// master (whose rows are renditions, not segments), or a playlist a
/// segment of which names a length that is not a number.
#[must_use]
pub fn media_duration(playlist: &str) -> Option<f64> {
    if !super::is_hls_playlist(playlist) {
        return None;
    }
    let mut total = 0.0;
    let mut segments = 0usize;
    for line in playlist.lines() {
        let Some(rest) = line.trim().strip_prefix("#EXTINF:") else {
            continue;
        };
        let length: f64 = rest.split(',').next()?.trim().parse().ok()?;
        if !length.is_finite() || length < 0.0 {
            return None;
        }
        total += length;
        segments += 1;
    }
    (segments > 0).then_some(total)
}

#[cfg(test)]
#[path = "hls_duration_test.rs"]
mod tests;

#[cfg(test)]
#[path = "hls_duration_prop_test.rs"]
mod prop_tests;
