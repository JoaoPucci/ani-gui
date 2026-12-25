//! Connection pool + typed repos for the SQLite metadata cache.
//!
//! The pool wraps the cache's own [`SqliteConnectionManager`]. On open, all
//! pending refinery migrations are applied (idempotent). Repos are free
//! functions that take `&SqlitePool` so they don't have to thread a
//! connection through the call site.
//!
//! ## TTL policy
//!
//! `meta_cache_get` returns `None` for entries past their TTL but does
//! not delete them: the next `meta_cache_put` overwrites one, and the
//! launch reclaim ([`crate::cache::reclaim`]) deletes the rest, except in
//! the families a reader takes past their lifetime. A reader that serves
//! a stale body has to mark its family that way in
//! [`crate::cache::families`], or the reclaim deletes what it serves.
//!
//! ## Threading
//!
//! Calls are synchronous. From async contexts, wrap in
//! `tokio::task::spawn_blocking` to avoid stalling the runtime.
//!
//! Each pool opens its connections on helper threads. Every pool shares
//! one set of them and retires no connections; see [`helper_threads`]
//! and [`builder`].

use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use r2d2::Pool;
use rusqlite::{params, OptionalExtension};
use scheduled_thread_pool::ScheduledThreadPool;

use crate::cache::schema::run_migrations;
use crate::cache::sqlite_manager::SqliteConnectionManager;
use crate::error::{AniError, Result};

/// Convenience type alias for the pool.
pub type SqlitePool = Pool<SqliteConnectionManager>;

/// The helper threads every pool runs its background work on.
///
/// Left to itself, r2d2 starts three threads for each pool, and they
/// outlive a dropped pool until its next scheduled cleanup, up to
/// 30 seconds later. A process that opens many pools, as the test binary
/// does, then holds thousands of idle threads, which on macOS reaches
/// the per-process thread limit. One shared set keeps the count at
/// three however many pools come and go.
///
/// The cleanup itself is turned off (see [`builder`]): on a shared set
/// it would outlive its pool and keep running for the life of the
/// process.
fn helper_threads() -> Arc<ScheduledThreadPool> {
    static HELPERS: OnceLock<Arc<ScheduledThreadPool>> = OnceLock::new();
    Arc::clone(HELPERS.get_or_init(|| {
        Arc::new(
            ScheduledThreadPool::builder()
                .num_threads(3)
                .thread_name_pattern("cache-helper-{}")
                .build(),
        )
    }))
}

/// A pool builder on the shared helpers, with no connection reaper.
///
/// r2d2 retires idle and old connections from a job it schedules every
/// 30 seconds whenever a pool has an idle timeout or a maximum lifetime.
/// Neither helps here: a local SQLite connection does not go stale, and
/// retiring the one connection of an in-memory pool would throw its
/// database away. Without them r2d2 schedules no reaper, so nothing a
/// pool leaves on the shared helpers outlives it.
fn builder() -> r2d2::Builder<SqliteConnectionManager> {
    Pool::builder()
        .thread_pool(helper_threads())
        .idle_timeout(None)
        .max_lifetime(None)
}

/// Open a pool against an on-disk SQLite database, creating the file if
/// it doesn't exist. Runs all pending migrations, and marks the
/// mappings earlier builds' plays stored (`played_marks`).
///
/// Both run under [`migration_lock`], so two backends opening the same
/// cache at once take turns rather than racing.
///
/// # Errors
/// - [`AniError::Cache`] when the pool can't be built, the lock can't
///   be taken, or migrations fail.
pub fn open_pool(path: &Path) -> Result<SqlitePool> {
    open_then(path, |_| ()).map(|(pool, ())| pool)
}

/// Open the pool, run the migrations, the played-marks pass and the
/// carry of re-keyed play rows (`play_rekey`) under the migration lock,
/// then `then` on the same connection, still under it.
fn open_then<T>(
    path: &Path,
    then: impl FnOnce(&mut rusqlite::Connection) -> T,
) -> Result<(SqlitePool, T)> {
    let manager = if write_ahead_holds(path) {
        SqliteConnectionManager::file(path).with_init(write_ahead)
    } else {
        SqliteConnectionManager::file(path)
    };
    let pool = builder()
        .max_size(4)
        .build(manager)
        .map_err(|_| AniError::Cache)?;
    let mut conn = pool.get().map_err(|_| AniError::Cache)?;
    let _turn = migration_lock(path)?;
    run_migrations(&mut conn)?;
    crate::cache::played_marks::mark_earlier_plays(&mut conn)?;
    // Carrying is an optimisation: a refusal leaves every row where it
    // is, for the reclaim, and the cache still opens.
    if let Err(e) = crate::cache::play_rekey::carry_play_rows(&mut conn) {
        tracing::warn!(error = ?e, "play row carry refused; nothing carried");
    }
    let out = then(&mut conn);
    drop(conn);
    Ok((pool, out))
}

/// Run a file connection in write-ahead-log mode, syncing at
/// checkpoints rather than at every commit.
///
/// In SQLite's default rollback journal a writer locks every reader out
/// while it holds its write, and each commit waits for the disk to
/// sync. A launch writes dozens of rows while Home reads dozens more:
/// on a slow disk each commit took 100-150 ms, the reads queued behind
/// them, and a read that waited past the busy timeout failed. With the
/// log, readers never wait on a writer, and a commit is a write to the
/// log. `synchronous = NORMAL` is safe there: a crash can lose the last
/// commits, never the file's integrity, and every row in the cache can
/// be fetched again.
///
/// The journal mode is the file's, kept across opens; asking for it on
/// every connection is a no-op once it is set. Asked only where the log
/// holds ([`write_ahead_holds`]).
fn write_ahead(conn: &mut rusqlite::Connection) -> rusqlite::Result<()> {
    let _kept: String = conn.query_row("PRAGMA journal_mode = WAL", [], |r| r.get(0))?;
    conn.execute_batch("PRAGMA synchronous = NORMAL")
}

/// Whether the cache at `path` can run in the write-ahead log, put in
/// it when it can; else it is put back in the rollback journal.
///
/// The log keeps its index in a shared-memory file beside the cache
/// (`-shm`), which SQLite maps and locks. The cache directory is
/// normally on a local disk, which can; a mount that cannot (some
/// network and FUSE file systems) lets SQLite take the log and then
/// refuses every write — every read too where the index cannot be
/// mapped — and the mode is kept in the file, so the cache would fail
/// to open on that launch and every later one. A write is
/// tried here once, before the pool opens. A busy cache — another
/// backend writing it — is one the log holds for. Any other refusal
/// puts the cache back in the rollback journal, from a connection in
/// exclusive locking mode, which keeps the log's index in its own
/// memory and so can read a cache left in the log on such a mount.
fn write_ahead_holds(path: &Path) -> bool {
    let tried = rusqlite::Connection::open(path).and_then(|conn| {
        let _mode: String = conn.query_row("PRAGMA journal_mode = WAL", [], |r| r.get(0))?;
        conn.execute_batch("BEGIN IMMEDIATE; COMMIT")
    });
    let refused = match tried {
        Ok(()) => return true,
        Err(rusqlite::Error::SqliteFailure(e, _))
            if matches!(
                e.code,
                rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
            ) =>
        {
            return true
        }
        Err(e) => e,
    };
    tracing::warn!(error = %refused, "the cache cannot run in the write-ahead log here; rollback journal");
    let back = rusqlite::Connection::open(path).and_then(|conn| {
        conn.execute_batch("PRAGMA locking_mode = EXCLUSIVE")?;
        let _mode: String = conn.query_row("PRAGMA journal_mode = DELETE", [], |r| r.get(0))?;
        conn.execute_batch("PRAGMA locking_mode = NORMAL")
    });
    if let Err(e) = back {
        tracing::warn!(error = %e, "the cache could not be put back in the rollback journal");
    }
    false
}

/// [`open_pool`] for the app's launch: once the cache is open, and
/// still under the migration lock, delete the rows no reader of this
/// build asks for ([`crate::cache::reclaim`]) and report them. A
/// reclaim SQLite refuses is logged and leaves every row: the cache
/// still opens.
///
/// # Errors
/// As [`open_pool`].
pub fn open_pool_reclaiming(
    path: &Path,
) -> Result<(SqlitePool, crate::cache::reclaim::ReclaimReport)> {
    open_then(path, |conn| {
        crate::cache::reclaim::reclaim(conn, &crate::cache::families::live()).unwrap_or_else(|e| {
            tracing::warn!(error = ?e, "cache reclaim refused; every row stays");
            crate::cache::reclaim::ReclaimReport::default()
        })
    })
}

/// The cross-process lock a cache's migrations run under, held until
/// the returned file is dropped — and released by the OS if the
/// process dies holding it.
///
/// Refinery reads which migrations a database has applied and then
/// applies the rest, with nothing ordering two runners in between: two
/// backends meeting a fresh cache both find nothing applied, and the
/// later one fails creating a table the earlier one just made. The
/// shell's single-instance lock keeps a second app from spawning a
/// backend, but it does not cover every backend: one run by hand opens
/// the cache of the app's own backend, or of a `pnpm dev` run on the
/// same profile.
///
/// A file of its own beside the database, rather than a lock on the
/// database file, which SQLite locks itself.
fn migration_lock(db: &Path) -> Result<std::fs::File> {
    let mut name = db.file_name().unwrap_or_default().to_os_string();
    name.push(".migrate-lock");
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(db.with_file_name(name))
        .map_err(|_| AniError::Cache)?;
    fs4::FileExt::lock(&file).map_err(|_| AniError::Cache)?;
    Ok(file)
}

/// Open a pool against an in-memory database: tests, and the scratch
/// database of the trusts' re-measure (`backend/examples/measure_trusts`)
/// that ends with its run. `:memory:` is per-connection in SQLite, so
/// the pool is forced to `max_size(1)` so the migration writes are
/// visible to subsequent reads.
///
/// # Errors
/// - [`AniError::Cache`] when the pool can't be built or migrations fail.
pub fn open_in_memory() -> Result<SqlitePool> {
    let manager = SqliteConnectionManager::memory();
    let pool = builder()
        .max_size(1)
        .build(manager)
        .map_err(|_| AniError::Cache)?;
    let mut conn = pool.get().map_err(|_| AniError::Cache)?;
    run_migrations(&mut conn)?;
    Ok(pool)
}

// --- meta_cache ----------------------------------------------------------

/// Fetch a meta_cache body if present and not expired.
///
/// # Errors
/// [`AniError::Cache`] on connection or query failure.
#[cfg_attr(test, track_caller)]
pub fn meta_cache_get(pool: &SqlitePool, key: &str) -> Result<Option<String>> {
    #[cfg(test)]
    super::families::check(key);
    let conn = pool.get().map_err(|_| AniError::Cache)?;
    let row: Option<(String, i64, i64)> = conn
        .query_row(
            "SELECT body, fetched_at, ttl_seconds FROM meta_cache WHERE key = ?1",
            params![key],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|_| AniError::Cache)?;
    Ok(row.and_then(|(body, fetched_at, ttl)| {
        // `>=` so `ttl_seconds == 0` means "immediately expired"; the
        // common interpretation of a zero TTL across HTTP and most
        // cache libs.
        if now_secs().saturating_sub(fetched_at) >= ttl {
            None
        } else {
            Some(body)
        }
    }))
}

/// When an unexpired meta_cache entry was written, in seconds since the
/// epoch.
///
/// # Errors
/// [`AniError::Cache`] on connection or query failure.
#[cfg_attr(test, track_caller)]
pub fn meta_cache_fetched_at(pool: &SqlitePool, key: &str) -> Result<Option<i64>> {
    #[cfg(test)]
    super::families::check(key);
    let conn = pool.get().map_err(|_| AniError::Cache)?;
    let row: Option<(i64, i64)> = conn
        .query_row(
            "SELECT fetched_at, ttl_seconds FROM meta_cache WHERE key = ?1",
            params![key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| AniError::Cache)?;
    Ok(row.and_then(|(fetched_at, ttl)| {
        (now_secs().saturating_sub(fetched_at) < ttl).then_some(fetched_at)
    }))
}

/// Insert or replace a meta_cache entry. `ttl_seconds` controls the
/// freshness window enforced by [`meta_cache_get`].
///
/// # Errors
/// [`AniError::Cache`] on write failure.
#[cfg_attr(test, track_caller)]
pub fn meta_cache_put(pool: &SqlitePool, key: &str, body: &str, ttl_seconds: u64) -> Result<()> {
    #[cfg(test)]
    super::families::check(key);
    #[cfg(test)]
    super::put_observer::saw(key);
    let conn = pool.get().map_err(|_| AniError::Cache)?;
    let ttl_i64 = i64::try_from(ttl_seconds).unwrap_or(i64::MAX);
    conn.execute(
        "INSERT OR REPLACE INTO meta_cache(key, body, fetched_at, ttl_seconds) \
         VALUES (?1, ?2, ?3, ?4)",
        params![key, body, now_secs(), ttl_i64],
    )
    .map_err(|_| AniError::Cache)?;
    Ok(())
}

/// A meta_cache row as stored, expired or not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MetaCacheRow {
    /// The cached body.
    pub body: String,
    /// When the row was written, in seconds since the epoch.
    pub fetched_at: u64,
    /// How long past `fetched_at` the row is served.
    pub ttl_seconds: u64,
}

/// Read a meta_cache row with its timestamps, whether or not it has
/// expired — for callers that rewrite a row's window in place.
///
/// # Errors
/// [`AniError::Cache`] on connection or query failure.
#[cfg_attr(test, track_caller)]
pub fn meta_cache_row(pool: &SqlitePool, key: &str) -> Result<Option<MetaCacheRow>> {
    #[cfg(test)]
    super::families::check(key);
    let conn = pool.get().map_err(|_| AniError::Cache)?;
    let row: Option<(String, i64, i64)> = conn
        .query_row(
            "SELECT body, fetched_at, ttl_seconds FROM meta_cache WHERE key = ?1",
            params![key],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|_| AniError::Cache)?;
    Ok(row.map(|(body, fetched_at, ttl)| MetaCacheRow {
        body,
        fetched_at: u64::try_from(fetched_at).unwrap_or(0),
        ttl_seconds: u64::try_from(ttl).unwrap_or(0),
    }))
}

/// Lower `seen`'s TTL to `ttl_seconds`, body and `fetched_at` kept.
/// Applies only while the stored row is still `seen` and only when it
/// shortens, so a row rewritten since it was read keeps its window.
/// Answers whether the row was shortened.
///
/// # Errors
/// [`AniError::Cache`] on write failure.
#[cfg_attr(test, track_caller)]
pub fn meta_cache_shorten(
    pool: &SqlitePool,
    key: &str,
    seen: &MetaCacheRow,
    ttl_seconds: u64,
) -> Result<bool> {
    #[cfg(test)]
    super::families::check(key);
    let conn = pool.get().map_err(|_| AniError::Cache)?;
    let as_i64 = |v: u64| i64::try_from(v).unwrap_or(i64::MAX);
    let changed = conn
        .execute(
            "UPDATE meta_cache SET ttl_seconds = ?1 \
         WHERE key = ?2 AND body = ?3 AND fetched_at = ?4 AND ttl_seconds = ?5 \
         AND ?1 < ttl_seconds",
            params![
                as_i64(ttl_seconds),
                key,
                seen.body,
                as_i64(seen.fetched_at),
                as_i64(seen.ttl_seconds)
            ],
        )
        .map_err(|_| AniError::Cache)?;
    Ok(changed == 1)
}

/// Replace `seen`'s body with `body`, `fetched_at` and the TTL kept —
/// the row's window is its own write's, not this one's. Applies only
/// while the stored row is still `seen`. Answers whether it applied.
///
/// # Errors
/// [`AniError::Cache`] on write failure.
#[cfg_attr(test, track_caller)]
pub fn meta_cache_rebody(
    pool: &SqlitePool,
    key: &str,
    seen: &MetaCacheRow,
    body: &str,
) -> Result<bool> {
    #[cfg(test)]
    super::families::check(key);
    let conn = pool.get().map_err(|_| AniError::Cache)?;
    let as_i64 = |v: u64| i64::try_from(v).unwrap_or(i64::MAX);
    let changed = conn
        .execute(
            "UPDATE meta_cache SET body = ?1 \
             WHERE key = ?2 AND body = ?3 AND fetched_at = ?4 AND ttl_seconds = ?5",
            params![
                body,
                key,
                seen.body,
                as_i64(seen.fetched_at),
                as_i64(seen.ttl_seconds)
            ],
        )
        .map_err(|_| AniError::Cache)?;
    Ok(changed == 1)
}

/// Delete every meta_cache entry. Used by tests and a future "clear cache"
/// menu item.
///
/// # Errors
/// [`AniError::Cache`] on write failure.
pub fn meta_cache_clear(pool: &SqlitePool) -> Result<()> {
    let conn = pool.get().map_err(|_| AniError::Cache)?;
    conn.execute("DELETE FROM meta_cache", [])
        .map_err(|_| AniError::Cache)?;
    Ok(())
}

/// Delete a single meta_cache entry. Used by feedback eviction (a
/// cached play resolution that the player just failed to load — drop
/// it so the next attempt re-fetches from upstream).
///
/// # Errors
/// [`AniError::Cache`] on write failure.
pub fn meta_cache_delete(pool: &SqlitePool, key: &str) -> Result<()> {
    #[cfg(test)]
    super::put_observer::saw_drop(key);
    let conn = pool.get().map_err(|_| AniError::Cache)?;
    conn.execute("DELETE FROM meta_cache WHERE key = ?1", params![key])
        .map_err(|_| AniError::Cache)?;
    Ok(())
}

/// A SQL LIKE pattern matching every key under `prefix`. The literal
/// `%` and `_` chars in the prefix are escaped so a key prefix like
/// `play:v2:` doesn't accidentally match other underscore patterns;
/// queries pass `ESCAPE '\\'` to mark them.
fn like_prefix(prefix: &str) -> String {
    let escaped = prefix
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("{escaped}%")
}

/// Every (key, body) pair under `prefix`, expired or not.
///
/// # Errors
/// [`AniError::Cache`] on connection or query failure.
pub fn meta_cache_entries_prefix(pool: &SqlitePool, prefix: &str) -> Result<Vec<(String, String)>> {
    let conn = pool.get().map_err(|_| AniError::Cache)?;
    let mut stmt = conn
        .prepare("SELECT key, body FROM meta_cache WHERE key LIKE ?1 ESCAPE '\\'")
        .map_err(|_| AniError::Cache)?;
    let entries = stmt
        .query_map(params![like_prefix(prefix)], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|_| AniError::Cache)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|_| AniError::Cache)?;
    Ok(entries)
}

/// Every row under `prefix` with its timestamps, expired or not: what
/// a reader asking how the rows will read later starts from
/// ([`super::as_of`]).
///
/// # Errors
/// [`AniError::Cache`] on connection or query failure.
pub fn meta_cache_rows_prefix(
    pool: &SqlitePool,
    prefix: &str,
) -> Result<Vec<(String, MetaCacheRow)>> {
    let conn = pool.get().map_err(|_| AniError::Cache)?;
    let mut stmt = conn
        .prepare(
            "SELECT key, body, fetched_at, ttl_seconds FROM meta_cache \
             WHERE key LIKE ?1 ESCAPE '\\'",
        )
        .map_err(|_| AniError::Cache)?;
    let rows = stmt
        .query_map(params![like_prefix(prefix)], |r| {
            Ok((
                r.get::<_, String>(0)?,
                MetaCacheRow {
                    body: r.get(1)?,
                    fetched_at: u64::try_from(r.get::<_, i64>(2)?).unwrap_or(0),
                    ttl_seconds: u64::try_from(r.get::<_, i64>(3)?).unwrap_or(0),
                },
            ))
        })
        .map_err(|_| AniError::Cache)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|_| AniError::Cache)?;
    Ok(rows)
}

/// Delete every meta_cache entry under `prefix`, expired or not.
///
/// # Errors
/// [`AniError::Cache`] on write failure.
pub fn meta_cache_delete_prefix(pool: &SqlitePool, prefix: &str) -> Result<()> {
    let conn = pool.get().map_err(|_| AniError::Cache)?;
    conn.execute(
        "DELETE FROM meta_cache WHERE key LIKE ?1 ESCAPE '\\'",
        params![like_prefix(prefix)],
    )
    .map_err(|_| AniError::Cache)?;
    Ok(())
}

/// Delete every row under each of `prefixes`, in one transaction: all
/// of them, or none.
///
/// # Errors
/// [`AniError::Cache`] on connection, query or commit failure, which
/// leaves every row.
pub fn meta_cache_delete_prefixes(pool: &SqlitePool, prefixes: &[&str]) -> Result<()> {
    let mut conn = pool.get().map_err(|_| AniError::Cache)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| AniError::Cache)?;
    for prefix in prefixes {
        tx.execute(
            "DELETE FROM meta_cache WHERE key LIKE ?1 ESCAPE '\\'",
            params![like_prefix(prefix)],
        )
        .map_err(|_| AniError::Cache)?;
    }
    tx.commit().map_err(|_| AniError::Cache)
}

/// List every (key, body) pair under `prefix`, dropping expired rows.
/// Used by the watched-at endpoint to return the full per-show stamp
/// map in one query rather than N round-trips.
///
/// # Errors
/// [`AniError::Cache`] on connection or query failure.
pub fn meta_cache_list_prefix(pool: &SqlitePool, prefix: &str) -> Result<Vec<(String, String)>> {
    let conn = pool.get().map_err(|_| AniError::Cache)?;
    let pattern = like_prefix(prefix);
    let mut stmt = conn
        .prepare(
            "SELECT key, body, fetched_at, ttl_seconds FROM meta_cache \
             WHERE key LIKE ?1 ESCAPE '\\'",
        )
        .map_err(|_| AniError::Cache)?;
    let rows = stmt
        .query_map(params![pattern], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
            ))
        })
        .map_err(|_| AniError::Cache)?;
    let now = now_secs();
    let mut out = Vec::new();
    for row in rows {
        let (key, body, fetched_at, ttl) = row.map_err(|_| AniError::Cache)?;
        if now.saturating_sub(fetched_at) < ttl {
            out.push((key, body));
        }
    }
    Ok(out)
}

// --- title_match ---------------------------------------------------------

/// One row of the title_match table: a normalized user query string
/// resolved to one or both metadata-source ids.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TitleMatch {
    /// Lowercased + whitespace-collapsed user query.
    pub query_norm: String,
    /// Kitsu anime id (string in JSON:API).
    pub kitsu_id: Option<String>,
    /// AniList anime id (integer in GraphQL).
    pub anilist_id: Option<i64>,
    /// Unix epoch seconds the entry was last refreshed.
    pub fetched_at: i64,
}

/// Fetch a title_match row by normalized query.
///
/// # Errors
/// [`AniError::Cache`] on query failure.
pub fn title_match_get(pool: &SqlitePool, query_norm: &str) -> Result<Option<TitleMatch>> {
    let conn = pool.get().map_err(|_| AniError::Cache)?;
    conn.query_row(
        "SELECT query_norm, kitsu_id, anilist_id, fetched_at FROM title_match WHERE query_norm = ?1",
        params![query_norm],
        |r| {
            Ok(TitleMatch {
                query_norm: r.get(0)?,
                kitsu_id: r.get(1)?,
                anilist_id: r.get(2)?,
                fetched_at: r.get(3)?,
            })
        },
    )
    .optional()
    .map_err(|_| AniError::Cache)
}

/// Insert or replace a title_match row.
///
/// # Errors
/// [`AniError::Cache`] on write failure.
pub fn title_match_put(
    pool: &SqlitePool,
    query_norm: &str,
    kitsu_id: Option<&str>,
    anilist_id: Option<i64>,
) -> Result<()> {
    let conn = pool.get().map_err(|_| AniError::Cache)?;
    conn.execute(
        "INSERT OR REPLACE INTO title_match(query_norm, kitsu_id, anilist_id, fetched_at) \
         VALUES (?1, ?2, ?3, ?4)",
        params![query_norm, kitsu_id, anilist_id, now_secs()],
    )
    .map_err(|_| AniError::Cache)?;
    Ok(())
}

// --- helpers -------------------------------------------------------------

pub(super) fn now_secs() -> i64 {
    i64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
    )
    .unwrap_or(0)
}

#[cfg(test)]
#[path = "db_test.rs"]
mod tests;
