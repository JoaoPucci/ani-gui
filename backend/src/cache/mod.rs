//! SQLite metadata cache + on-disk image cache.
//!
//! Schema is embedded via `refinery` migrations; the connection pool is
//! r2d2 over the cache's own manager (`sqlite_manager`). Cache reads
//! are sync — wrap calls in `tokio::task::spawn_blocking` from async
//! contexts.
//!
//! Tables (defined in `schema.rs` once M2 lands):
//!
//! - `meta_cache(key TEXT PRIMARY KEY, body TEXT, fetched_at INTEGER, ttl_seconds INTEGER)`
//! - `title_match(query_norm TEXT PRIMARY KEY, kitsu_id TEXT, anilist_id INTEGER, fetched_at INTEGER)`
//! - `image_index(hash TEXT PRIMARY KEY, source_url TEXT, mime TEXT, bytes INTEGER, fetched_at INTEGER)`
//!
//! Image bytes never live in SQLite; only the index does. Files live at
//! `$XDG_CACHE_HOME/ani-gui/images/<hash[0..2]>/<hash>.<ext>`.

pub mod as_of;
pub mod db;
pub mod families;
mod play_rekey;
mod played_marks;
#[cfg(test)]
pub mod put_observer;
pub mod reclaim;
pub mod schema;
pub mod sqlite_manager;
pub mod ttl;

pub use db::{
    meta_cache_clear, meta_cache_delete, meta_cache_delete_prefix, meta_cache_entries_prefix,
    meta_cache_fetched_at, meta_cache_get, meta_cache_list_prefix, meta_cache_put,
    meta_cache_rebody, meta_cache_row, meta_cache_shorten, open_in_memory, open_pool,
    open_pool_reclaiming, title_match_get, title_match_put, SqlitePool, TitleMatch,
};
