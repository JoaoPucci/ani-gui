//! One page of a batched lookup: its parser, which refuses a page that
//! leaves out what the batch asked for, and reads each node with the
//! kind's own node reader. Split from `anilist_batch.rs` so each file
//! stays inside the CRAP gate's per-file bar.

use serde::Deserialize;

use super::{Keyed, Kind, Space};
use crate::error::{AniError, Result};
use crate::meta::anilist_pages::Page;

/// The page a batch request of kind `K` came back as: cut, or whole
/// with each node's listing, read with the kind's node reader, by the
/// key it was asked by. A key several nodes give is answered with the
/// kind's answer for their listings ([`Kind::merged`]), and handed to
/// its show's single lookup where the kind gives none.
///
/// # Errors
/// [`AniError::ParseFailed`] when the body is not a `Page` holding
/// `pageInfo.hasNextPage` and `media`, or a node is not an object or
/// leaves out a field the batch asked for. A node whose key is null
/// names no show and is left out; one whose listing cannot be read is
/// handed to its show's single lookup.
pub(crate) fn parse_page_for<K: Kind>(body: &[u8], space: Space) -> Result<Page<Keyed<K::Out>>> {
    parse_page_merging(body, space, K::FIELDS, K::read, K::merged)
}

/// A page read with `fields` and `read`, every key several nodes give
/// handed to its show's single lookup. Tests only: the batch reads its
/// pages with [`parse_page_for`].
///
/// # Errors
/// As [`parse_page_for`].
#[cfg(test)]
pub(crate) fn parse_page<T>(
    body: &[u8],
    space: Space,
    fields: &[&str],
    read: fn(serde_json::Value) -> Option<T>,
) -> Result<Page<Keyed<T>>> {
    parse_page_merging(body, space, fields, read, |_| None)
}

/// A page read with `fields` and `read`, a key several nodes give
/// answered with `merged`'s answer for their listings, in page order,
/// where it gives one.
fn parse_page_merging<T>(
    body: &[u8],
    space: Space,
    fields: &[&str],
    read: fn(serde_json::Value) -> Option<T>,
    merged: fn(Vec<T>) -> Option<T>,
) -> Result<Page<Keyed<T>>> {
    #[derive(Deserialize)]
    struct Wrap {
        data: Data,
    }
    #[derive(Deserialize)]
    struct Data {
        #[serde(rename = "Page")]
        page: PageShape,
    }
    #[derive(Deserialize)]
    struct PageShape {
        #[serde(rename = "pageInfo")]
        info: Info,
        media: Vec<serde_json::Value>,
    }
    #[derive(Deserialize)]
    struct Info {
        #[serde(rename = "hasNextPage")]
        has_next: bool,
    }
    let parsed: Wrap = serde_json::from_slice(body).map_err(|e| failed(&e.to_string()))?;
    let page = parsed.data.page;
    if page.info.has_next {
        return Ok(Page::Cut);
    }
    let key_name = match space {
        Space::Mal => "idMal",
        Space::AniList => "id",
    };
    let mut media = Vec::with_capacity(page.media.len());
    let mut unreadable = Vec::new();
    for node in page.media {
        match node_of(node, key_name, fields, read)? {
            Node::Read(key, listing) => media.push((key, listing)),
            Node::Unreadable(key) => unreadable.push(key),
            Node::Nameless => {}
        }
    }
    let (mut once, mut several) = by_key(media, merged);
    for key in unreadable {
        once.remove(&key);
        if !several.contains(&key) {
            several.push(key);
        }
    }
    Ok(Page::Whole((once, several)))
}

/// What one node of a page reads as.
/// Each key's listing, and the keys several nodes give and `merged`
/// gives no answer for, in the order the page first gave them.
fn by_key<T>(
    media: Vec<(u32, T)>,
    merged: fn(Vec<T>) -> Option<T>,
) -> (std::collections::HashMap<u32, T>, Vec<u32>) {
    let mut order = Vec::new();
    let mut grouped: std::collections::HashMap<u32, Vec<T>> = std::collections::HashMap::new();
    for (key, node) in media {
        grouped
            .entry(key)
            .or_insert_with(|| {
                order.push(key);
                Vec::new()
            })
            .push(node);
    }
    let mut once = std::collections::HashMap::new();
    let mut several = Vec::new();
    for key in order {
        let Some(mut nodes) = grouped.remove(&key) else {
            continue;
        };
        let answer = if nodes.len() == 1 {
            nodes.pop()
        } else {
            merged(nodes)
        };
        match answer {
            Some(answer) => {
                once.insert(key, answer);
            }
            None => several.push(key),
        }
    }
    (once, several)
}

enum Node<T> {
    Read(u32, T),
    /// A node naming its show whose listing cannot be read: the show
    /// goes to its single lookup, which reads that failure for it alone
    /// rather than failing every show on the page.
    Unreadable(u32),
    /// A node whose key is null names no show.
    Nameless,
}

/// One node's key and listing.
fn node_of<T>(
    node: serde_json::Value,
    key_name: &str,
    fields: &[&str],
    read: fn(serde_json::Value) -> Option<T>,
) -> Result<Node<T>> {
    if !node.is_object() {
        return Err(failed("a node that is not an object"));
    }
    let asked = std::iter::once(&key_name).chain(fields);
    if let Some(missing) = asked.into_iter().find(|f| node.get(**f).is_none()) {
        return Err(failed(&format!("a node without {missing}")));
    }
    let key = match &node[key_name] {
        serde_json::Value::Null => return Ok(Node::Nameless),
        v => v
            .as_u64()
            .and_then(|k| u32::try_from(k).ok())
            .ok_or_else(|| failed(&format!("a node whose {key_name} is not an id")))?,
    };
    Ok(match read(node) {
        Some(read) => Node::Read(key, read),
        None => Node::Unreadable(key),
    })
}

fn failed(detail: &str) -> AniError {
    AniError::ParseFailed {
        detail: format!("anilist batch response: {detail}"),
    }
}
