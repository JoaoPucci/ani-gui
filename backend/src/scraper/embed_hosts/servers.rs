//! Which of an episode's servers the walk tries, in what order, and
//! how long each may take: the embed hosts the client reads and the
//! windows a walk carves for them. Shared by every client whose
//! episodes stream from these hosts; hianime's listing reader names
//! the servers its site lists with [`ServerEmbed`].

/// One playable server for an episode, as whoever listed it names
/// it: its audio mode, its name, and the URL of its player page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerEmbed {
    /// `sub` or `dub`, as the listing types the server.
    pub mode: String,
    /// The listing's name for the server (`HD-1`, `HD-2` in
    /// hianime's).
    pub name: String,
    /// The player page, on the embed host.
    pub embed_url: String,
}

/// The embed hosts whose pages the client reads — zokoanime's carry
/// the `window.__P` blob, megaplay's the media id its own sources
/// endpoint is keyed on. hianime's listing names its servers by slot
/// and moves the slots between hosts; a name is not a shape, and the
/// page is read by its shape whatever the host — this list only
/// orders the servers the client expects to read ahead of the rest.
/// Megaplay's numbered mirrors are read too ([`readable_host`]).
const READABLE_HOSTS: &[&str] = &["zokoanime.video", "megaplay.buzz"];

/// Whether `host` is one whose page the client reads: a host in
/// [`READABLE_HOSTS`], or one of megaplay's numbered mirrors
/// ([`megaplay_host`]).
#[must_use]
pub fn readable_host(host: &str) -> bool {
    READABLE_HOSTS.contains(&host) || megaplay_host(host)
}

/// Whether `host` serves megaplay's player: its own host, or one of
/// the numbered mirrors — `megaplay-` then digits then `.buzz`,
/// nothing more on either side — whose pages the client reads by the
/// same shape and whose sources endpoint sits on the mirror's own
/// origin.
#[must_use]
pub fn megaplay_host(host: &str) -> bool {
    host == "megaplay.buzz"
        || host
            .strip_prefix("megaplay-")
            .and_then(|rest| rest.strip_suffix(".buzz"))
            .is_some_and(|number| !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()))
}

/// Whether `embed_url` is on a host that serves megaplay's player
/// ([`megaplay_host`]) — the servers the walk tries first.
#[must_use]
pub fn megaplay_embed(embed_url: &str) -> bool {
    url::Url::parse(embed_url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .is_some_and(|h| megaplay_host(&h))
}

/// Whether `embed_url` is on a host whose page the client can read.
/// The rest of the URL says nothing about that: megaplay's names the
/// content delivery network megaplay's own player would ask for, and
/// the client asks for the one it plays whatever the listing named
/// ([`super::megaplay::sources_url`]).
#[must_use]
pub fn readable(embed_url: &str) -> bool {
    url::Url::parse(embed_url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .is_some_and(|h| readable_host(&h))
}

/// The servers to try for `mode`, in order: that mode's servers, one
/// attempt per request, the ones on a host the client can read
/// first — megaplay's ahead of zokoanime's, since megaplay's
/// delivery network has carried the top rendition at real time where
/// zokoanime's has crawled or been down — the listing's own order
/// kept within each group, then the rest in the listing's order.
/// Empty when the mode has none.
///
/// One attempt per request: a listing can carry a megaplay row per
/// delivery network, the rows differing only in their query, and the
/// client asks every megaplay page for the one network it plays
/// ([`super::megaplay::sources_url`]), so a later megaplay row naming
/// the page an earlier row named is the same request twice — and,
/// tried twice ahead of the remainder's server, it would split the
/// window between two attempts that can only give one answer. On
/// every other host the embed request carries the query as listed
/// and a query can name a different server, so there only a row
/// with the whole URL of an earlier one is the same request. The
/// first row in the listing's order is kept ([`request_of`]).
#[must_use]
pub fn servers_for<'a>(servers: &'a [ServerEmbed], mode: &str) -> Vec<&'a ServerEmbed> {
    let mut asked: Vec<&str> = Vec::new();
    let of_mode = servers.iter().filter(|s| s.mode == mode).filter(|s| {
        let request = request_of(&s.embed_url);
        if asked.contains(&request) {
            false
        } else {
            asked.push(request);
            true
        }
    });
    let (mut readable_hosts, rest): (Vec<_>, Vec<_>) =
        of_mode.partition(|s| readable(&s.embed_url));
    // Stable, so the listing's order stands within each group.
    readable_hosts.sort_by_key(|s| !megaplay_embed(&s.embed_url));
    readable_hosts.into_iter().chain(rest).collect()
}

/// What a listed row asks for, as far as two rows can ask the same,
/// and the URL the client fetches for it: on megaplay's hosts the
/// page alone — origin and path — since the query names a network
/// the client does not ask for, and the page is fetched without it
/// so that the row kept for a page is asked at the same URL whichever
/// listed row it was; on any other host the whole URL, query
/// included, since it is sent as listed.
#[must_use]
pub fn request_of(embed_url: &str) -> &str {
    if megaplay_embed(embed_url) {
        embed_url.split(['?', '#']).next().unwrap_or(embed_url)
    } else {
        embed_url
    }
}

/// The position of the server that runs on the walk's remaining
/// budget: the last on a host the client names as one it reads, when
/// the listing has one — the hosts trailing it are stepped over
/// unread, so nothing after it needs time held back — and otherwise
/// the listing's last server, since a page is read by its shape from
/// any host and which one reads cannot be known before the fetch.
/// None only for an empty listing. A server on an unnamed host ahead
/// of that position keeps the per-server window even when its page
/// would read: the accepted limit, so that a trailing host the
/// client never read takes no time from a named one.
#[must_use]
pub fn remainder_index(ordered: &[&ServerEmbed]) -> Option<usize> {
    ordered
        .iter()
        .rposition(|s| readable(&s.embed_url))
        .or_else(|| ordered.len().checked_sub(1))
}

pub use super::windows::{chain_reserve, chain_worth, ServerCaps, CHAIN_REQUESTS};

#[cfg(test)]
#[path = "servers_test.rs"]
mod tests;

#[cfg(test)]
#[path = "servers_prop_test.rs"]
mod prop_tests;
