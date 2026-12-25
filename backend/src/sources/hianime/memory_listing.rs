//! What hianime's memory makes of what it reads, before anything is
//! kept: a listing's copies and extras, the rows read for an episode,
//! and the numbered address those rows name. Pure: it reads no clock
//! and asks nothing. [`super::memory`] keeps what this derives.

use serde::{Deserialize, Serialize};

use crate::scraper::embed_hosts::servers::ServerEmbed;

#[path = "memory_listing_read.rs"]
mod read;
pub use label::label_of;
pub use read::episodes_read;
#[cfg(test)]
use read::{extras_of, formers_of};

#[path = "memory_listing_label.rs"]
mod label;

#[path = "memory_listing_answer.rs"]
mod answer;

#[path = "memory_listing_settle.rs"]
mod settle;

#[path = "memory_listing_heard.rs"]
mod heard;
#[cfg(test)]
use settle::settle;

#[path = "memory_listing_address.rs"]
mod address;
pub use address::{host_of, numbered, renumbered};

#[cfg(test)]
use crate::commands::listing_picked::Picked;
#[cfg(test)]
use crate::scraper::provider::EpisodeRef;

/// What hianime's listing of a show said, read whole on each listing
/// read, with what its rows have taught since.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Listing {
    /// The copies of the show, in hianime's order. One for a show
    /// listed once.
    pub copies: Vec<Copy>,
    /// Whether the numbered copy's numbered address counts the show's
    /// episodes as Kitsu does past an extra listed mid-season: learned
    /// from that copy's rows alone ([`Listing::taught`]), and read for
    /// that copy alone ([`Listing::guessed_by_its_row`]).
    #[serde(default)]
    pub alignment: Alignment,
    /// The number an earlier version gave an extra, where it differs
    /// and no row carries it now: (copy key, the app's label, that
    /// number), in the entry's numbering.
    #[serde(default)]
    pub formers: Vec<(String, String, String)>,
    /// The extras whose every guessed address answered gone in an
    /// audio: (copy key, the app's label, audio mode). Cleared by the
    /// next read of the listing that is kept ([`Listing::over`]).
    #[serde(default)]
    pub gone: Vec<(String, String, String)>,
    /// When the listing was heard ([`crate::commands::listing_tags::Hearing`]):
    /// a read heard wholly before it is older, and does not replace it
    /// ([`Listing::over`]). `None` when that is not known: kept by an
    /// earlier version, or read by a walk that recorded no hearing.
    #[serde(default)]
    pub heard: Option<crate::commands::listing_tags::Hearing>,
}

/// One copy of a show.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Copy {
    /// The label the copy is offered under (`standard`,
    /// `uncensored`). `None` for a show listed once.
    pub label: Option<String>,
    /// The copy's show key on hianime.
    pub key: String,
    /// The copy's title on hianime: the name the released download
    /// files the copy's episodes under.
    pub title: String,
    /// Every row of the copy's listing, each as its row and the label
    /// the app numbers it by: what rows kept for an episode are read
    /// against ([`Copy::lists_at`]).
    pub listed: Vec<(u32, String)>,
    /// How far the copy's listing numbers past the entry's own
    /// numbering: the shift the released play stamps for the copy it
    /// plays ([`crate::commands::play_native_numbering::numbering_offset`]).
    pub offset: u32,
    /// The count past which the copy's listing was left as it came,
    /// with nothing read to tell an extra there from an episode: what
    /// an episode past it is compared with when the catalogue gives no
    /// count now. `None` when nothing past a count was left unread.
    pub unread_past: Option<u32>,
    /// What the copy lists beside whole episodes.
    pub extras: Vec<Extra>,
    /// hianime's id of each row of the copy's listing, by its row: what
    /// the rows of an episode no read kept are asked by. Empty for a
    /// listing an earlier version kept.
    #[serde(default)]
    pub ids: Vec<(u32, u64)>,
}

/// An extra a listing carries: its label and its row.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Extra {
    /// The label the app numbers it by: a recap's `12.5`.
    pub label: String,
    /// The listing's row it sits in, counted from 1.
    pub slot: u32,
    /// Whether it sits after every whole episode of the listing.
    pub appended: bool,
}

/// Whether the numbered address counts episodes as Kitsu does, for a
/// show whose listing has an extra before its last whole episode.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Alignment {
    /// The listing has no extra before its last whole episode.
    #[default]
    Plain,
    /// It has one, and no row read yet says how the numbered address
    /// counts past it. `after` is the first whole episode after the
    /// extra `recap`, in the app's numbering, at listing row `slot`.
    Unconfirmed {
        /// The extra's label.
        recap: String,
        /// The first whole episode after it.
        after: String,
        /// That episode's listing row.
        slot: u32,
    },
    /// A row read for the episode after the extra names it by its own
    /// number: the numbered address skips the extra.
    Aligned,
    /// A row read for the episode after the extra names it by its
    /// listing row: the numbered address counts the extra as an
    /// episode, on the hosts and in the audios such a row was read for.
    /// Another host or audio may number otherwise, and is not taken to
    /// count by row ([`Listing::counts_by_row`]).
    Misaligned {
        /// Each host and audio (`sub` or `dub`) a row read for the
        /// episode after the extra named by its row, once each, in
        /// order.
        by_row: Vec<(String, String)>,
    },
}

/// One remembered server row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Row {
    /// `sub` or `dub`.
    pub mode: String,
    /// The listing's name for the server.
    pub name: String,
    /// The player page, on the embed host.
    pub embed_url: String,
}

impl From<&ServerEmbed> for Row {
    fn from(row: &ServerEmbed) -> Self {
        Self {
            mode: row.mode.clone(),
            name: row.name.clone(),
            embed_url: row.embed_url.clone(),
        }
    }
}

/// The rows one episode of one copy was read with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Episode {
    /// The listing row the episode sits in.
    pub slot: u32,
    /// Its server rows, in hianime's order.
    pub rows: Vec<Row>,
}

#[cfg(test)]
#[path = "memory_listing_test.rs"]
mod tests;

#[cfg(test)]
#[path = "memory_listing_prop_test.rs"]
mod prop_tests;
