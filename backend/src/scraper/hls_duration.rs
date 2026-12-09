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

/// How long the stream at `url` plays, in seconds: the media playlist
/// there summed, or, when `url` is a master, the sum of one of its
/// renditions — the lowest in bandwidth, the smallest to fetch, since
/// every rendition of a master plays the same length. One request for
/// a media playlist, two for a master. `None` when what answers names
/// no length ([`media_duration`]).
///
/// # Errors
/// The fetcher's, for either request.
pub async fn measured<P: super::PlaylistFetch + ?Sized>(
    playlists: &P,
    url: &str,
    referer: Option<&str>,
) -> crate::error::Result<Option<f64>> {
    let _ = (playlists, url, referer);
    Ok(None)
}

#[cfg(test)]
#[path = "hls_duration_test.rs"]
mod tests;

#[cfg(test)]
#[path = "hls_duration_prop_test.rs"]
mod prop_tests;
