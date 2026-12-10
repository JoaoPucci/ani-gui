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
    /// The count past which the copy's rows were left as they came,
    /// with nothing read to tell an extra there from an episode
    /// ([`unread_past`]); `None` when nothing past a count was left
    /// unread.
    pub unread_past: Option<u32>,
}

/// What one walk's pick read of a show.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picked<'a> {
    /// The provider read.
    pub provider: ProviderId,
    /// Every copy's listing, in the provider's order.
    pub copies: Vec<CopyRead<'a>>,
    /// The pick's [`PickedShow::unread_past`]: Kitsu's count, when the
    /// rows past it in the listing that plays were left as they came.
    pub unread_past: Option<u32>,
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
                unread_past: picked.unread_past,
            }]
        } else {
            picked
                .versions
                .iter()
                .map(|version| {
                    // The copy that plays carries the listing the pick
                    // fitted; the others carry their own, fitted alike
                    // where they list the same rows by position.
                    let plays = version.hit.slug == picked.hit.slug;
                    let episodes = if plays {
                        &picked.episodes
                    } else {
                        &version.episodes
                    };
                    CopyRead {
                        kind: Some(version.kind),
                        key: key(&version.hit.slug),
                        title: &version.hit.title,
                        episodes,
                        unread_past: if plays {
                            picked.unread_past
                        } else {
                            unread_past(picked, episodes)
                        },
                    }
                })
                .collect()
        };
        Self {
            provider,
            copies,
            unread_past: picked.unread_past,
            rows,
        }
    }
}

/// The count past which a copy of `picked` other than the one it
/// plays, listing `episodes`, has rows left as they came: Kitsu's
/// count, or, when the copy that plays was read past it or never ran
/// past it, the length of that copy's listing, as far as the pick read.
/// `None` when the copy has no such rows. The pick
/// reads the rows past the count for the copy it plays, and takes that
/// reading to another copy only where it lists the same rows by
/// position ([`crate::commands::play_native_versions::fitted_versions`]):
/// such a copy is read as the one that plays is. A copy listed by
/// position otherwise was not read with it, and nothing says what its
/// rows past the count are. A copy not listed by position (its rows
/// tagged, or numbered on from an earlier entry) is never read past a
/// count: the pick reads only a listing numbered by position, and
/// takes every other as it is.
fn unread_past(picked: &PickedShow, episodes: &[EpisodeRef]) -> Option<u32> {
    let positional = episodes
        .iter()
        .zip(1u32..)
        .all(|(row, slot)| row.number == slot && row.number2.is_none());
    let read_to = u32::try_from(picked.episodes.len()).unwrap_or(u32::MAX);
    let unread = picked.unread_past.is_some() || episodes.len() != picked.episodes.len();
    (positional && unread).then(|| picked.unread_past.unwrap_or(read_to))
}

#[cfg(test)]
#[path = "listing_picked_test.rs"]
mod tests;
