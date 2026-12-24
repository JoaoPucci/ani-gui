//! How many times what the steps route reads of the sources' keeping
//! has changed in this process: a hole noted or dropped (not one noted
//! again while it still stands, which is the same hole), or a file's
//! length measured or dropped ([`super::notes`]), a file found holding
//! two episodes or its own alone, or forgotten ([`super::joins`]), a
//! page of Kitsu's episodes kept with the switch on (or before the
//! launch's flags are decided, rather than wait), or dropped by Kitsu's
//! answer that the show is gone, that answer taken (the steps read no
//! page beside it), the show page's row
//! of Kitsu's entry or the airing row kept or dropped where that
//! changes whether a show's notes hold
//! ([`super::notes::writing_hold`]), a Settings save
//! that changes the list of sources switched off, and the cache
//! cleared, each counted once it is written. Every API response the gate lets
//! through says it ([`crate::api::FACTS_HEADER`]), so the renderer
//! drops the steps answers it kept against an earlier count, whatever
//! wrote the change: a play, a card's check, the warm running behind a
//! list, a check refilled after its answer. A
//! source's standing changing is not counted: the steps route reads
//! every switched-on source whatever its standing. Nor is a row the
//! route reads lapsing, which happens with no write to count: an
//! answer a lapse would change says to ask again then instead
//! ([`crate::cache::as_of`], `recheck_in`).
//!
//! It counts in memory and starts at zero with the process. The
//! renderer reads any difference as a change, so a backend started
//! again reads as one unless its count lands on the one seen last.

use std::sync::atomic::{AtomicU64, Ordering};

static REVISION: AtomicU64 = AtomicU64::new(0);

/// The count now.
#[must_use]
pub fn now() -> u64 {
    REVISION.load(Ordering::Relaxed)
}

/// What the steps route reads changed: count it.
pub fn moved() {
    REVISION.fetch_add(1, Ordering::Relaxed);
}

/// Count a change when `changed`: a writer that changes more than the
/// steps route reads says whether what it read changed.
pub fn moved_if(changed: bool) {
    if changed {
        moved();
    }
}
