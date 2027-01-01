//! "Clear metadata cache" on the cache file itself, which runs in the
//! write-ahead log: the clear commits to the log, and a pool opened
//! afterwards on the same file, while the first one is still open,
//! reads the cleared rows as gone and the kept ones as there. So does
//! a plain connection once both pools are closed.

use super::super::db::{meta_cache_get, meta_cache_put, open_pool};
use super::super::families;
use super::clear_fetched;

const DAY: u64 = 86_400;

fn journal_mode_of(path: &std::path::Path) -> String {
    rusqlite::Connection::open(path)
        .expect("a connection")
        .query_row("PRAGMA journal_mode", [], |r| r.get(0))
        .expect("journal mode")
}

#[test]
fn a_clear_on_the_cache_file_reads_as_cleared_from_a_pool_opened_after_it() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("metadata.db");
    let pool = open_pool(&path).expect("a fresh cache opens");
    assert_eq!(journal_mode_of(&path), "wal", "the file runs in the log");
    let fetched = format!("{}42", families::KITSU_ANIME);
    let watched = format!("{}42", families::WATCHED_AT);
    meta_cache_put(&pool, &fetched, "body", DAY).expect("a fetched row");
    meta_cache_put(&pool, &watched, "1700000000", DAY).expect("a kept row");

    clear_fetched(&pool).expect("the clear");
    let log = std::fs::metadata(path.with_file_name("metadata.db-wal")).map_or(0, |m| m.len());
    assert!(log > 0, "the clear is not in the log");

    let fresh = open_pool(&path).expect("the same file opens again");
    assert_eq!(
        meta_cache_get(&fresh, &fetched).expect("read"),
        None,
        "a pool opened after the clear still read a cleared row"
    );
    assert_eq!(
        meta_cache_get(&fresh, &watched).expect("read").as_deref(),
        Some("1700000000"),
        "the clear took a row it keeps"
    );

    drop(fresh);
    drop(pool);
    let rows: i64 = rusqlite::Connection::open(&path)
        .expect("a connection")
        .query_row("SELECT count(*) FROM meta_cache", [], |r| r.get(0))
        .expect("count");
    assert_eq!(
        rows, 1,
        "the file holds the kept row alone once the pools close"
    );
}
