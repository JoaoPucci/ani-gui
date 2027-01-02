//! One lock over a history file and what its rows leave behind, and
//! the record of its removals.
//!
//! Every write of the history file reads it, changes it and writes it
//! back, so writers take turns: [`hold`] runs a piece of work with the
//! file held, and every writer of the file goes through it — the plain
//! [`super::upsert_and_write`], and the plays and watches that write a
//! row with something beside it. So does everything that stores what a
//! row leaves behind: the stamp, the mapping, the title match, the
//! numbering, the resolution row, the skip times. A removal of history
//! holds the file across everything it removes, so none of those is
//! half-way through a store while it runs. An eviction, which only
//! takes away, does not ask for the file. "Clear metadata cache" does:
//! it keeps a mapping a play stored, which it knows by the mark the play
//! writes after the mapping ([`crate::cache::clear`]).
//!
//! The reads that resolve a row's number hold it too — the history
//! list, a show's rows by its Kitsu id, a row's number — so none of
//! them lands inside a writer's hold: a removal forgets a show's
//! mapping and title matches before it rewrites the file, and a read
//! between the two would see the row with its mapping gone.
//! Repairing a show's display stamp to the tag a fresh listing or
//! resolve gives it does not ask for the file: it rewrites one stamp
//! under the numbering store's own lock, in one atomic write, so a
//! reader sees the stamp from before it or after it.
//!
//! Holding the file is not enough for work that waits on the network
//! between its writes: a watch records its row, waits on Kitsu, then
//! stores the show's mapping, and a removal can run in between. So a
//! history has a moment that every removal moves on. Work takes the
//! moment it began ([`epoch`], [`Held::epoch`]) and, holding the file
//! again for a later write, asks whether the show was removed since
//! ([`Held::show_removed_since`]). A removal wins over work begun
//! before it; work begun after it is new.
//!
//! A later watch is the other thing a watch's deferred writes must not
//! undo: a second watch of the show can write its row, and settle its
//! id and mapping, while the first still waits on Kitsu. So a write
//! that gives a row its watch moment or its Kitsu id moves the moment
//! on as well, and a watch's deferred writes ask whether the row was
//! changed since — removed, or written by another watch
//! ([`Held::show_changed_since`]). The first write of a play's resolve
//! asks the same of the moment its request began
//! ([`Held::overtaken_since`]): a request that stalled while a watch
//! was recorded leaves that watch's row and stamp as they are. A
//! watch's own first write orders it among the show's watches by when
//! the viewer asked for each, not by when each reached the history
//! ([`Held::stood_over`], [`WatchAsked`]): a row's watch moment is the
//! one its watch was asked at, a row watched after this watch's moment
//! keeps its row and stamp, and an older watch that lands while this
//! one's request is out — a try already sent, a watch landing while a
//! handoff resolves — is no newer watch. A play's resolve is not a watch, even when it puts down the page's
//! Kitsu id the cache already accepts ([`Held::upsert_resolved`]): it
//! leaves the moment where it is, so a watch asked for before it still
//! records, and a watch's deferred verdict still lands over the id
//! the resolve put down.
//!
//! A show is removed under its row's key, and not everything that
//! would write of it has that key: skip times are cached under the
//! Kitsu id of the page they were fetched from, and a play resolves
//! under the key of whichever provider answers, which is another's
//! when the walk fails over. So a removal also records the Kitsu ids
//! the show was known by — the one its row recorded, the ones its
//! mapping and title match named, and the pages this process saw it
//! played from ([`Held::played_from`]), the row itself recording its
//! page only once a verdict is in — the cache's, when the play
//! resolves, or the watch's — less any a remaining row
//! still claims. A play names the page it was asked from ([`Asked`])
//! and loses to a removal of a show known by it
//! ([`Held::removed_since`]); a skip-time lookup, and a detail read
//! that would mark its id gone, ask by the id
//! ([`Held::kitsu_removed_since`]).
//!
//! Both belong to this process, which is enough because only one runs
//! per profile: the desktop shell takes a single-instance lock before
//! it spawns a backend (`electron/lib/single-instance.cjs`).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError, TryLockError};

use super::{read_all, upsert, write_atomic, HistoryEntry};
use crate::error::Result;

/// A moment in a history's removals and watches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Epoch(u64);

/// A play as it was asked for: the moment its request began, and the
/// Kitsu page it was made from when the caller named one.
#[derive(Debug, Clone, Copy)]
pub struct Asked<'a> {
    /// The moment the request began.
    pub begun: Epoch,
    /// The Kitsu id of the page the play was asked from.
    pub page: Option<&'a str>,
}

impl<'a> Asked<'a> {
    /// A request on the history at `path` that begins now, made from
    /// the Kitsu page `page`. Only a Kitsu id is a page
    /// ([`super::kitsu_id_in`]); anything else, the empty id included,
    /// is no page.
    #[must_use]
    pub fn now(path: &Path, page: Option<&'a str>) -> Self {
        Self {
            begun: epoch(path),
            page: page.and_then(super::kitsu_id_in),
        }
    }
}

/// What has been removed from one history, and when.
#[derive(Default)]
struct Removals {
    /// Moves on with every removal, and every write of a row's watch
    /// moment or Kitsu id.
    moment: u64,
    /// The moment the history was last cleared.
    cleared: u64,
    /// The moment each show was last removed, since the last clear.
    shows: HashMap<String, u64>,
    /// The moment each show's row was last given a watch moment or a
    /// Kitsu id, since the last clear.
    watched: HashMap<String, u64>,
    /// The moment a show known by each Kitsu id was last removed, with
    /// no remaining row still claiming the id, since the last clear.
    kitsu: HashMap<String, u64>,
    /// The Kitsu pages each show in the history was played from, as
    /// far as this process saw. A row records its page only once a
    /// verdict is in, and a removal before that has to know it.
    pages: HashMap<String, BTreeSet<String>>,
    /// The moment Kitsu last served each id, as far as this process
    /// saw: a failure of a read begun before it says nothing newer.
    served: HashMap<String, u64>,
    /// The moment Kitsu last answered each id gone, as far as this
    /// process saw: a success served before it says nothing newer.
    gone: HashMap<String, u64>,
    /// The moment each show's row was last linked to a show the user
    /// named, since the last clear.
    linked: HashMap<String, u64>,
    /// The moment each show's row last took a link the user saved,
    /// since the last clear: the guard's, and the wall clock's.
    link_saved: HashMap<String, (u64, i64)>,
    /// The last decision taken under each title-match key, its write
    /// landed or not, as far as this process saw: the window that
    /// decided it and its place among that window's decisions.
    title_matches: HashMap<String, (String, u64)>,
}

/// Every history this process has held, by its file, each under a
/// lock of its own. The map's own lock is held only to find a file's.
/// A hold keeps its file's lock across the file's read and its synced
/// write, which on a busy disk is seconds; one lock for every file
/// queued each history's holds behind every other's. The backend holds
/// one history, but the test binary's states each keep their own.
static HISTORIES: Mutex<BTreeMap<PathBuf, Arc<Mutex<Removals>>>> = Mutex::new(BTreeMap::new());

/// A history file, held: no other writer of it, no read that holds
/// it, and no removal runs until the work it was handed to returns.
pub struct Held<'a> {
    path: &'a Path,
    removals: &'a mut Removals,
}

/// Run `work` with the history at `path` held. The work must not ask
/// for the history again — [`hold`], [`epoch`], [`Asked::now`], or a
/// writer that goes through them — or it waits on itself. The wait and
/// the work leave the async runtime free ([`waiting`]).
pub fn hold<T>(path: &Path, work: impl FnOnce(&mut Held<'_>) -> T) -> T {
    waiting(|| {
        let history = Arc::clone(
            HISTORIES
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .entry(path.to_path_buf())
                .or_default(),
        );
        // A writer that panicked left the file at its last whole write,
        // which is all the lock protects.
        let mut removals = match history.try_lock() {
            Ok(removals) => removals,
            Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            Err(TryLockError::WouldBlock) => {
                // Taken: say so to a test holding it, which can then tell
                // this wait from a caller still on its way.
                #[cfg(test)]
                crate::held::queued(&path.display().to_string());
                history.lock().unwrap_or_else(PoisonError::into_inner)
            }
        };
        work(&mut Held {
            path,
            removals: &mut removals,
        })
    })
}

/// Run `work`, which may block — on a lock, or on the files and the
/// database under one — without holding up the async runtime. Called
/// from a worker of the multi-threaded runtime, the worker hands its
/// other tasks to another thread for as long as `work` runs
/// ([`tokio::task::block_in_place`]); anywhere else — a thread of its
/// own, a blocking task, a single-threaded runtime, where that is not
/// available — `work` just runs.
pub(crate) fn waiting<T>(work: impl FnOnce() -> T) -> T {
    use tokio::runtime::{Handle, RuntimeFlavor};
    match Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == RuntimeFlavor::MultiThread => {
            tokio::task::block_in_place(work)
        }
        _ => work(),
    }
}

/// The moment an operation on the history at `path` begins.
#[must_use]
pub fn epoch(path: &Path) -> Epoch {
    hold(path, |held| held.epoch())
}

impl Held<'_> {
    /// The history's moment now.
    #[must_use]
    pub fn epoch(&self) -> Epoch {
        Epoch(self.removals.moment)
    }

    /// The file's rows.
    ///
    /// # Errors
    /// The file exists but cannot be read.
    pub fn rows(&self) -> Result<Vec<HistoryEntry>> {
        read_all(self.path)
    }

    /// Replace the file's rows.
    ///
    /// # Errors
    /// The file cannot be written.
    pub fn write(&self, entries: &[HistoryEntry]) -> Result<()> {
        write_atomic(self.path, entries)
    }

    /// Add `new`, or replace the row with its id.
    ///
    /// # Errors
    /// The file cannot be read or written.
    pub fn upsert(&mut self, new: HistoryEntry) -> Result<()> {
        let id = new.id.clone();
        let watch = new.watched_at.is_some() || new.kitsu_id.is_some();
        self.upsert_resolved(new)?;
        if watch {
            self.watched(&id);
        }
        Ok(())
    }

    /// Add or replace the row a play's resolve writes. A resolve is not
    /// a watch, even when it records the page's Kitsu id the cache has
    /// already judged: the moment stays where it is, so a watch asked
    /// for before the resolve still records over it, and the id is the
    /// one the play's own watch would write.
    ///
    /// # Errors
    /// The file cannot be read or written.
    pub fn upsert_resolved(&mut self, new: HistoryEntry) -> Result<()> {
        let mut entries = self.rows()?;
        upsert(&mut entries, new);
        self.write(&entries)
    }

    /// Note that the row for `id` was given a watch moment or a Kitsu id.
    fn watched(&mut self, id: &str) {
        self.removals.moment += 1;
        let now = self.removals.moment;
        self.removals.watched.insert(id.to_owned(), now);
    }

    /// Set the Kitsu id the row for `id` records, `None` clearing it.
    /// A missing row is left missing.
    ///
    /// # Errors
    /// The file cannot be read or written.
    pub fn set_kitsu_id(&mut self, id: &str, kitsu_id: Option<String>) -> Result<()> {
        let mut entries = self.rows()?;
        for entry in entries.iter_mut().filter(|e| e.id == id) {
            entry.kitsu_id.clone_from(&kitsu_id);
        }
        self.write(&entries)?;
        self.watched(id);
        Ok(())
    }

    /// Note that the show `id` was played from the Kitsu page `page`.
    pub fn played_from(&mut self, id: &str, page: Option<&str>) {
        if let Some(page) = page {
            self.removals
                .pages
                .entry(id.to_owned())
                .or_default()
                .insert(page.to_owned());
        }
    }

    /// The Kitsu pages the show `id` was played from, as far as this
    /// process saw.
    #[must_use]
    pub fn pages_of(&self, id: &str) -> Vec<String> {
        self.removals
            .pages
            .get(id)
            .map(|pages| pages.iter().cloned().collect())
            .unwrap_or_default()
    }
}

#[path = "guard_kitsu.rs"]
mod kitsu;

#[path = "guard_removals.rs"]
mod removals;

#[path = "guard_title_match.rs"]
mod title_match;

#[path = "guard_watched.rs"]
mod watched;
pub use watched::{gives, linked_after, watched_after, WatchAsked};
