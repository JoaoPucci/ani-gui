//! hianime's pick checked by the MyAnimeList id its own server list
//! names.
//!
//! hianime's zokoanime servers point at zokoanime's direct address,
//! `/stream/mal/<MAL id>/<episode>/<mode>`, so one episode's server
//! listing says which MyAnimeList entry the site files the pick under.
//! When the show asked for has a MyAnimeList id, a pick the site files
//! under another — or under none it names — is not the show, however
//! its title read: a title pick can be a sibling, a recap, or an adult
//! listing that shares a name, and the id is what tells them apart. One
//! request, the first time per pick; the number read is kept with the
//! pick's slug.

use crate::cache::{meta_cache_get, meta_cache_put, SqlitePool};

use super::ServerEmbed;

/// zokoanime's host, whose addresses carry the MyAnimeList id.
const ZOKOANIME: &str = "zokoanime.video";

/// The MyAnimeList entry the first of `servers` on zokoanime's direct
/// address names: `https://zokoanime.video/stream/mal/<n>/...`. `None`
/// when no zokoanime server is listed, or none on that address — a
/// zokoanime server keyed some other way (`/stream/anime/<id>`) names
/// no MyAnimeList entry.
#[must_use]
pub fn listed_mal(servers: &[ServerEmbed]) -> Option<u32> {
    servers.iter().find_map(|s| {
        let url = url::Url::parse(&s.embed_url).ok()?;
        if url.host_str() != Some(ZOKOANIME) {
            return None;
        }
        let mut path = url.path_segments()?;
        match (path.next(), path.next(), path.next()) {
            (Some("stream"), Some("mal"), Some(id)) => id.parse().ok(),
            _ => None,
        }
    })
}

/// What the check asks of a pick: the show's MyAnimeList id, and where
/// the number each pick's listing names is kept.
#[derive(Clone)]
pub struct MalCheck {
    /// The MyAnimeList id the show's Kitsu entry gives.
    pub mal: u32,
    /// The metadata cache the read numbers are kept in.
    pub pool: SqlitePool,
}

/// How long a pick's number is kept: what a listing names moves only
/// when the site refiles the show.
const KEPT_FOR: std::time::Duration = crate::cache::ttl::TITLE_MATCH_TTL;

fn key(slug: &str) -> String {
    format!("{}{slug}", crate::cache::families::HIANIME_MAL)
}

impl MalCheck {
    /// The number kept for `slug`: `Some(Some(n))`, `Some(None)` for a
    /// listing that named none, `None` when nothing is kept.
    pub(super) fn kept(&self, slug: &str) -> Option<Option<u32>> {
        let body = meta_cache_get(&self.pool, &key(slug)).ok()??;
        if body.is_empty() {
            return Some(None);
        }
        body.parse().ok().map(Some)
    }

    /// Keep `listed` as what `slug`'s listing names.
    pub(super) fn keep(&self, slug: &str, listed: Option<u32>) {
        let body = listed.map(|n| n.to_string()).unwrap_or_default();
        let _ = meta_cache_put(&self.pool, &key(slug), &body, KEPT_FOR.as_secs());
    }
}

#[cfg(test)]
#[path = "mal_check_test.rs"]
mod tests;
