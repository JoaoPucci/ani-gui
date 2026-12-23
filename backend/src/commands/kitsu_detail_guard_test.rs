//! A detail read's verdict and its row are written one Kitsu id at a
//! time, not under the history's guard. Every detail read of every show
//! takes that guard first, and Home's Continue strip reads dozens of
//! details at once: with the guard held across each row's write, every
//! read queued behind whichever row was being written, and on a slow
//! disk a write waits on the database for seconds.
//!
//! Each test holds one read of show 12 at the point it writes, from
//! inside the write itself, and asks whether a read of show 13, already
//! kept, answers meanwhile.

use std::sync::{mpsc, Mutex};
use std::time::Duration;

use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::tests::state_with_kitsu_at;
use super::*;
use crate::commands::kitsu_gone;

const DETAIL: &[u8] = include_bytes!("../../../tests/fixtures/kitsu/anime_one_piece_detail.json");

/// How long the read of the kept show has. It is a cache hit, which
/// answers in milliseconds; a read queued behind the held write would
/// wait for as long as the test holds it.
const BOUND: Duration = Duration::from_secs(3);

/// A state whose Kitsu serves shows 12 and 13, both read once so both
/// are kept.
fn state_keeping_12_and_13() -> (crate::scratch::Scratch<AppState>, MockServer) {
    let rt = runtime();
    let server = rt.block_on(async {
        let server = MockServer::start().await;
        for id in ["12", "13"] {
            Mock::given(method("GET"))
                .and(path(format!("/anime/{id}")))
                .respond_with(
                    ResponseTemplate::new(200)
                        .insert_header("content-type", "application/vnd.api+json")
                        .set_body_bytes(
                            String::from_utf8_lossy(DETAIL)
                                .replace("\"12\"", &format!("\"{id}\""))
                                .into_bytes(),
                        ),
                )
                .mount(&server)
                .await;
        }
        server
    });
    let state = state_with_kitsu_at(&server.uri());
    for id in ["12", "13"] {
        rt.block_on(kitsu_anime_detail(&state, id))
            .expect("the show is read and kept");
    }
    (state, server)
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("a runtime")
}

/// Run `writer` on a thread of its own, handing it the point to hold
/// at; once it is held there, read the kept show 13 on another thread
/// and answer whether that read came back, and in time. The writer is
/// let go either way before this returns.
fn read_answers_while<W>(state: &AppState, writer: W) -> bool
where
    W: FnOnce(&(dyn Fn() + Sync)) + Send,
{
    let (held_tx, held_rx) = mpsc::channel();
    let (go_tx, go_rx) = mpsc::channel::<()>();
    let go_rx = Mutex::new(go_rx);
    let held_tx = Mutex::new(held_tx);
    std::thread::scope(|s| {
        s.spawn(|| {
            writer(&|| {
                held_tx.lock().expect("sender").send(()).ok();
                go_rx.lock().expect("receiver").recv().ok();
            });
        });
        held_rx.recv().expect("the writer reached its hold");
        let (answer_tx, answer_rx) = mpsc::channel();
        s.spawn(move || {
            let answer = runtime().block_on(kitsu_anime_detail(state, "13"));
            answer_tx.send(answer.is_ok()).ok();
        });
        let answered = answer_rx.recv_timeout(BOUND).unwrap_or(false);
        go_tx.send(()).ok();
        answered
    })
}

#[test]
fn a_read_answers_while_another_reads_row_is_being_written() {
    let (state, _server) = state_keeping_12_and_13();
    let answered = read_answers_while(&state, |hold| {
        let fetched = kitsu_gone::note_fetched(&state, "12");
        kitsu_gone::publish_served(&state, "12", fetched, hold).expect("published");
    });
    assert!(
        answered,
        "a read of a kept show waited for another show's row to be written"
    );
}

#[test]
fn a_read_answers_while_another_reads_kept_row_is_being_read() {
    let (state, _server) = state_keeping_12_and_13();
    let answered = read_answers_while(&state, |hold| {
        let key = anime_detail_key("12");
        let kept = kitsu_gone::served_from_cache(&state, "12", &key, |body| {
            hold();
            serde_json::from_str::<KitsuAnimeRef>(body).ok()
        })
        .expect("read");
        assert!(kept.is_some(), "12 is kept");
    });
    assert!(
        answered,
        "a read of a kept show waited for another show's kept row to be read"
    );
}

#[test]
fn a_read_answers_while_a_seeded_row_is_being_written() {
    let (state, _server) = state_keeping_12_and_13();
    let answered = read_answers_while(&state, |hold| {
        kitsu_gone::served_now_then(&state, "12", hold, |_| {}).expect("seeded");
    });
    assert!(
        answered,
        "a read of a kept show waited for another show's seeded row to be written"
    );
}

/// What the guard used to give and the id's own turn still does: a
/// read answered gone while the id's row is being written waits for
/// the write, so the row and the mark that says the id is gone are
/// never kept together.
#[test]
fn a_gone_answer_for_the_id_being_written_waits_for_the_write() {
    let (owned, _server) = state_keeping_12_and_13();
    let state: &AppState = &owned;
    let key = anime_detail_key("12");
    let row = meta_cache_get(&state.cache_pool, &key)
        .expect("read")
        .expect("12 is kept");
    // Kitsu served the write's read; the failing read began after it,
    // so it is newer and its 404 marks the id gone — once the write is
    // down.
    let fetched = kitsu_gone::note_fetched(state, "12");
    let begun = crate::history::guard::epoch(&state.history_path);
    let (held_tx, held_rx) = mpsc::channel();
    let (go_tx, go_rx) = mpsc::channel::<()>();
    std::thread::scope(|s| {
        let writing = key.clone();
        s.spawn(move || {
            kitsu_gone::publish_served(state, "12", fetched, || {
                held_tx.send(()).ok();
                go_rx.recv().ok();
                meta_cache_put(&state.cache_pool, &writing, &row, 3600).expect("row written");
            })
            .expect("published");
        });
        held_rx.recv().expect("the write began");
        let (marked_tx, marked_rx) = mpsc::channel();
        s.spawn(move || {
            kitsu_gone::note_failure(state, begun, "12", &AniError::Upstream { status: 404 });
            marked_tx.send(()).ok();
        });
        // Long enough for a failure that does not wait to have landed.
        let landed_early = marked_rx.recv_timeout(Duration::from_millis(300)).is_ok();
        go_tx.send(()).ok();
        assert!(!landed_early, "the gone answer landed inside the write");
    });
    assert!(
        kitsu_gone::is_gone(state, "12").expect("read"),
        "the newer gone answer stands"
    );
    assert_eq!(
        meta_cache_get(&state.cache_pool, &key).expect("read"),
        None,
        "the row went with the mark"
    );
}
