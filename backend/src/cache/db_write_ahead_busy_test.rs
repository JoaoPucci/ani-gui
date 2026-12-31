//! A cache another backend is writing when this one opens it: the
//! write tried before the pool opens is refused as busy, and a busy
//! cache is one the log holds for ([`super::super::write_ahead_holds`]).
//! It is left in the log, not put back in the rollback journal: the
//! probe's answer is what pins that, as a refused switch back to the
//! journal would leave the mode as it was anyway. The probe's own
//! connection waits out its busy timeout first, so this test takes
//! that long, and so does a real open of a cache another backend is
//! writing.

use super::super::write_ahead_holds;

fn journal_mode_of(path: &std::path::Path) -> String {
    rusqlite::Connection::open(path)
        .expect("a connection")
        .query_row("PRAGMA journal_mode", [], |r| r.get(0))
        .expect("journal mode")
}

#[test]
fn a_cache_another_connection_holds_an_exclusive_write_on_is_one_the_log_holds_for() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("metadata.db");
    let pool = super::open_pool(&path).expect("a fresh cache opens");
    drop(pool);
    assert_eq!(journal_mode_of(&path), "wal");
    let writer = rusqlite::Connection::open(&path).expect("another connection");
    writer
        .execute_batch(
            "BEGIN EXCLUSIVE; \
             INSERT OR REPLACE INTO meta_cache(key, body, fetched_at, ttl_seconds) \
             VALUES ('other', 'body', 0, 0);",
        )
        .expect("a write held open");

    assert!(
        write_ahead_holds(&path),
        "a busy cache was read as one the log cannot hold for"
    );

    writer.execute_batch("ROLLBACK").expect("rollback");
}
