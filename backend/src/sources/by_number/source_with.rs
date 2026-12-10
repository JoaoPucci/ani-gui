//! What a source asked by number is given besides its site: the
//! clock it reads the present moment from, and the reader the dub
//! check reads its streams through.

use std::sync::Arc;

use super::ByNumber;
use crate::sources::dub::StreamFiles;
#[cfg(doc)]
use crate::sources::Source;

impl ByNumber {
    /// The source, handing the dub check `files` to read its streams
    /// through ([`Source::files`]).
    #[must_use]
    pub fn with_files(self, files: Arc<dyn StreamFiles>) -> Self {
        Self {
            files: Some(files),
            ..self
        }
    }

    /// The source, reading the present moment from `clock` rather
    /// than the wall clock.
    #[must_use]
    pub fn with_clock(self, clock: fn() -> u64) -> Self {
        Self { clock, ..self }
    }
}
