//! What hianime's memory makes of what it reads, before anything is
//! kept: a listing's copies and extras, the rows read for an episode,
//! and the numbered address those rows name. Pure: it reads no clock
//! and asks nothing. [`super::memory`] keeps what this derives.

use serde::{Deserialize, Serialize};

use crate::commands::listing_picked::Picked;
use crate::commands::numbering_offset::kitsu_ep_no;
use crate::commands::play_native_merge::carries_tag;
use crate::commands::play_native_numbering::{numbering_offset, per_entry_fraction};
use crate::commands::play_native_versions::VersionKind;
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
    /// Whether the listing was left as it came past Kitsu's count,
    /// with nothing read to tell an extra there from an episode.
    #[serde(default)]
    pub unread_past: bool,
    /// The number an earlier version gave an extra, where it differs
    /// and no row carries it now: (copy key, the app's label, that
    /// number), in the entry's numbering.
    #[serde(default)]
    pub formers: Vec<(String, String, String)>,
    /// The extras whose every guessed address answered gone in an
    /// audio: (copy key, the app's label, audio mode). Cleared by the
    /// next read of the listing.
    #[serde(default)]
    pub gone: Vec<(String, String, String)>,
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

/// The label `row` is numbered by in the app, in a listing whose
/// numbering is shifted by `offset`: a fractional tag shifted into the
/// entry's numbering, a whole number less the shift.
#[must_use]
pub fn label_of(row: &EpisodeRef, offset: u32) -> String {
    match row.number2.as_deref() {
        Some(tag) => match whole(tag) {
            Some(n) => n.saturating_sub(offset).to_string(),
            None => per_entry_fraction(tag, offset),
        },
        None => row.number.saturating_sub(offset).to_string(),
    }
}

/// The whole number a tag names, `None` for a fractional one.
fn whole(tag: &str) -> Option<u32> {
    if let Ok(n) = tag.parse::<u32>() {
        return Some(n);
    }
    let value = tag.parse::<f64>().ok()?;
    (value.is_finite() && value.fract() == 0.0 && (0.0..=f64::from(u32::MAX)).contains(&value))
        .then_some(value as u32)
}

/// Whether `row` is an extra: a row whose tag names no whole number.
fn is_extra(row: &EpisodeRef) -> bool {
    row.number2
        .as_deref()
        .is_some_and(|tag| whole(tag).is_none())
}

/// The extras of `episodes`, each with its row and whether it sits
/// after every whole episode. A listing left unread past Kitsu's count
/// names none: nothing told its extras from its episodes.
fn extras_of(episodes: &[EpisodeRef], unread_past: bool) -> Vec<Extra> {
    if unread_past {
        return Vec::new();
    }
    let offset = numbering_offset(episodes);
    let last_whole = episodes
        .iter()
        .filter(|row| !is_extra(row))
        .map(|row| row.number)
        .max()
        .unwrap_or(0);
    episodes
        .iter()
        .filter(|row| is_extra(row))
        .map(|row| Extra {
            label: label_of(row, offset),
            slot: row.number,
            appended: row.number > last_whole,
        })
        .collect()
}

/// The point that leaves a listing's numbering unconfirmed: its first
/// extra before a whole episode, and the whole episode right after it.
fn unconfirmed(episodes: &[EpisodeRef], extras: &[Extra]) -> Alignment {
    let offset = numbering_offset(episodes);
    let Some(recap) = extras.iter().find(|extra| !extra.appended) else {
        return Alignment::Plain;
    };
    episodes
        .iter()
        .filter(|row| !is_extra(row) && row.number > recap.slot)
        .min_by_key(|row| row.number)
        .map_or(Alignment::Plain, |after| Alignment::Unconfirmed {
            recap: recap.label.clone(),
            after: label_of(after, offset),
            slot: after.number,
        })
}

/// The numbers an earlier version gave the rows of `episodes` that
/// carry `extras` now, each as (the app's label, that number): what the
/// released play names as the row's former number
/// ([`crate::commands::play_native_merge::former_number`]), but for one
/// a row of the listing carries now.
fn formers_of(episodes: &[EpisodeRef], extras: &[Extra]) -> Vec<(String, String)> {
    let offset = numbering_offset(episodes);
    let labels: Vec<String> = extras.iter().map(|extra| extra.label.clone()).collect();
    episodes
        .iter()
        .filter_map(|row| {
            let former = kitsu_ep_no(row.former_tag.as_deref()?, offset);
            (!carries_tag(&labels, &former)).then(|| (label_of(row, offset), former))
        })
        .collect()
}

impl Listing {
    /// The listing `picked` read, with nothing its rows taught yet.
    #[must_use]
    pub fn read(picked: &Picked<'_>) -> Self {
        let copies: Vec<Copy> = picked
            .copies
            .iter()
            .map(|copy| Copy {
                label: copy.kind.map(|kind| kind.as_str().to_string()),
                key: copy.key.clone(),
                extras: extras_of(copy.episodes, picked.unread_past),
            })
            .collect();
        let numbered = picked
            .copies
            .iter()
            .zip(&copies)
            .find(|(read, _)| read.kind.is_none_or(|kind| kind == VersionKind::Standard));
        let alignment = numbered.map_or(Alignment::Plain, |(read, copy)| {
            unconfirmed(read.episodes, &copy.extras)
        });
        let formers = picked
            .copies
            .iter()
            .zip(&copies)
            .flat_map(|(read, copy)| {
                formers_of(read.episodes, &copy.extras)
                    .into_iter()
                    .map(|(label, former)| (copy.key.clone(), label, former))
            })
            .collect();
        Self {
            title: picked.title.to_string(),
            copies,
            base: None,
            carries: Vec::new(),
            alignment,
            unread_past: picked.unread_past,
            formers,
            gone: Vec::new(),
        }
    }

    /// Whether every guessed address of extra `label` of copy `key`
    /// answered gone in `mode`.
    #[must_use]
    pub fn guesses_gone(&self, key: &str, label: &str, mode: &str) -> bool {
        self.gone
            .iter()
            .any(|(k, l, m)| k == key && l == label && m == mode)
    }

    /// The number an earlier version gave episode `label` of copy
    /// `key`, where it differs and no row carries it now.
    #[must_use]
    pub fn former(&self, key: &str, label: &str) -> Option<&str> {
        self.formers
            .iter()
            .find(|(k, l, _)| k == key && l == label)
            .map(|(_, _, former)| former.as_str())
    }

    /// Whether `extra` of the numbered copy sits at the numbered
    /// address by its listing row: a numbering known to count extras
    /// as episodes, or an extra appended to a listing that has no
    /// extra before its last whole episode. Past an extra the numbered
    /// address skips, or may skip, a row is not an address.
    #[must_use]
    pub fn by_its_row(&self, extra: &Extra) -> bool {
        match self.alignment {
            Alignment::Misaligned => true,
            Alignment::Plain => extra.appended,
            Alignment::Aligned | Alignment::Unconfirmed { .. } => false,
        }
    }

    /// This listing, read again, in place of `before`: the listing's
    /// own facts are this read's, and what rows taught of a copy still
    /// listed under the same key is kept, as is a settled numbering
    /// past the same extra.
    #[must_use]
    pub fn replacing(self, before: Option<&Self>) -> Self {
        let Some(before) = before else {
            return self;
        };
        let listed = |key: &String| self.copies.iter().any(|copy| copy.key == *key);
        let settled = matches!(before.alignment, Alignment::Aligned | Alignment::Misaligned)
            && before.unconfirmed_point() == self.unconfirmed_point();
        Self {
            base: before.base.clone().filter(listed),
            carries: before
                .carries
                .iter()
                .filter(|(key, _)| listed(key))
                .cloned()
                .collect(),
            alignment: if settled {
                before.alignment.clone()
            } else {
                self.alignment.clone()
            },
            ..self
        }
    }

    /// Where the numbering was or is unconfirmed: the label of the
    /// first extra listed mid-season, and the numbered copy's key.
    /// Kept beside a settled answer so a listing read again past the
    /// same recap keeps the answer.
    fn unconfirmed_point(&self) -> Option<(String, String)> {
        let numbered = self.numbered()?;
        let recap = numbered.extras.iter().find(|extra| !extra.appended)?;
        Some((recap.label.clone(), numbered.key.clone()))
    }

    /// The numbered copy: the only one of a show listed once, else the
    /// standard copy.
    #[must_use]
    pub fn numbered(&self) -> Option<&Copy> {
        if let [only] = self.copies.as_slice() {
            return Some(only);
        }
        self.copies
            .iter()
            .find(|copy| copy.label.as_deref() == Some(VersionKind::Standard.as_str()))
    }

    /// The copy `label` names, the numbered one for `None`.
    #[must_use]
    pub fn copy(&self, label: Option<&str>) -> Option<&Copy> {
        match label {
            None => self.numbered(),
            Some(label) => self
                .copies
                .iter()
                .find(|copy| copy.label.as_deref() == Some(label))
                .or_else(|| self.numbered().filter(|_| self.copies.len() == 1)),
        }
    }

    /// What `episode`, read for copy `key` and numbered `label` by the
    /// app, teaches: the copy the numbered address plays, the audio
    /// modes the copy carries, and how the numbered address counts past
    /// an extra when `episode` is the one right after it.
    pub fn taught(&mut self, key: &str, label: &str, episode: &Episode) {
        if episode
            .rows
            .iter()
            .any(|row| numbered(&row.embed_url).is_some())
        {
            self.base = Some(key.to_string());
        }
        for row in &episode.rows {
            let carried = (key.to_string(), row.mode.clone());
            if !self.carries.contains(&carried) {
                self.carries.push(carried);
            }
        }
        if let Alignment::Unconfirmed { after, slot, .. } = &self.alignment {
            if after == label && episode.slot == *slot {
                if let Some(settled) = settle(label, *slot, &episode.rows) {
                    self.alignment = settled;
                }
            }
        }
    }

    /// Whether copy `key` has a remembered row in `mode`.
    #[must_use]
    pub fn carries(&self, key: &str, mode: &str) -> bool {
        self.carries.iter().any(|(k, m)| k == key && m == mode)
    }
}

/// How the numbered address counts past an extra, from the rows read
/// for the whole episode `label` right after it, at listing row
/// `slot`: by the episode's own number, by its row, or neither.
fn settle(label: &str, slot: u32, rows: &[Row]) -> Option<Alignment> {
    let own: u32 = label.parse().ok()?;
    rows.iter()
        .filter_map(|row| numbered(&row.embed_url))
        .find_map(|(_, episode)| {
            if episode == own && own != slot {
                Some(Alignment::Aligned)
            } else if episode == slot && own != slot {
                Some(Alignment::Misaligned)
            } else {
                None
            }
        })
}

/// The episodes `picked` read rows for, each as (copy key, the app's
/// label, the episode's row and rows). Rows read for an episode no
/// copy lists are not hianime's word about this show, and are left.
#[must_use]
pub fn episodes_read(picked: &Picked<'_>) -> Vec<(String, String, Episode)> {
    let mut read = Vec::new();
    for (id, rows) in &picked.rows {
        for copy in &picked.copies {
            let Some(row) = copy.episodes.iter().find(|row| row.id == *id) else {
                continue;
            };
            let offset = numbering_offset(copy.episodes);
            read.push((
                copy.key.clone(),
                label_of(row, offset),
                Episode {
                    slot: row.number,
                    rows: rows.iter().map(Row::from).collect(),
                },
            ));
        }
    }
    read
}

/// The MyAnimeList entry and episode a numbered address names: a page
/// at `/stream/mal/<entry>/<episode>/<mode>` on any host.
#[must_use]
pub fn numbered(url: &str) -> Option<(u32, u32)> {
    let parsed = url::Url::parse(url).ok()?;
    let segments: Vec<&str> = parsed.path_segments()?.collect();
    match segments.as_slice() {
        ["stream", "mal", entry, episode, _mode] => {
            Some((entry.parse().ok()?, episode.parse().ok()?))
        }
        _ => None,
    }
}

/// `url`, a numbered address naming episode `from`, naming episode
/// `to` instead; `None` for any other address.
#[must_use]
pub fn renumbered(url: &str, from: u32, to: u32) -> Option<String> {
    let (_, episode) = numbered(url).filter(|(_, episode)| *episode == from)?;
    let mut parsed = url::Url::parse(url).ok()?;
    let segments: Vec<String> = parsed
        .path_segments()?
        .enumerate()
        .map(|(i, segment)| {
            if i == 3 && segment == episode.to_string() {
                to.to_string()
            } else {
                segment.to_string()
            }
        })
        .collect();
    parsed.set_path(&segments.join("/"));
    Some(parsed.to_string())
}

#[cfg(test)]
#[path = "memory_listing_test.rs"]
mod tests;

#[cfg(test)]
#[path = "memory_listing_prop_test.rs"]
mod prop_tests;
