//! What hianime's memory makes of what it reads, before anything is
//! kept: a listing's copies and extras, the rows read for an episode,
//! and the numbered address those rows name. Pure: it reads no clock
//! and asks nothing. [`super::memory`] keeps what this derives.

use serde::{Deserialize, Serialize};

use crate::commands::listing_picked::Picked;
use crate::scraper::embed_hosts::servers::ServerEmbed;
use crate::scraper::provider::EpisodeRef;

/// What hianime's listing of a show said, read whole on each listing
/// read, with what its rows have taught since.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Listing {
    /// The show's title on hianime: the name the released download
    /// files a copy's episodes under.
    pub title: String,
    /// The copies of the show, in hianime's order. One for a show
    /// listed once.
    pub copies: Vec<Copy>,
    /// The copy the numbered address plays: the one whose rows name
    /// it, once a read has shown it.
    #[serde(default)]
    pub base: Option<String>,
    /// Each (copy key, audio mode) some remembered row of it carries.
    #[serde(default)]
    pub carries: Vec<(String, String)>,
    /// Whether the numbered address counts the show's episodes as
    /// Kitsu does past an extra listed mid-season.
    #[serde(default)]
    pub alignment: Alignment,
}

/// One copy of a show.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Copy {
    /// The label the copy is offered under (`standard`,
    /// `uncensored`). `None` for a show listed once.
    pub label: Option<String>,
    /// The copy's show key on hianime.
    pub key: String,
    /// What the copy lists beside whole episodes.
    pub extras: Vec<Extra>,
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
    /// episode.
    Misaligned,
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

impl From<&Row> for ServerEmbed {
    fn from(row: &Row) -> Self {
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

/// The label `row` is numbered by in the app. Not written yet.
#[must_use]
pub fn label_of(_row: &EpisodeRef, _offset: u32) -> String {
    String::new()
}

impl Listing {
    /// The listing `picked` read. Not written yet.
    #[must_use]
    pub fn read(_picked: &Picked<'_>) -> Self {
        Self::default()
    }

    /// This listing, read again, in place of `before`. Not written yet.
    #[must_use]
    pub fn replacing(self, _before: Option<&Self>) -> Self {
        Self::default()
    }

    /// The numbered copy. Not written yet.
    #[must_use]
    pub fn numbered(&self) -> Option<&Copy> {
        None
    }

    /// The copy `label` names. Not written yet.
    #[must_use]
    pub fn copy(&self, _label: Option<&str>) -> Option<&Copy> {
        None
    }

    /// What `episode` teaches. Not written yet.
    pub fn taught(&mut self, _key: &str, _label: &str, _episode: &Episode) {}

    /// Whether copy `key` has a remembered row in `mode`. Not written yet.
    #[must_use]
    pub fn carries(&self, _key: &str, _mode: &str) -> bool {
        false
    }
}

/// The episodes `picked` read rows for. Not written yet.
#[must_use]
pub fn episodes_read(_picked: &Picked<'_>) -> Vec<(String, String, Episode)> {
    Vec::new()
}

/// The entry and episode a numbered address names. Not written yet.
#[must_use]
pub fn numbered(_url: &str) -> Option<(u32, u32)> {
    None
}

/// `url` naming episode `to`. Not written yet.
#[must_use]
pub fn renumbered(_url: &str, _from: u32, _to: u32) -> Option<String> {
    None
}

#[cfg(test)]
#[path = "memory_listing_test.rs"]
mod tests;

#[cfg(test)]
#[path = "memory_listing_prop_test.rs"]
mod prop_tests;
