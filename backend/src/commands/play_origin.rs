//! Where a play's stream came from, as the player of a debug build
//! names it: the site that served the play, the server its listing
//! named the stream under, and the host of the player page when that
//! page is another site's (a hianime row whose page is on
//! zokoanime.video). The session keeps it beside the stream, and a
//! resolution-cache row keeps it for the replay; only a build with the
//! `flag-overrides` feature has the route that tells it
//! (`api/play_source.rs`). Nothing a play decides by.

use serde::{Deserialize, Serialize};

use crate::scraper::direct::DirectSite;
use crate::scraper::provider::ReadFrom;

/// Where a play's stream came from. See the module docs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayOrigin {
    /// The site that served the play: the video source, or with the
    /// sources switched off the provider, by its label.
    pub site: String,
    /// The listing's name for the server (`HD-1`), when it named one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
    /// The host of the player page, when it is not the site's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
}

impl PlayOrigin {
    /// The origin of a stream `site` served, read from the page
    /// `read_from` names.
    #[must_use]
    pub fn of(site: &str, read_from: &ReadFrom) -> Self {
        Self {
            site: site.to_string(),
            server: read_from.server.clone(),
            host: read_from.host.clone().filter(|host| !own_host(site, host)),
        }
    }
}

/// Whether `host` is `site`'s own: a site read by number serves its
/// pages from its own host, megaplay from its numbered mirrors too
/// ([`DirectSite::of_page`]). A site with a list of its own (hianime)
/// serves none of its streams' pages.
fn own_host(site: &str, host: &str) -> bool {
    DirectSite::of_page(&format!("https://{host}/")).is_some_and(|own| own.name() == site)
}

#[cfg(test)]
#[path = "play_origin_test.rs"]
mod tests;
