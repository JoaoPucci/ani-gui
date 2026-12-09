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
/// renditions — the lowest in resolution, the smallest to fetch, since
/// every rendition of a master plays the same length. A master whose
/// rows name no resolution names no rendition to read. One request for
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
    let (body, served_from) = playlists.fetch_playlist_at(url, referer).await?;
    if let Some(length) = media_duration(&body) {
        return Ok(Some(length));
    }
    if !super::is_hls_playlist(&body) {
        return Ok(None);
    }
    // Highest resolution first: the last is the smallest.
    let Some(smallest) = super::parse_master_variants(&body).into_iter().last() else {
        return Ok(None);
    };
    let Ok(rendition) = url::Url::parse(&served_from).and_then(|base| base.join(&smallest.url))
    else {
        return Ok(None);
    };
    let body = playlists
        .fetch_playlist(rendition.as_str(), referer)
        .await?;
    Ok(media_duration(&body))
}

#[cfg(test)]
#[path = "hls_duration_test.rs"]
mod tests;

#[cfg(test)]
#[path = "hls_duration_prop_test.rs"]
mod prop_tests;
