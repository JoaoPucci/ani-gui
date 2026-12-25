//! The meta cache as it will read at a later moment, for a reader whose
//! answer is kept elsewhere and has to say when it stops standing: the
//! steps route ([`crate::offer::steps_joined`]), whose answers a page
//! keeps until the backend counts a change of what the route reads or
//! the answer's own `recheck_in` comes. A row's lifetime running out
//! is counted as no change, so the answer has to say it.
//!
//! A [`Reading`] reads each row once, with the moment its lifetime
//! ends. It notes that moment for each row asked for by its key
//! ([`Reading::get`]); of the rows under a prefix
//! ([`Reading::under`]), its reader hands it the ends of the ones it
//! takes, and any other moment what it read changes at
//! ([`Reading::rests_on`]). A later reading of the same rows
//! ([`Reading::later`]) reads them as they will be then: a row past its
//! lifetime is not there, as [`super::meta_cache_get`] would answer
//! then for a row written before it. Nothing is written, and
//! a row written after the first read is not seen: what is asked is
//! what lapsing alone does to an answer. [`first_change`] then finds the
//! first of those moments at which the answer is not the same.

use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap};
use std::rc::Rc;

use super::db::{meta_cache_row, meta_cache_rows_prefix, now_secs, MetaCacheRow};
use super::SqlitePool;

/// A row as the reading holds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Kept {
    /// The row's key.
    pub key: String,
    /// The row's body.
    pub body: String,
    /// The moment its lifetime ends, in seconds since 1970-01-01: it is
    /// read before then and not from then on.
    pub ends: u64,
}

impl Kept {
    fn of(key: String, row: MetaCacheRow) -> Self {
        Self {
            key,
            body: row.body,
            ends: row.fetched_at.saturating_add(row.ttl_seconds),
        }
    }
}

/// The rows a reading and its later readings share, each read once.
#[derive(Default)]
struct Rows {
    one: RefCell<HashMap<String, Option<Kept>>>,
    under: RefCell<HashMap<String, Vec<Kept>>>,
}

/// The cache as it reads at one moment.
pub struct Reading<'a> {
    pool: &'a SqlitePool,
    at: u64,
    rows: Rc<Rows>,
    ends: RefCell<BTreeSet<u64>>,
}

impl<'a> Reading<'a> {
    /// The cache as it reads now.
    #[must_use]
    pub fn now(pool: &'a SqlitePool) -> Self {
        Self::at(pool, u64::try_from(now_secs()).unwrap_or(0))
    }

    /// The cache as it reads at `at`, in seconds since 1970-01-01.
    #[must_use]
    pub fn at(pool: &'a SqlitePool, at: u64) -> Self {
        Self {
            pool,
            at,
            rows: Rc::default(),
            ends: RefCell::default(),
        }
    }

    /// The same rows, as they will read at `at`.
    #[must_use]
    pub fn later(&self, at: u64) -> Self {
        Self {
            pool: self.pool,
            at,
            rows: Rc::clone(&self.rows),
            ends: RefCell::default(),
        }
    }

    /// The moment this reading reads at.
    #[must_use]
    pub fn moment(&self) -> u64 {
        self.at
    }

    /// The body of the row under `key`, while it is read at this
    /// moment: what the answer rests on, so its end is noted.
    #[must_use]
    pub fn get(&self, key: &str) -> Option<String> {
        let kept = self
            .rows
            .one
            .borrow_mut()
            .entry(key.to_string())
            .or_insert_with(|| {
                meta_cache_row(self.pool, key)
                    .ok()
                    .flatten()
                    .map(|row| Kept::of(key.to_string(), row))
            })
            .clone()?;
        self.read(&kept).then(|| {
            self.rests_on(kept.ends);
            kept.body
        })
    }

    /// Every row under `prefix` read at this moment whose key `keep`
    /// takes. Nothing is noted: a reader that takes one hands its end
    /// to [`Self::rests_on`].
    #[must_use]
    pub fn under(&self, prefix: &str, keep: impl Fn(&str) -> bool) -> Vec<Kept> {
        let mut under = self.rows.under.borrow_mut();
        let rows = under.entry(prefix.to_string()).or_insert_with(|| {
            meta_cache_rows_prefix(self.pool, prefix)
                .unwrap_or_default()
                .into_iter()
                .map(|(key, row)| Kept::of(key, row))
                .collect()
        });
        rows.iter()
            .filter(|kept| self.read(kept) && keep(&kept.key))
            .cloned()
            .collect()
    }

    /// What was read changes at `moment`: noted when it is still to
    /// come.
    pub fn rests_on(&self, moment: u64) {
        if moment > self.at {
            self.ends.borrow_mut().insert(moment);
        }
    }

    /// Every moment still to come at which something this reading read
    /// changes.
    #[must_use]
    pub fn lapses(&self) -> BTreeSet<u64> {
        self.ends.borrow().clone()
    }

    fn read(&self, kept: &Kept) -> bool {
        self.at < kept.ends
    }
}

/// The first moment past `now`'s at which `read`, reading the rows
/// `now` read as they will be then, answers other than `answer`: the
/// moment `answer` stops standing on lapsing alone. Only the moments
/// something read changes at are tried, the readings at each adding
/// their own. `None` when no lapse changes it.
pub fn first_change<T: PartialEq>(
    now: &Reading<'_>,
    answer: &T,
    read: impl Fn(&Reading<'_>) -> T,
) -> Option<u64> {
    first_differing(now.lapses(), |at| {
        let later = now.later(at);
        (read(&later) == *answer, later.lapses())
    })
}

/// The first of `moments`, and of the moments each try adds after it,
/// at which `same` says the answer differs: `same(at)` answers whether
/// the answer at `at` is the one it was, and the moments still to come
/// that what it read changes at.
pub fn first_differing(
    mut moments: BTreeSet<u64>,
    mut same: impl FnMut(u64) -> (bool, BTreeSet<u64>),
) -> Option<u64> {
    while let Some(at) = moments.pop_first() {
        let (unchanged, more) = same(at);
        if !unchanged {
            return Some(at);
        }
        moments.extend(more.into_iter().filter(|later| *later > at));
    }
    None
}

#[cfg(test)]
#[path = "as_of_test.rs"]
mod tests;
