//! Writers of one history file take turns.

use super::*;

fn entry(id: String) -> HistoryEntry {
    HistoryEntry {
        ep_no: "1".into(),
        id,
        title: "T".into(),
        watched_at: None,
        kitsu_id: None,
        own_number: false,
    }
}

/// Every write of the history reads the file, changes it and writes it
/// back. Two at once would each write back what they read, and the
/// later one would lose the earlier one's row — or bring back a row a
/// removal in between had taken out.
#[test]
fn concurrent_writes_lose_no_row() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let path = tmp.path().join("history");
    let writers: Vec<_> = (0..8)
        .map(|writer| {
            let path = path.clone();
            std::thread::spawn(move || {
                for n in 0..25 {
                    upsert_and_write(&path, entry(format!("show-{writer}-{n}"))).expect("write");
                }
            })
        })
        .collect();
    for writer in writers {
        writer.join().expect("writer");
    }
    assert_eq!(read_all(&path).expect("rows").len(), 200);
}

/// A wait on the guard holds up only the work that waits. Every async
/// route that reads or writes history takes it, the backend's other
/// lanes — the stream proxy a playing video reads through among them —
/// share the same runtime, and a machine with few cores has few
/// workers: a waiter parked on one of them took it from all of that.
/// On a runtime of one worker, other work still runs while a task
/// waits on the guard.
#[test]
fn a_wait_on_the_guard_leaves_the_runtime_free() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let path = tmp.path().join("history");
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .expect("a runtime");
    let (taken_tx, taken_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let holder = {
        let path = path.clone();
        std::thread::spawn(move || {
            guard::hold(&path, |_| {
                taken_tx.send(()).ok();
                release_rx.recv().ok();
            });
        })
    };
    taken_rx.recv().expect("the guard is held");
    let watch = crate::held::queue(path.display().to_string());
    let waiter = {
        let path = path.clone();
        runtime.spawn(async move { guard::epoch(&path) })
    };
    watch.joined_blocking(|| waiter.is_finished());
    // Answered on a channel the test waits on with a clock of its own:
    // the runtime's timers are driven by its worker too.
    let (ran_tx, ran_rx) = std::sync::mpsc::channel();
    runtime.spawn(async move { ran_tx.send(()).ok() });
    let ran = ran_rx
        .recv_timeout(std::time::Duration::from_secs(3))
        .is_ok();
    release_tx.send(()).ok();
    holder.join().expect("holder");
    runtime
        .block_on(waiter)
        .expect("the waiter takes the guard once it is let go");
    assert!(
        ran,
        "a task waiting on the guard held the runtime's only worker"
    );
}

/// Writers of one history take turns; a history of its own is not in
/// their way. Each history the process holds has a lock of its own, so
/// a hold on one file, waiting on the disk to sync its write, holds up
/// no work on another — the test binary's states each keep a history
/// of their own, and one lock for all of them queued every test that
/// asks its history anything behind every other test's writes.
#[test]
fn a_hold_on_one_history_leaves_another_history_free() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let (held_path, free_path) = (tmp.path().join("held"), tmp.path().join("free"));
    let (taken_tx, taken_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let holder = std::thread::spawn(move || {
        guard::hold(&held_path, |_| {
            taken_tx.send(()).ok();
            release_rx.recv().ok();
        });
    });
    taken_rx.recv().expect("the first history is held");
    let watch = crate::held::queue(free_path.display().to_string());
    let other = {
        let free_path = free_path.clone();
        std::thread::spawn(move || guard::epoch(&free_path))
    };
    // The other history's hold either ends, or finds its lock taken
    // and says so just before it waits: one of the two always comes.
    let waited = loop {
        if other.is_finished() {
            break false;
        }
        if watch.has_joined() {
            break true;
        }
        std::thread::yield_now();
    };
    release_tx.send(()).ok();
    holder.join().expect("holder");
    other.join().expect("the other history's hold");
    assert!(!waited, "a hold on another history waited for the one held");
}
