//! Writers of one sidecar in this process take turns: split from
//! `whole_file.rs` for the per-file complexity bar.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};

/// The sidecars a write is in the middle of, in this process.
static BUSY: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());
/// Signalled whenever a write leaves [`BUSY`].
static FREED: Condvar = Condvar::new();

fn busy() -> MutexGuard<'static, BTreeSet<PathBuf>> {
    BUSY.lock().unwrap_or_else(PoisonError::into_inner)
}

/// One writer's turn at a sidecar, given back when dropped.
pub(super) struct Turn(PathBuf);

impl Turn {
    pub(super) fn take(sidecar: &Path) -> Self {
        let mut busy = busy();
        while busy.contains(sidecar) {
            busy = FREED.wait(busy).unwrap_or_else(PoisonError::into_inner);
        }
        busy.insert(sidecar.to_path_buf());
        Self(sidecar.to_path_buf())
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        busy().remove(&self.0);
        FREED.notify_all();
    }
}
