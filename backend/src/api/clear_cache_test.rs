//! Diagnostics' "Clear metadata cache" (`DELETE /api/cache`) against
//! every family the cache keeps. The button says the watch history and
//! the settings are not affected, so it empties what was fetched from a
//! service and can be fetched again, and keeps what the viewer made or
//! what describes their own history and downloads, which no service can
//! give back. [`classified`] says which every family this build declares
//! (`cache::families::live`) is, and fails while one is not classified:
//! a family added later is classified before this passes.
//!
//! One row is seeded under each family. The reverse mappings are both:
//! one a play stored is the show the viewer played, kept with its mark,
//! and one a resolve guessed is cleared. Seven of the sources' writers
//! are called as well, each checked for the lifetime it keeps its row
//! for. After the route, each cleared family has no row, each kept one
//! keeps its row, each of those writers' readers answers as if nothing
//! was ever kept, the count the responses carry has moved, and the dub
//! self-check's record (`dub-self-check.json`, kept outside the cache)
//! is as it was.
//!
//! The count is the process's, and tests running beside this one move
//! it too: a route that stopped moving it still passes here when
//! another test wrote in that moment, as `facts_header_test` says of
//! its own case.
//!
//! What this does not see: something kept outside the cache that no
//! reader here asks. The viewer's per-show choices of version, audio
//! and captions are in the renderer's storage, which the route does not
//! reach.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use tempfile::TempDir;
use tower::ServiceExt;

use crate::cache::families::{self, Family};
use crate::cache::SqlitePool;
use crate::sources::by_number::kept as by_number;
use crate::sources::dub::install::{self, Record, Watched};
use crate::sources::dub::kept as dub_kept;
use crate::sources::facts::ShowScope;
use crate::sources::health::{self, Failure, Health, Outcome};
use crate::sources::joins::{self, Join};
use crate::sources::registry::ORDER;
use crate::sources::unasked::{self, Unasked, Why};
use crate::sources::verdicts::{self, Dub, DubCounts};
use crate::sources::{notes, Audio};

const DAY: u64 = 24 * 60 * 60;
const NOW: u64 = 1_000_000;
const ENTRY: u32 = 5;
const EPISODE: u32 = 2;
/// What a seeded row's key ends with, past its family's prefix.
const SEEDED: &str = "seeded-by-the-clear-cache-case";

fn scope() -> ShowScope<'static> {
    ShowScope::new(ORDER[0], "7", Audio::Sub)
}

/// A writer of the sources' keeping, the family it writes and how long
/// it keeps the row, and whether its reader still finds what it wrote.
struct Written {
    what: &'static str,
    family: &'static str,
    lasts: u64,
    write: fn(&SqlitePool),
    found: fn(&SqlitePool) -> bool,
}

const JOIN: Join = Join {
    first: 1,
    last: 2,
    secs: 2_868,
    split: 1_440,
};

fn written() -> [Written; 7] {
    [
        Written {
            what: "an episode noted not there",
            family: families::SOURCE_NOTE,
            lasts: 30 * DAY,
            write: |pool| notes::note_not_there(pool, &scope(), EPISODE, NOW),
            found: |pool| notes::kept(pool, &scope(), EPISODE) != notes::Notes::default(),
        },
        Written {
            what: "a source's health",
            family: families::SOURCE_HEALTH,
            lasts: 30 * DAY,
            write: |pool| health::record(pool, ORDER[0], Outcome::Failed(Failure::AtOnce), NOW),
            found: |pool| health::kept(pool, ORDER[0]) != Health::default(),
        },
        Written {
            what: "how far a source carries a show",
            family: families::SOURCE_REACH,
            lasts: 30 * DAY,
            write: |pool| by_number::widen(pool, &scope(), ENTRY, 9, None),
            found: |pool| by_number::reach(pool, &scope(), ENTRY).is_some(),
        },
        Written {
            what: "a finished show carried",
            family: families::SOURCE_CARRIED,
            lasts: 30 * DAY,
            write: |pool| by_number::keep_carried(pool, &scope(), ENTRY, true, NOW),
            found: |pool| by_number::carried(pool, &scope(), ENTRY, NOW).is_some(),
        },
        Written {
            what: "a file holding two episodes",
            family: families::SOURCE_JOINED,
            lasts: 30 * DAY,
            write: |pool| joins::record(pool, &scope(), JOIN),
            found: |pool| !joins::kept(pool, &scope()).is_empty(),
        },
        Written {
            what: "a show not asked by number",
            family: families::SOURCE_UNASKED,
            lasts: 30 * DAY,
            write: |pool| {
                unasked::note(
                    pool,
                    &Unasked {
                        kitsu_id: "7".into(),
                        title: "Show 7".into(),
                        why: Why::NoNumber,
                        episode: Some(EPISODE),
                        at: NOW,
                    },
                );
            },
            found: |pool| !unasked::kept(pool).is_empty(),
        },
        Written {
            what: "a dub check's finding counted for Diagnostics",
            family: families::SOURCE_COUNT,
            lasts: 365 * DAY,
            write: |pool| verdicts::count_dub(pool, ORDER[0], Dub::Real),
            found: |pool| verdicts::dub_kept(pool, ORDER[0]) != DubCounts::default(),
        },
    ]
}

/// What "Clear metadata cache" does with a family.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Clear {
    /// Fetched from a service, and fetched again when next asked for.
    Empties,
    /// The viewer's, or of their own history and downloads.
    Keeps,
    /// The reverse mappings and their marks: a play's is kept, a guess
    /// is not.
    KeepsWhatAPlayStored,
    /// The dub check's verdicts are cleared, and the marks that a
    /// watched play of a file was counted are kept: they are the other
    /// half of the dub self-check's record, which the clear keeps, and
    /// clearing one without the other counts a rewatch again.
    KeepsCountedMarks,
}

/// Every family this build declares, as the button treats it.
fn classified() -> Vec<(String, Clear)> {
    use families::*;
    let empties = [
        KITSU_TRENDING,
        KITSU_TOP_RATED,
        ANILIST_TRENDING,
        KITSU_EPISODES,
        KITSU_RELATIONS,
        KITSU_FRANCHISE_RELATIONS,
        KITSU_ANIME_SLUG,
        KITSU_ANIME,
        KITSU_SEARCH,
        KITSU_GONE,
        KITSU_EXTERNAL_IDS,
        KITSU_MAL_MAP,
        AIRING,
        ANISKIP,
        APPENDED,
        ANILIST_BANNER,
        ANILIST_STRIP_BANNER,
        ANILIST_EPS_THUMBS,
        ANILIST_MEDIA_FOR_MAL,
        ANILIST_MAL_FOR_MEDIA,
        ANILIST_MEDIA_RECORDING_MAL,
        LISTING_TAGS,
        IMAGE_DEAD,
        TRACKER_MAP,
        FOUNDATION_FILING,
        FOUNDATION_EPISODE_PAGE,
        FOUNDATION_ENTRY,
        FOUNDATION_SHARING,
        SOURCE_HEALTH,
        SOURCE_REACH,
        SOURCE_CARRIED,
        SOURCE_NOTE,
        SOURCE_COUNT,
        SOURCE_UNASKED,
        SOURCE_JOINED,
        SOURCE_MEMORY,
        SOURCE_MEMORY_ROWS,
        SOURCE_EMBEDS_ASKED,
        SOURCE_CAPTIONS_NONE,
    ]
    .map(String::from)
    .into_iter()
    .chain([play(), availability(), title_match()])
    .map(|prefix| (prefix, Clear::Empties));
    let keeps = [
        WATCHED_AT,
        GUESSED_FROM,
        LINKED,
        DOWNLOAD_FILED,
        DOWNLOAD_HELD,
    ]
    .map(|prefix| (prefix.to_string(), Clear::Keeps));
    let split =
        [mapping(), MAPPING_PLAYED.to_string()].map(|prefix| (prefix, Clear::KeepsWhatAPlayStored));
    let dub = [(SOURCE_DUB.to_string(), Clear::KeepsCountedMarks)];
    empties.chain(keeps).chain(split).chain(dub).collect()
}

/// A dub file a watched play of was counted by the self-check.
fn counted_file() -> dub_kept::FileKey<'static> {
    dub_kept::FileKey {
        source: ORDER[0],
        kitsu_id: "7",
        episode: "3",
        file: "https://stream.invalid/dub/3.m3u8",
    }
}

/// An episode whose file the dub check found holding no dub.
fn no_dub_spot() -> notes::Spot {
    notes::Spot {
        source: ORDER[0],
        kitsu_id: "7".into(),
        audio: Audio::Dub,
        at: String::new(),
        episode: 4,
    }
}

/// The show a play stored a mapping for, and the one a resolve guessed.
const PLAYED: &str = "allmanga:played-show";
const GUESSED: &str = "allmanga:guessed-show";

/// The key a seeded row of `family` is kept under.
fn seeded_key(family: &Family) -> String {
    if family.whole_key {
        family.prefix.clone()
    } else {
        format!("{}{SEEDED}", family.prefix)
    }
}

fn rows_of(pool: &SqlitePool, family: &Family) -> Vec<String> {
    crate::cache::meta_cache_entries_prefix(pool, &family.prefix)
        .expect("the cache reads")
        .into_iter()
        .map(|(key, _)| key)
        .filter(|key| family.holds(key))
        .collect()
}

fn facts_of(response: &axum::response::Response) -> u64 {
    response
        .headers()
        .get(super::FACTS_HEADER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .expect("the response says the count")
}

async fn send(router: &axum::Router, http: &str, uri: &str) -> axum::response::Response {
    router
        .clone()
        .oneshot(
            Request::builder()
                .method(http)
                .uri(uri)
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("oneshot")
}

/// The dub self-check's record on this install, with one source caught.
fn seed_dub_record(state_dir: &std::path::Path) -> Vec<u8> {
    let mut record = Record::default();
    record.sources.insert(
        ORDER[0].label().to_string(),
        Watched {
            offset: Some(3),
            seen: 4,
            sampled: 2,
            full_check_since: Some(NOW),
            ..Watched::default()
        },
    );
    let bytes = serde_json::to_vec(&record).expect("record");
    std::fs::create_dir_all(state_dir).expect("state dir");
    std::fs::write(install::path_in(state_dir), &bytes).expect("seed the record");
    bytes
}

#[test]
fn every_family_is_classified_once() {
    let mut declared: Vec<String> = families::live().into_iter().map(|f| f.prefix).collect();
    let mut classified: Vec<String> = classified().into_iter().map(|(p, _)| p).collect();
    declared.sort();
    classified.sort();
    assert_eq!(classified, declared);
}

#[tokio::test]
async fn clearing_the_cache_empties_what_was_fetched_and_keeps_the_viewers_own() {
    use crate::commands::kitsu::{
        allmanga_kitsu_get, allmanga_kitsu_key, allmanga_kitsu_played_key, allmanga_kitsu_put,
        allmanga_kitsu_put_played,
    };
    let td = TempDir::new().expect("tempdir");
    let state = Arc::new(super::tests::test_app_state(&td));
    let pool = &state.cache_pool;
    let app = super::test_router(Arc::clone(&state));

    let live = families::live();
    for family in &live {
        crate::cache::meta_cache_put(pool, &seeded_key(family), "{}", DAY).expect("seeded");
    }
    allmanga_kitsu_put_played(&state, PLAYED, "42").expect("a play's mapping");
    allmanga_kitsu_put(&state, GUESSED, "43").expect("a resolve's guess");
    assert!(
        dub_kept::mark_counted(pool, &counted_file()),
        "a watched dub counted"
    );
    dub_kept::keep(pool, &counted_file(), dub_kept::Kept::Real);
    dub_kept::mark_no_dub(pool, &no_dub_spot(), true);
    assert!(
        dub_kept::read(pool, &counted_file()).is_some(),
        "a verdict kept"
    );
    assert!(
        dub_kept::no_dub(pool, &no_dub_spot()).is_some(),
        "a no-dub mark kept"
    );
    for written in written() {
        (written.write)(pool);
        assert!(
            (written.found)(pool),
            "{}: written and read back",
            written.what
        );
        let lasts: Vec<u64> = crate::cache::meta_cache_entries_prefix(pool, written.family)
            .expect("the cache reads")
            .into_iter()
            .filter(|(key, _)| !key.ends_with(SEEDED))
            .map(|(key, _)| {
                crate::cache::meta_cache_row(pool, &key)
                    .expect("the cache reads")
                    .expect("the row")
                    .ttl_seconds
            })
            .collect();
        assert_eq!(
            lasts,
            [written.lasts],
            "{}: kept for its lifetime",
            written.what
        );
    }
    let dub_record = seed_dub_record(&state.state_dir);
    for family in &live {
        assert!(
            !rows_of(pool, family).is_empty(),
            "{} seeded",
            family.prefix
        );
    }

    let before = facts_of(&send(&app, "GET", "/api/app-info").await);
    let cleared = send(&app, "DELETE", "/api/cache").await;
    assert_eq!(cleared.status(), StatusCode::NO_CONTENT);
    assert!(facts_of(&cleared) > before, "the count moved");

    let played = |family: &str| {
        if family == families::mapping() {
            allmanga_kitsu_key(PLAYED)
        } else {
            allmanga_kitsu_played_key(PLAYED)
        }
    };
    for (prefix, clear) in classified() {
        let family = live
            .iter()
            .find(|f| f.prefix == prefix)
            .expect("a declared family");
        let rows = rows_of(pool, family);
        match clear {
            Clear::Empties => assert_eq!(rows, Vec::<String>::new(), "{prefix} ({clear:?})"),
            Clear::Keeps => assert_eq!(rows, [seeded_key(family)], "{prefix} ({clear:?})"),
            Clear::KeepsWhatAPlayStored => {
                assert_eq!(rows, [played(&prefix)], "{prefix} ({clear:?})");
            }
            Clear::KeepsCountedMarks => {
                // The seeded row, the verdict and the no-dub mark gone.
                assert_eq!(rows.len(), 1, "{prefix}: the mark alone, {rows:?}");
                assert!(rows[0].ends_with(":counted"), "{prefix}: {rows:?}");
            }
        }
    }
    assert!(
        dub_kept::counted(pool, &counted_file()),
        "the watched dub is still counted"
    );
    assert!(
        dub_kept::read(pool, &counted_file()).is_none(),
        "the verdict is gone"
    );
    assert!(
        dub_kept::no_dub(pool, &no_dub_spot()).is_none(),
        "the no-dub mark is gone"
    );
    assert_eq!(
        crate::commands::kitsu_played::played_mapping(&state, PLAYED).expect("the cache reads"),
        Some("42".to_string()),
        "the show the viewer played is still the play's"
    );
    assert_eq!(
        allmanga_kitsu_get(&state, GUESSED).expect("the cache reads"),
        None
    );
    for written in written() {
        assert!(!(written.found)(pool), "{}: forgotten", written.what);
    }
    assert_eq!(
        std::fs::read(install::path_in(&state.state_dir)).expect("the record stays"),
        dub_record,
        "the dub self-check's record is left as it was"
    );
}

/// A play stores its mapping and then its mark, with the history held.
/// A clear that landed between the two would see a mapping no mark
/// vouches for, take it for a guess and delete it, and the play's mark
/// would land beside nothing. So the clear waits for the history: here
/// it queues behind a play's hold that has written the mapping alone,
/// and once the play finishes, what it stored is the play's.
#[test]
fn a_clear_waits_for_a_play_storing_its_mapping() {
    let td = TempDir::new().expect("tempdir");
    let state = Arc::new(super::tests::test_app_state(&td));
    let app = super::test_router(Arc::clone(&state));
    crate::history::guard::hold(&state.history_path, |_| {
        let queue = crate::held::queue(state.history_path.display().to_string());
        crate::commands::kitsu::allmanga_kitsu_put(&state, PLAYED, "42").expect("the mapping");
        let clearing = std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("a runtime")
                .block_on(send(&app, "DELETE", "/api/cache"))
                .status()
        });
        queue.joined_blocking(|| clearing.is_finished());
        crate::cache::meta_cache_put(
            &state.cache_pool,
            &crate::commands::kitsu::allmanga_kitsu_played_key(PLAYED),
            "42",
            30 * DAY,
        )
        .expect("the mark");
        clearing
    })
    .join()
    .map(|status| assert_eq!(status, StatusCode::NO_CONTENT))
    .expect("the clear ran");
    assert_eq!(
        crate::commands::kitsu_played::played_mapping(&state, PLAYED).expect("the cache reads"),
        Some("42".to_string())
    );
}
