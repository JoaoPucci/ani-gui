//! What hianime's memory reads off a listing the pick read: each
//! copy's extras and where they sit, where the numbering is left
//! unconfirmed, the numbers an earlier version gave its recaps, and the
//! episodes whose rows the walk read. Pure.

use super::{Alignment, Copy, Episode, Extra, Listing, Row};
use crate::commands::listing_picked::Picked;
use crate::commands::numbering_offset::kitsu_ep_no;
use crate::commands::play_native_merge::carries_tag;
use crate::commands::play_native_numbering::{numbering_offset, per_entry_fraction};
use crate::commands::play_native_versions::VersionKind;
use crate::scraper::provider::EpisodeRef;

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
pub(super) fn extras_of(episodes: &[EpisodeRef], unread_past: bool) -> Vec<Extra> {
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
pub(super) fn formers_of(episodes: &[EpisodeRef], extras: &[Extra]) -> Vec<(String, String)> {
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
            alignment,
            unread_past: picked.unread_past,
            formers,
            gone: Vec::new(),
        }
    }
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
