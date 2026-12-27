//! The stamps of the readings of a source's health for the Settings
//! list ([`kept_stamped`]): split from the machine for the per-file
//! complexity bar.

use std::sync::atomic::{AtomicU64, Ordering};

use super::{kept, Health, WRITING};
use crate::cache::SqlitePool;
use crate::sources::SourceId;

/// The stamp the last reading of a record ([`kept_stamped`]) was given.
static LAST_STAMP: AtomicU64 = AtomicU64::new(0);

/// The stamp for a reading taken at `now_ms`, wall-clock milliseconds,
/// after one stamped `last`: past it, and never behind the clock. Stamps
/// are compared only within one backend's life: the page that reads
/// them does not outlive the backend that drew them.
#[must_use]
pub const fn next_stamp(last: u64, now_ms: u64) -> u64 {
    let past = last.saturating_add(1);
    if now_ms > past {
        now_ms
    } else {
        past
    }
}

/// `id`'s health as recorded ([`super::kept`]), with the stamp of this
/// reading. The reading is taken in the same turn as the writes
/// ([`super::record`]), so a reading with a later stamp carries every record
/// written before one with an earlier stamp was taken.
pub fn kept_stamped(pool: &SqlitePool, id: SourceId, now_ms: u64) -> (Health, u64) {
    let _turn = WRITING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let stamp = next_stamp(LAST_STAMP.load(Ordering::Relaxed), now_ms);
    LAST_STAMP.store(stamp, Ordering::Relaxed);
    (kept(pool, id), stamp)
}
