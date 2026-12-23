//! Where each show a batch asked goes once a page of its MAL ids is
//! back, and the order shows fill pages in. Split from
//! `anilist_batch.rs` so each file stays inside the CRAP gate's
//! per-file bar.

use std::collections::HashSet;

use super::answers::{Answers, Got, Settles, Singles};
use super::{Space, Want};
use crate::error::Result;

/// The shows sent on from the MAL pages: those still to be asked alone,
/// and those to ask by AniList id.
pub(super) struct Onward {
    pub(super) singles: Singles,
    pub(super) by_id: Vec<usize>,
}

impl Onward {
    pub(super) fn new() -> Self {
        Self {
            singles: Singles::new(),
            by_id: Vec::new(),
        }
    }

    /// Settle every show of `wants` whose MAL id is in `page`, from
    /// what that page answered (`by_mal`): a listing or a failure goes
    /// to `answer` at once, as does nothing at all for a show with no
    /// AniList id to ask by; the rest are kept to be asked onward.
    pub(super) fn page<T: Clone + Default>(
        &mut self,
        wants: &[Want],
        page: &[u32],
        by_mal: &Answers<T>,
        answer: &impl Fn(usize, Result<T>),
    ) {
        let in_page: HashSet<u32> = page.iter().copied().collect();
        for (i, w) in wants.iter().enumerate() {
            let Some(mal) = w.mal.filter(|mal| in_page.contains(mal)) else {
                continue;
            };
            match by_mal.get(mal) {
                Got::Listing(l) => answer(i, Ok(l)),
                Got::Failed(e) => answer(i, Err(e)),
                Got::Single => self.singles.add(Settles::Key(Space::Mal, mal), *w, i),
                Got::Unread => self.singles.add(Settles::Show(*w), *w, i),
                Got::Absent if w.anilist.is_some() => self.by_id.push(i),
                Got::Absent => answer(i, Ok(T::default())),
            }
        }
    }
}

/// `keys` each once, in the order they were first asked: a page carries
/// the shows asked first, so a show that joins a lane late never pushes
/// one asked before it into a later page.
pub(super) fn first_asked(keys: impl Iterator<Item = u32>) -> Vec<u32> {
    let mut seen = HashSet::new();
    keys.filter(|k| seen.insert(*k)).collect()
}
