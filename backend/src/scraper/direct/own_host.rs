//! Whose host an answer came from: a "no" counts as the site's only
//! when the site's own host served it.

use super::{DirectClient, DirectSite};
use crate::error::AniError;
use crate::scraper::embed_hosts::servers::megaplay_host;
use crate::scraper::fetch::Fetch;

impl<F: Fetch> DirectClient<F> {
    /// Whether `served`, the address an answer came from, is on this
    /// site's own host: the host of the origin the client is built at,
    /// or for megaplay one of its numbered mirrors, which serve its
    /// pages ([`megaplay_host`]). Only there is a "no" the site's.
    pub(super) fn own(&self, served: &str) -> bool {
        let host = |url: &str| {
            url::Url::parse(url)
                .ok()
                .and_then(|u| u.host_str().map(str::to_ascii_lowercase))
        };
        let Some(served) = host(served) else {
            return false;
        };
        host(&self.base).is_some_and(|own| own == served)
            || (self.site == DirectSite::Megaplay && megaplay_host(&served))
    }

    /// The failure for a "no" answered from `served`, a host other
    /// than the site's own.
    pub(super) fn foreign(&self, served: &str) -> AniError {
        AniError::ParseFailed {
            detail: format!(
                "{}: an absence answered from {served}, which is not the site's own host",
                self.site.name()
            ),
        }
    }
}
