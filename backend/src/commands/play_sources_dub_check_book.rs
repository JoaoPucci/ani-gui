//! The book of every session's dub check on this run: what a page
//! asks about its session's check is read here
//! ([`super::told`]), and a sampled play opens its entry
//! ([`super::told_sampled`]).

use std::collections::{HashMap, VecDeque};
use std::sync::{LazyLock, Mutex};

use super::{DubCheckState, KEPT};
use crate::proxy::SessionId;

/// `read` of the book of every session's check on this run, for the
/// app whose state directory is `state_dir`: one app in a process, and
/// one book apiece for the apps tests run side by side, so that none
/// forgets another's checks.
pub(super) fn book<T>(state_dir: &std::path::Path, read: impl FnOnce(&mut Book) -> T) -> T {
    static BOOKS: LazyLock<Mutex<HashMap<std::path::PathBuf, Book>>> =
        LazyLock::new(Mutex::default);
    let mut books = BOOKS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    read(books.entry(state_dir.to_path_buf()).or_default())
}

/// The sessions whose checks their pages may ask about, the newest
/// last, each with where its check stands.
#[derive(Default)]
pub(super) struct Book {
    open: VecDeque<(SessionId, tokio::sync::watch::Receiver<DubCheckState>)>,
}

impl Book {
    /// Open `session`'s check, still checking, forgetting the oldest
    /// past [`KEPT`]; the sender the check tells its finding through.
    pub(super) fn open(&mut self, session: SessionId) -> tokio::sync::watch::Sender<DubCheckState> {
        let (tx, rx) = tokio::sync::watch::channel(DubCheckState::Checking);
        self.open.push_back((session, rx));
        while self.open.len() > KEPT {
            self.open.pop_front();
        }
        tx
    }

    /// Where `session`'s check stands, while it is remembered.
    pub(super) fn get(
        &self,
        session: &SessionId,
    ) -> Option<tokio::sync::watch::Receiver<DubCheckState>> {
        self.open
            .iter()
            .find(|(id, _)| id == session)
            .map(|(_, rx)| rx.clone())
    }
}
