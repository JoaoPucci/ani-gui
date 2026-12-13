//! The dub self-check of a play (section 5.4): counted once its
//! playback has started, run when the sampler takes it, and what the
//! player is told of it.
//!
//! A play the video sources answer with an unchecked dub from a
//! trusted source, a file no watched play has counted yet
//! ([`told_sampled`]), tells its page a check may run (`dub_check` on
//! the session's answer), and waits, nobody waiting on it, until the
//! proxy serves media for that session: the player has started on it.
//! Only then is the file marked counted and the play counted
//! ([`crate::sources::dub::install::counted`]), so a session the app
//! prepares ahead (the next episode, a page's warm) that nobody plays
//! moves no count and leaves the file to its watched play, a file is
//! counted once while its mark lasts (thirty days, and "Clear cache"
//! removes it), and media served for another session starts nothing.
//! A play the sampler does not take tells nothing, unless its source
//! has come under the full check since the play was answered (caught,
//! or its record unreadable). For one it takes, and for every such
//! play, [`SETTLE`] later, past the first segments a starting player asks
//! for, the full check runs
//! ([`crate::sources::dub::Sample::check`]): the same source's
//! sub is asked as a play the app prepares, behind every request a
//! viewer waits on, and the file's playlists and segments are read at
//! the background's turn. A session that ends, or is not played within
//! [`START_WAIT`], runs no check.
//!
//! What it found is kept in the install's record
//! ([`crate::sources::dub::install`]): a hit puts the source under the
//! full check on this install. The page asks what the check found by
//! the session ([`told`]): still checking, nothing to tell, or the dub
//! caught as the original audio. Nothing tells the page which source,
//! check or site.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use serde::Serialize;

use crate::app::AppState;
use crate::commands::session::CreateSessionResponse;
use crate::proxy::{SessionId, SessionTable};
use crate::sources::dub::install::{self, Count, Found};
use crate::sources::dub::Sample;

/// How long a sampled play's session may wait to be played before its
/// check is dropped: as long as a session lives.
pub const START_WAIT: Duration = crate::proxy::token::DEFAULT_SESSION_TTL;

/// How often a check waiting on its session looks whether the session
/// is still there, when no media is served to wake it.
pub const LOOK_AGAIN: Duration = Duration::from_secs(60);

/// How long after the player's first media the check starts: past the
/// master, its playlist and the first segments a starting player asks
/// for.
pub const SETTLE: Duration = Duration::from_secs(3);

/// How long the page's ask waits for a check still running before it
/// is answered that it is.
pub const ANSWER_WAIT: Duration = Duration::from_secs(20);

/// How many sessions' checks are remembered for their pages: the
/// oldest is forgotten past it, and reads as nothing to tell.
pub const KEPT: usize = 32;

/// Where a session's dub check stands, as its page is told.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DubCheckState {
    /// The check has not finished.
    Checking,
    /// Nothing to tell: the dub is one, the check could not say, or no
    /// check runs for the session.
    Clean,
    /// The dub played is the original audio.
    Caught,
}

/// What `/api/play/dub-check` answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct DubCheck {
    /// Where the session's check stands.
    pub state: DubCheckState,
}

/// `answer`, a play's session, telling its page whether a dub check
/// may run for it: one may when the play handed back an unchecked dub
/// no watched play has counted, whose wait starts here.
pub(crate) fn told_sampled(
    state: &Arc<AppState>,
    answer: CreateSessionResponse,
    sample: Option<Sample>,
) -> CreateSessionResponse {
    let Some(sample) = sample else {
        return answer;
    };
    let Ok(session) = SessionId::parse(&answer.session_id) else {
        return answer;
    };
    let tx = book(&state.state_dir, |book| book.open(session));
    tokio::spawn(run(Arc::clone(state), sample, session, tx));
    CreateSessionResponse {
        dub_check: true,
        ..answer
    }
}

/// Where the dub check of `session`, a session of `state`, stands,
/// waiting up to `wait` while it is still checking. A session no check
/// runs for, or one forgotten, has nothing to tell.
pub(crate) async fn told(state: &AppState, session: &SessionId, wait: Duration) -> DubCheckState {
    let Some(mut rx) = book(&state.state_dir, |book| book.get(session)) else {
        return DubCheckState::Clean;
    };
    let finished = rx.wait_for(|state| *state != DubCheckState::Checking);
    let told = match tokio::time::timeout(wait, finished).await {
        Ok(Ok(state)) => *state,
        // The check ended without telling: nothing to tell.
        Ok(Err(_)) => DubCheckState::Clean,
        Err(_) => DubCheckState::Checking,
    };
    told
}

/// The check of `sample`, played in `session`: once the proxy serves
/// the session's media, and [`SETTLE`] later; told through `tx`. A
/// play whose source has come under the full check since it was
/// answered, read before its count or when the count is refused, has
/// its file checked whatever the sampler says, and is not counted: none
/// of the source's plays counts.
async fn run(
    state: Arc<AppState>,
    sample: Sample,
    session: SessionId,
    tx: tokio::sync::watch::Sender<DubCheckState>,
) {
    let id = sample.source.descriptor().id;
    let dir = state.state_dir.clone();
    let told = if !started(&state.sessions, &session).await {
        DubCheckState::Clean
    } else if install::under_full_check_in_turn(dir.clone(), id)
        .await
        .is_some()
    {
        tokio::time::sleep(SETTLE).await;
        state_of(&checked(&state, &sample).await)
    } else {
        match after_count(counted_now(&state, &sample).await) {
            Next::Sample => {
                tokio::time::sleep(SETTLE).await;
                let found = checked(&state, &sample).await;
                let told = state_of(&found);
                install::recorded(dir, id, found).await;
                told
            }
            Next::Check => {
                tokio::time::sleep(SETTLE).await;
                state_of(&checked(&state, &sample).await)
            }
            Next::Tell => DubCheckState::Clean,
        }
    };
    let _ = tx.send(told);
}

/// The full check of `sample`'s file, now.
async fn checked(state: &AppState, sample: &Sample) -> Found {
    sample
        .check(&state.cache_pool, crate::sources::facts::now())
        .await
}

/// Count `sample`'s play when its file was never counted, and say what
/// the count came to; `None` when the file was counted before. A file
/// first played unchecked in a play nobody watched is counted on its
/// first play watched, and not again while its mark lasts
/// ([`crate::sources::dub::kept::KEPT_SECS`], and "Clear cache" removes
/// it). A count the record could not keep takes the mark off again, so
/// the file's next play is counted.
async fn counted_now(state: &AppState, sample: &Sample) -> Option<Count> {
    let (pool, marking) = (state.cache_pool.clone(), sample.clone());
    let first = tokio::task::spawn_blocking(move || marking.first_counted(&pool))
        .await
        .unwrap_or(false);
    if !first {
        return None;
    }
    let id = sample.source.descriptor().id;
    let counted = install::counted(state.state_dir.clone(), id).await;
    if counted == Count::NotKept {
        let (pool, marked) = (state.cache_pool.clone(), sample.clone());
        let _ = tokio::task::spawn_blocking(move || marked.uncount(&pool)).await;
    }
    Some(counted)
}

/// What the check of a play does once its count came to `count`
/// (`None`: the file was counted before).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Next {
    /// The sampler took it: the full check, and what it finds recorded.
    Sample,
    /// The full check, recorded nowhere but on the file.
    Check,
    /// Nothing to check: nothing to tell.
    Tell,
}

/// [`Next`], for a count that came to `count`.
const fn after_count(count: Option<Count>) -> Next {
    match count {
        Some(Count::Kept(true)) => Next::Sample,
        Some(Count::UnderFullCheck) => Next::Check,
        Some(Count::Kept(false) | Count::NotKept) | None => Next::Tell,
    }
}

/// Whether the proxy serves media for `session` while it lives, within
/// [`START_WAIT`]: a player started on it.
async fn started(sessions: &SessionTable, session: &SessionId) -> bool {
    let deadline = tokio::time::Instant::now() + START_WAIT;
    loop {
        let noted = sessions.media_noted().notified();
        tokio::pin!(noted);
        noted.as_mut().enable();
        if sessions.media_served(session) {
            return true;
        }
        let now = tokio::time::Instant::now();
        if now >= deadline || sessions.get(session).is_none() {
            return false;
        }
        let _ = tokio::time::timeout_at(deadline.min(now + LOOK_AGAIN), noted).await;
    }
}

/// What the page is told of a check that found `found`.
const fn state_of(found: &Found) -> DubCheckState {
    match found {
        Found::Hit(_) => DubCheckState::Caught,
        Found::Clean | Found::Unknown => DubCheckState::Clean,
    }
}

/// `read` of the book of every session's check on this run, for the
/// app whose state directory is `state_dir`: one app in a process, and
/// one book apiece for the apps tests run side by side, so that none
/// forgets another's checks.
fn book<T>(state_dir: &std::path::Path, read: impl FnOnce(&mut Book) -> T) -> T {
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
struct Book {
    open: VecDeque<(SessionId, tokio::sync::watch::Receiver<DubCheckState>)>,
}

impl Book {
    /// Open `session`'s check, still checking, forgetting the oldest
    /// past [`KEPT`]; the sender the check tells its finding through.
    fn open(&mut self, session: SessionId) -> tokio::sync::watch::Sender<DubCheckState> {
        let (tx, rx) = tokio::sync::watch::channel(DubCheckState::Checking);
        self.open.push_back((session, rx));
        while self.open.len() > KEPT {
            self.open.pop_front();
        }
        tx
    }

    /// Where `session`'s check stands, while it is remembered.
    fn get(&self, session: &SessionId) -> Option<tokio::sync::watch::Receiver<DubCheckState>> {
        self.open
            .iter()
            .find(|(id, _)| id == session)
            .map(|(_, rx)| rx.clone())
    }
}

#[cfg(test)]
#[path = "play_sources_dub_check_test.rs"]
mod tests;
