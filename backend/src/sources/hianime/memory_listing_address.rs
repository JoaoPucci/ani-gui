//! The numbered address a remembered row names, and the same address
//! moved to another row. Pure.

/// The MyAnimeList entry and episode a numbered address names: a page
/// at `/stream/mal/<entry>/<episode>/<mode>` on any host.
#[must_use]
pub fn numbered(url: &str) -> Option<(u32, u32)> {
    let parsed = url::Url::parse(url).ok()?;
    let segments: Vec<&str> = parsed.path_segments()?.collect();
    match segments.as_slice() {
        ["stream", "mal", entry, episode, _mode] => {
            Some((entry.parse().ok()?, episode.parse().ok()?))
        }
        _ => None,
    }
}

/// The host `url` is on, as it names it.
#[must_use]
pub fn host_of(url: &str) -> Option<String> {
    url::Url::parse(url).ok()?.host_str().map(str::to_string)
}

/// `url`, a numbered address naming episode `from`, naming episode
/// `to` instead; `None` for any other address.
#[must_use]
pub fn renumbered(url: &str, from: u32, to: u32) -> Option<String> {
    let (_, episode) = numbered(url).filter(|(_, episode)| *episode == from)?;
    let mut parsed = url::Url::parse(url).ok()?;
    let segments: Vec<String> = parsed
        .path_segments()?
        .enumerate()
        .map(|(i, segment)| {
            if i == 3 && segment == episode.to_string() {
                to.to_string()
            } else {
                segment.to_string()
            }
        })
        .collect();
    parsed.set_path(&segments.join("/"));
    Some(parsed.to_string())
}
