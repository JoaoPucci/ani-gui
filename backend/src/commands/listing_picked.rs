//! What one walk's pick read of a show on a provider with a list of
//! its own, handed to a sink whole ([`super::listing_tags::ListingSink::picked`]):
//! every copy's listing, and the server rows the provider's client
//! read for its episodes on the way.
//!
//! Nothing is fetched to make it. The listings are the ones the pick
//! read, and the rows are the ones the walk's own requests read (a
//! play's episode, the episodes the check samples for an audio), which
//! the client hands over once ([`crate::scraper::provider::Provider::take_heard_servers`]).

use crate::commands::play_native::PickedShow;
use crate::commands::play_native_versions::VersionKind;
use crate::scraper::embed_hosts::servers::ServerEmbed;
use crate::scraper::provider::{EpisodeRef, ProviderId, ShowKey};

/// One copy of the show as the pick read it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopyRead<'a> {
    /// Which copy it is, for a show listed in several. `None` for a
    /// show listed once.
    pub kind: Option<VersionKind>,
    /// The copy's show key on the provider.
    pub key: String,
    /// The copy's title on the provider: the name the released play
    /// files the copy's episodes under.
    pub title: &'a str,
    /// The copy's listing, as the pick fitted it.
    pub episodes: &'a [EpisodeRef],
}

/// What one walk's pick read of a show.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picked<'a> {
    /// The provider read.
    pub provider: ProviderId,
    /// Every copy's listing, in the provider's order.
    pub copies: Vec<CopyRead<'a>>,
    /// Whether rows past Kitsu's count were left as they came, with
    /// nothing read to tell an extra from an episode: such a listing
    /// names no extra.
    pub unread_past: bool,
    /// The server rows the walk's client read, each under the
    /// provider's id of the episode it read them for.
    pub rows: Vec<(u64, Vec<ServerEmbed>)>,
}

impl<'a> Picked<'a> {
    /// `picked`, a pick of `provider`'s, with the rows its client read.
    #[must_use]
    pub fn of(
        provider: ProviderId,
        picked: &'a PickedShow,
        rows: Vec<(u64, Vec<ServerEmbed>)>,
    ) -> Self {
        let key = |slug: &str| ShowKey::new(provider, slug.to_string()).to_string();
        let copies = if picked.versions.is_empty() {
            vec![CopyRead {
                kind: None,
                key: key(&picked.hit.slug),
                title: &picked.hit.title,
                episodes: &picked.episodes,
            }]
        } else {
            picked
                .versions
                .iter()
                .map(|version| CopyRead {
                    kind: Some(version.kind),
                    key: key(&version.hit.slug),
                    title: &version.hit.title,
                    // The copy that plays carries the listing the pick
                    // fitted; the others carry their own, fitted alike.
                    episodes: if version.hit.slug == picked.hit.slug {
                        &picked.episodes
                    } else {
                        &version.episodes
                    },
                })
                .collect()
        };
        Self {
            provider,
            copies,
            unread_past: picked.unread_past.is_some(),
            rows,
        }
    }
}

#[cfg(test)]
#[path = "listing_picked_test.rs"]
mod tests;
