//! The rendition two masters both offer at their lowest height, where
//! the dub check compares a file with its source's sub. Nothing here
//! fetches.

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

#[cfg(test)]
#[path = "hls_lowest_common_test.rs"]
mod tests;

#[cfg(test)]
#[path = "hls_lowest_common_prop_test.rs"]
mod prop_tests;
