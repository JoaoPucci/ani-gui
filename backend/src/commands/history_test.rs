//! The history commands: listing, removal, clearing, and the
//! numbering a row is shown in.

use super::*;
use crate::app::AppState;
use crate::history::write_atomic;
use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
use std::path::PathBuf;

fn make_state(history_path: PathBuf) -> crate::scratch::Scratch<AppState> {
    let dirs = crate::scratch::dir();
    let state = AppState {
        secret: AppSecret::random(),
        sessions: SessionTable::new(),
        proxy_http: reqwest::Client::new(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: reqwest::Client::new(),
        proxy_origin: ProxyOrigin::new("127.0.0.1", 0),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path,
        providers: crate::provider_set::ProviderSet::for_tests(),
        image_cache_dir: dirs.images(),
        cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
        kitsu: crate::meta::kitsu::KitsuClient::new(reqwest::Client::new()),
        config_path: dirs.config(),
        state_dir: dirs.state(),
        internal_secret: crate::account::InternalSecret::random(),
        mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        ids_reads: crate::commands::IdsReads::new(),
        detail_reads: crate::commands::DetailReads::new(),
        fill_lookups: crate::commands::FillLookups::new(),
        flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    };
    dirs.hold(state)
}

#[test]
fn list_empty_when_file_missing() {
    let tmp = tempfile::tempdir().unwrap();
    let s = make_state(tmp.path().join("nope"));
    let v = history_list(&s).unwrap();
    assert!(v.is_empty());
}

#[test]
fn list_translates_provider_numbering_back_to_kitsu() {
    // The history file speaks the provider's numbering (a reader greps the
    // stored ep_no in the provider's episode list), while every
    // GUI surface counts per-entry like Kitsu. The read boundary
    // subtracts the offset stamped at resolve time; rows without
    // a stamp pass through unchanged — that's today's behavior
    // for shows the GUI has never resolved.
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(
        &path,
        &[
            HistoryEntry {
                ep_no: "41".into(),
                id: "the-sequel-88".into(),
                title: "The Sequel".into(),
                watched_at: None,
                kitsu_id: None,
                own_number: false,
            },
            HistoryEntry {
                ep_no: "5".into(),
                id: "plain-1".into(),
                title: "Plain Show".into(),
                watched_at: None,
                kitsu_id: None,
                own_number: false,
            },
        ],
    )
    .unwrap();
    crate::commands::numbering_offset::put(&s, "the-sequel-88", 40);

    let listed = history_list(&s).unwrap();
    assert_eq!(listed[0].ep_no, "1", "provider 41 minus offset 40");
    assert_eq!(listed[1].ep_no, "5", "no stamp: served raw");
}

#[test]
fn by_kitsu_translates_provider_numbering_back_to_kitsu() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(
        &path,
        &[HistoryEntry {
            ep_no: "42".into(),
            id: "the-sequel-88".into(),
            title: "The Sequel".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: false,
        }],
    )
    .unwrap();
    crate::commands::kitsu::allmanga_kitsu_put(&s, "the-sequel-88", "9009").unwrap();
    crate::commands::numbering_offset::put(&s, "the-sequel-88", 40);

    let hit = history_by_kitsu(&s, "9009").unwrap().expect("match");
    assert_eq!(hit.ep_no, "2");
}

#[test]
fn by_kitsu_returns_the_matching_entry() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());

    write_atomic(
        &path,
        &[
            HistoryEntry {
                ep_no: "5".into(),
                id: "amA".into(),
                title: "Show A (10 episodes)".into(),
                watched_at: None,
                kitsu_id: None,
                own_number: false,
            },
            HistoryEntry {
                ep_no: "12".into(),
                id: "amB".into(),
                title: "Show B (24 episodes)".into(),
                watched_at: None,
                kitsu_id: None,
                own_number: false,
            },
        ],
    )
    .unwrap();

    // Prime the (provider show_id → kitsu_id) reverse mapping
    // the play path stamps after a successful play.
    crate::commands::kitsu::allmanga_kitsu_put(&s, "amA", "1001").unwrap();
    crate::commands::kitsu::allmanga_kitsu_put(&s, "amB", "1002").unwrap();

    let hit = history_by_kitsu(&s, "1002").unwrap().expect("match");
    assert_eq!(hit.id, "amB");
    assert_eq!(hit.ep_no, "12");
}

#[test]
fn by_kitsu_each_answers_each_id_as_by_kitsu_does() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(
        &path,
        &[
            HistoryEntry {
                ep_no: "42".into(),
                id: "the-sequel-88".into(),
                title: "The Sequel".into(),
                watched_at: None,
                kitsu_id: None,
                own_number: false,
            },
            HistoryEntry {
                ep_no: "3".into(),
                id: "the-first-1".into(),
                title: "The First".into(),
                watched_at: None,
                kitsu_id: Some("1001".into()),
                own_number: false,
            },
        ],
    )
    .unwrap();
    crate::commands::kitsu::allmanga_kitsu_put(&s, "the-sequel-88", "9009").unwrap();
    crate::commands::numbering_offset::put(&s, "the-sequel-88", 40);

    let ids: Vec<String> = ["9009", "1001", "5", "9009"]
        .iter()
        .map(ToString::to_string)
        .collect();
    let each = history_by_kitsu_each(&s, &ids).unwrap();
    assert_eq!(each.len(), 3);
    for id in &ids {
        let one = history_by_kitsu(&s, id).unwrap();
        assert_eq!(
            each.get(id).cloned().flatten().map(|e| (e.id, e.ep_no)),
            one.map(|e| (e.id, e.ep_no)),
            "id {id}"
        );
    }
    assert_eq!(each["9009"].as_ref().map(|e| e.ep_no.as_str()), Some("2"));
    assert_eq!(
        each["1001"].as_ref().map(|e| e.id.as_str()),
        Some("the-first-1")
    );
    assert!(each["5"].is_none());
}

#[test]
fn by_kitsu_each_of_no_ids_answers_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(
        &path,
        &[HistoryEntry {
            ep_no: "3".into(),
            id: "the-first-1".into(),
            title: "The First".into(),
            watched_at: None,
            kitsu_id: Some("1001".into()),
            own_number: false,
        }],
    )
    .unwrap();
    assert!(history_by_kitsu_each(&s, &[]).unwrap().is_empty());
}

#[test]
fn by_kitsu_returns_none_when_no_history_entry_maps_to_id() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());

    write_atomic(
        &path,
        &[HistoryEntry {
            ep_no: "5".into(),
            id: "amA".into(),
            title: "Show A (10 episodes)".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: false,
        }],
    )
    .unwrap();
    crate::commands::kitsu::allmanga_kitsu_put(&s, "amA", "1001").unwrap();

    // No history entry maps to K-other.
    assert!(history_by_kitsu(&s, "K-other").unwrap().is_none());
}

#[test]
fn by_kitsu_returns_none_when_history_is_empty() {
    let tmp = tempfile::tempdir().unwrap();
    let s = make_state(tmp.path().join("nope"));
    assert!(history_by_kitsu(&s, "1001").unwrap().is_none());
}

// — history_delete ————————————————————————————————————————————
//
// Per-row delete operates on the app's own TSV file.
// Pins: removes the matching id, preserves others byte-identically,
// is idempotent (no-op delete of an unknown id returns false), and
// handles a missing file as "nothing to delete" rather than erroring.

#[test]
fn delete_removes_matching_row_and_preserves_others() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(
        &path,
        &[
            HistoryEntry {
                ep_no: "5".into(),
                id: "amA".into(),
                title: "Show A".into(),
                watched_at: None,
                kitsu_id: None,
                own_number: false,
            },
            HistoryEntry {
                ep_no: "12".into(),
                id: "amB".into(),
                title: "Show B".into(),
                watched_at: None,
                kitsu_id: None,
                own_number: false,
            },
            HistoryEntry {
                ep_no: "3".into(),
                id: "amC".into(),
                title: "Show C".into(),
                watched_at: None,
                kitsu_id: None,
                own_number: false,
            },
        ],
    )
    .unwrap();

    let removed = history_delete(&s, "amB").unwrap();
    assert!(removed, "delete reports true when a row is removed");

    let after = history_list(&s).unwrap();
    assert_eq!(after.len(), 2);
    assert_eq!(after[0].id, "amA");
    assert_eq!(after[1].id, "amC");
}

#[test]
fn delete_unknown_id_is_idempotent_no_op() {
    // Per-card double-clicks and bad client retries must be safe.
    // No-op delete returns false; the file stays byte-identical.
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(
        &path,
        &[HistoryEntry {
            ep_no: "5".into(),
            id: "amA".into(),
            title: "Show A".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: false,
        }],
    )
    .unwrap();
    let body_before = std::fs::read_to_string(&path).unwrap();

    let removed = history_delete(&s, "does-not-exist").unwrap();
    assert!(!removed);
    let body_after = std::fs::read_to_string(&path).unwrap();
    assert_eq!(body_before, body_after);
}

#[test]
fn delete_against_missing_file_returns_false() {
    let tmp = tempfile::tempdir().unwrap();
    let s = make_state(tmp.path().join("nope"));
    let removed = history_delete(&s, "amA").unwrap();
    assert!(!removed);
}

#[test]
fn delete_with_empty_id_returns_false() {
    // Defensive: a malformed client call with empty id mustn't
    // accidentally wipe rows with id="" (parser already drops
    // those at read, but pin the contract anyway).
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(
        &path,
        &[HistoryEntry {
            ep_no: "5".into(),
            id: "amA".into(),
            title: "Show A".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: false,
        }],
    )
    .unwrap();

    let removed = history_delete(&s, "").unwrap();
    assert!(!removed);
    assert_eq!(history_list(&s).unwrap().len(), 1);
}

#[test]
fn list_then_clear_round_trip() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    // Pre-populate with a known fixture.
    write_atomic(
        &path,
        &[HistoryEntry {
            ep_no: "5".into(),
            id: "abc".into(),
            title: "T (10 episodes)".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: false,
        }],
    )
    .unwrap();

    let listed = history_list(&s).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, "abc");

    history_clear(&s).unwrap();
    let after = history_list(&s).unwrap();
    assert!(after.is_empty());
}

/// A row that records the Kitsu id played is found by it, whatever the
/// reverse mapping says or whether there is one.
#[test]
fn by_kitsu_reads_the_kitsu_id_the_row_records() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(
        &path,
        &[
            HistoryEntry {
                ep_no: "3".into(),
                id: "hianime:seitokai-10497".into(),
                title: "There Is Also a Hole in the Student Organization!".into(),
                watched_at: None,
                kitsu_id: Some("49877".into()),
                own_number: false,
            },
            HistoryEntry {
                ep_no: "5".into(),
                id: "hianime:here-is-greenwood-3081".into(),
                title: "Here is Greenwood".into(),
                watched_at: None,
                kitsu_id: Some("1623".into()),
                own_number: false,
            },
        ],
    )
    .unwrap();
    // A wrong mapping a guess left behind does not outrank the row.
    crate::commands::kitsu::allmanga_kitsu_put(&s, "hianime:seitokai-10497", "1623").unwrap();

    let hit = history_by_kitsu(&s, "49877")
        .unwrap()
        .expect("found by its own id");
    assert_eq!(hit.id, "hianime:seitokai-10497");
    let hit = history_by_kitsu(&s, "1623").unwrap().expect("greenwood");
    assert_eq!(
        hit.id, "hianime:here-is-greenwood-3081",
        "the mapping does not pull the other row in"
    );
}

// — what a row leaves in the cache ————————————————————————————————
//
// A row records the Kitsu id of the show played, and the cache holds
// the same answer three more ways: the show's watch stamp, its
// reverse mapping, and the title-match rows Continue Watching stored
// for its title. Removing the row removes those with it; clearing the
// history removes all of them, whichever version wrote them.

fn row(id: &str, title: &str) -> HistoryEntry {
    HistoryEntry {
        ep_no: "1".into(),
        id: id.into(),
        title: title.into(),
        watched_at: None,
        kitsu_id: Some("49877".into()),
        own_number: false,
    }
}

/// A title-match key at the version this build stores: the family's
/// prefix, then `rest`.
fn tm(rest: &str) -> String {
    format!("{}{rest}", crate::cache::families::title_match())
}

fn cached(s: &AppState, key: &str) -> Option<String> {
    crate::cache::meta_cache_get(&s.cache_pool, key).unwrap()
}

fn put(s: &AppState, key: &str, body: &str) {
    crate::cache::meta_cache_put(&s.cache_pool, key, body, 86_400).unwrap();
}

#[test]
fn delete_removes_what_the_row_left_in_the_cache() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    let gone = "hianime:there-is-also-a-hole-10497";
    let kept = "hianime:one-piece-100";
    write_atomic(
        &path,
        &[
            row(gone, "There Is Also a Hole (12 episodes)"),
            row(kept, "One Piece"),
        ],
    )
    .unwrap();
    for id in [gone, kept] {
        crate::commands::kitsu::watched_at_put(&s, id, 1_790_000_000_000).unwrap();
        crate::commands::kitsu::allmanga_kitsu_put(&s, id, "49877").unwrap();
    }
    put(&s, &tm("hianime:there is also a hole:c1"), "49877");
    put(&s, &tm("hianime:there is also a hole:c2"), "49878");
    put(&s, &tm("hianime:one piece:c1"), "12");

    assert!(history_delete(&s, gone).unwrap());

    assert_eq!(
        crate::commands::kitsu::watched_at_get(&s, gone).unwrap(),
        None
    );
    assert_eq!(
        crate::commands::kitsu::allmanga_kitsu_get(&s, gone).unwrap(),
        None
    );
    assert_eq!(cached(&s, &tm("hianime:there is also a hole:c1")), None);
    assert_eq!(cached(&s, &tm("hianime:there is also a hole:c2")), None);
    assert!(crate::commands::kitsu::watched_at_get(&s, kept)
        .unwrap()
        .is_some());
    assert!(crate::commands::kitsu::allmanga_kitsu_get(&s, kept)
        .unwrap()
        .is_some());
    assert!(cached(&s, &tm("hianime:one piece:c1")).is_some());
}

#[test]
fn clear_removes_what_every_row_left_in_the_cache() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(&path, &[row("abc", "T")]).unwrap();
    let history_keys = [
        "watched-at:v1:abc",
        "allmanga2kitsu:v3:abc",
        "allmanga2kitsu:v2:abc",
        &tm("anidb:t:c1"),
        "title-match:v2:t:c1",
    ];
    for key in history_keys {
        put(&s, key, "1");
    }
    put(&s, "kitsu:v5:anime:49877", "{}");

    history_clear(&s).unwrap();

    for key in history_keys {
        assert_eq!(cached(&s, key), None, "{key} outlived the history");
    }
    assert!(
        cached(&s, "kitsu:v5:anime:49877").is_some(),
        "the catalogue cache is not history"
    );
}

/// A title that starts another's keeps the other's title-match rows:
/// "Re" is not "Re:Creators".
#[test]
fn delete_keeps_title_match_rows_of_a_title_that_extends_the_rows() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(&path, &[row("re-1", "Re")]).unwrap();
    put(&s, &tm("legacy:re:c1"), "1");
    put(&s, &tm("legacy:re:creators:c1"), "2");

    assert!(history_delete(&s, "re-1").unwrap());

    assert_eq!(cached(&s, &tm("legacy:re:c1")), None);
    assert!(cached(&s, &tm("legacy:re:creators:c1")).is_some());
}

// Title-match rows are keyed by what Continue Watching searched — the
// provider and the title, less a legacy episode tail — not by the row,
// and versions before the current one dropped the provider too. Two
// rows can search the same key: a legacy opaque-id row beside a newer
// slug of the same show, or the same title on two providers under an
// older version's key. A delete leaves such a row to the row that
// remains, which still searches it.

#[test]
fn delete_keeps_the_title_match_rows_a_remaining_row_searches() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(
        &path,
        &[
            row("ReooPAxPMsHM4KPMY", "Naruto"),
            row("naruto-20", "Naruto"),
        ],
    )
    .unwrap();
    put(&s, &tm("legacy:naruto:c1"), "11");
    put(&s, "title-match:v2:naruto:c1", "11");

    assert!(history_delete(&s, "naruto-20").unwrap());

    assert_eq!(cached(&s, &tm("legacy:naruto:c1")).as_deref(), Some("11"));
    assert_eq!(
        cached(&s, "title-match:v2:naruto:c1").as_deref(),
        Some("11")
    );
}

#[test]
fn delete_keeps_an_older_title_match_another_provider_searches() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(
        &path,
        &[
            row("naruto-20", "Naruto"),
            row("hianime:naruto-7", "Naruto"),
        ],
    )
    .unwrap();
    put(&s, &tm("legacy:naruto:c1"), "11");
    put(&s, &tm("hianime:naruto:c1"), "11");
    put(&s, "title-match:v2:naruto:c1", "11");

    assert!(history_delete(&s, "hianime:naruto-7").unwrap());

    assert_eq!(cached(&s, &tm("hianime:naruto:c1")), None, "its own");
    assert!(cached(&s, &tm("legacy:naruto:c1")).is_some());
    assert!(
        cached(&s, "title-match:v2:naruto:c1").is_some(),
        "the older key both providers' rows search"
    );
}

#[test]
fn delete_keeps_a_title_match_a_remaining_row_searches_less_its_episode_tail() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(
        &path,
        &[
            row("ReooPAxPMsHM4KPMY", "Naruto (220 episodes)"),
            row("naruto-20", "Naruto"),
        ],
    )
    .unwrap();
    put(&s, &tm("legacy:naruto:c1"), "11");

    assert!(history_delete(&s, "naruto-20").unwrap());

    assert!(cached(&s, &tm("legacy:naruto:c1")).is_some());
}

/// A bare row's title matches were written under anidb.app's label
/// while the app shipped it. They are no longer read, but they are
/// still the show's, and removing the row takes them — found by the
/// row's title under that label, since nothing else names them.
#[test]
fn delete_takes_a_bare_rows_title_matches_under_anidbs_label_too() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(&path, &[row("naruto-20", "Naruto")]).unwrap();
    put(&s, "title-match:v3:anidb.app:naruto:c1", "11");
    // The skip times found through that match are the show's too.
    put(&s, "aniskip:v2:11:21:1", "[]");

    assert!(history_delete(&s, "naruto-20").unwrap());

    assert_eq!(cached(&s, "title-match:v3:anidb.app:naruto:c1"), None);
    assert_eq!(
        cached(&s, "aniskip:v2:11:21:1"),
        None,
        "the skip times of the id the match named"
    );
}

#[test]
fn delete_takes_its_own_title_match_beside_one_a_remaining_row_searches() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(
        &path,
        &[
            row("ReooPAxPMsHM4KPMY", "Naruto"),
            row("naruto-20", "Naruto (220 episodes)"),
        ],
    )
    .unwrap();
    put(&s, &tm("legacy:naruto (220 episodes):c1"), "11");
    put(&s, &tm("legacy:naruto:c1"), "11");

    assert!(history_delete(&s, "naruto-20").unwrap());

    assert_eq!(
        cached(&s, &tm("legacy:naruto (220 episodes):c1")),
        None,
        "the key only the removed row searched"
    );
    assert!(cached(&s, &tm("legacy:naruto:c1")).is_some());
}

/// A cache that cannot forget a row's entries fails the delete before
/// the row is removed, so the error the caller sees is true and a
/// retry finds the row still there.
#[test]
fn delete_that_cannot_forget_the_cache_leaves_the_row() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(&path, &[row("abc", "T")]).unwrap();
    s.cache_pool
        .get()
        .unwrap()
        .execute("DROP TABLE meta_cache", [])
        .unwrap();

    assert!(history_delete(&s, "abc").is_err());
    assert_eq!(history_list(&s).unwrap().len(), 1, "the row stays");
    assert!(history_clear(&s).is_err());
    assert_eq!(history_list(&s).unwrap().len(), 1, "the history stays");
}

/// What older versions left for a row, its numbering offsets and the
/// resolution rows that played it go with it too; another show's stay.
#[test]
fn delete_removes_every_per_show_store_of_every_version() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    let gone = "hianime:seitokai-10497";
    let kept = "one-piece-69";
    write_atomic(&path, &[row(gone, "Seitokai"), row(kept, "One Piece")]).unwrap();
    for (key, body) in [
        ("allmanga2kitsu:v2:hianime:seitokai-10497", "1"),
        ("title-match:v2:seitokai:c1", "1"),
        ("title-match:v1:seitokai:c1", "1"),
        (
            "play:v14:Seitokai:sub:best:1:::",
            r#"{"show_id":"hianime:seitokai-10497"}"#,
        ),
        (
            "play:v13:Seitokai:sub:best:2:::",
            r#"{"show_id":"hianime:seitokai-10497"}"#,
        ),
        (
            "play:v14:One Piece:sub:best:1:::",
            r#"{"show_id":"one-piece-69"}"#,
        ),
        ("allmanga2kitsu:v2:one-piece-69", "12"),
    ] {
        put(&s, key, body);
    }
    crate::commands::numbering_offset::put(&s, gone, 3);
    crate::commands::numbering_offset::put(&s, kept, 4);

    assert!(history_delete(&s, gone).unwrap());

    for key in [
        "allmanga2kitsu:v2:hianime:seitokai-10497",
        "title-match:v2:seitokai:c1",
        "title-match:v1:seitokai:c1",
        "play:v14:Seitokai:sub:best:1:::",
        "play:v13:Seitokai:sub:best:2:::",
    ] {
        assert_eq!(cached(&s, key), None, "{key} outlived the row");
    }
    assert!(cached(&s, "play:v14:One Piece:sub:best:1:::").is_some());
    assert!(cached(&s, "allmanga2kitsu:v2:one-piece-69").is_some());
    let offsets = std::fs::read_to_string(tmp.path().join("ani-gui-offsets")).unwrap();
    assert!(!offsets.contains(gone), "the row's offset outlived it");
    assert_eq!(crate::commands::numbering_offset::get(&s, kept), 4);
}

/// Clearing the history removes every row's offsets and every
/// resolution row along with the cache entries.
#[test]
fn clear_removes_the_offsets_and_the_resolution_rows() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(&path, &[row("one-piece-69", "One Piece")]).unwrap();
    put(
        &s,
        "play:v14:One Piece:sub:best:1:::",
        r#"{"show_id":"one-piece-69"}"#,
    );
    put(&s, "play:v12:Naruto:sub:best:1:::", "{}");
    crate::commands::numbering_offset::put(&s, "one-piece-69", 4);

    history_clear(&s).unwrap();

    assert_eq!(cached(&s, "play:v14:One Piece:sub:best:1:::"), None);
    assert_eq!(cached(&s, "play:v12:Naruto:sub:best:1:::"), None);
    assert_eq!(
        crate::commands::numbering_offset::get(&s, "one-piece-69"),
        0
    );
}

// — what a failed removal leaves ——————————————————————————————————
//
// A row and its numbering offset are a pair: the offset makes the row
// readable and has no use without it. A removal that fails part-way
// must not leave a row without its offset; an offset left without its
// row is swept by the next removal.

/// Block the atomic write whose temp file is `name`, beside `dir`'s
/// history, by putting a directory where the temp file would go.
fn block_write(dir: &std::path::Path, name: &str) {
    std::fs::create_dir(dir.join(name)).unwrap();
}

#[test]
fn a_delete_whose_history_write_fails_keeps_the_row_and_its_offset() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(&path, &[row("one-piece-69", "One Piece")]).unwrap();
    crate::commands::numbering_offset::put(&s, "one-piece-69", 4);
    block_write(tmp.path(), "history.new");

    assert!(history_delete(&s, "one-piece-69").is_err());

    assert_eq!(history_list(&s).unwrap().len(), 1, "the row stays");
    assert_eq!(
        crate::commands::numbering_offset::get(&s, "one-piece-69"),
        4,
        "with its offset"
    );
}

#[test]
fn a_clear_whose_history_write_fails_keeps_the_rows_and_their_offsets() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(&path, &[row("one-piece-69", "One Piece")]).unwrap();
    crate::commands::numbering_offset::put(&s, "one-piece-69", 4);
    block_write(tmp.path(), "history.new");

    assert!(history_clear(&s).is_err());

    assert_eq!(history_list(&s).unwrap().len(), 1, "the row stays");
    assert_eq!(
        crate::commands::numbering_offset::get(&s, "one-piece-69"),
        4,
        "with its offset"
    );
}

#[test]
fn a_delete_whose_offsets_write_fails_still_removes_the_row() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(&path, &[row("one-piece-69", "One Piece")]).unwrap();
    crate::commands::numbering_offset::put(&s, "one-piece-69", 4);
    block_write(tmp.path(), "ani-gui-offsets.new");

    // The row goes; the offset it leaves has no row to misread.
    assert!(history_delete(&s, "one-piece-69").unwrap());
    assert!(history_list(&s).unwrap().is_empty());
}

/// A page's pre-resolve stamps a show's offset before any row exists,
/// and a cache-hit play later writes the row through it. Removal takes
/// the removed rows' offsets and no others.
#[test]
fn removal_keeps_the_offsets_of_shows_without_a_row() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(
        &path,
        &[row("one-piece-69", "One Piece"), row("naruto-20", "Naruto")],
    )
    .unwrap();
    crate::commands::numbering_offset::put(&s, "one-piece-69", 4);
    crate::commands::numbering_offset::put(&s, "naruto-20", 2);
    crate::commands::numbering_offset::put(&s, "bleach-30", 1);

    assert!(history_delete(&s, "one-piece-69").unwrap());
    assert_eq!(
        crate::commands::numbering_offset::get(&s, "one-piece-69"),
        0
    );
    assert_eq!(crate::commands::numbering_offset::get(&s, "naruto-20"), 2);
    assert_eq!(crate::commands::numbering_offset::get(&s, "bleach-30"), 1);

    history_clear(&s).unwrap();
    assert_eq!(crate::commands::numbering_offset::get(&s, "naruto-20"), 0);
    assert_eq!(
        crate::commands::numbering_offset::get(&s, "bleach-30"),
        1,
        "never a row"
    );
}

/// Skip times are cached per episode played, under the Kitsu id the
/// player asked with: the row's recorded id, or for an older row the
/// id its mapping or title match named. Removing the row removes them;
/// rows keyed the old way, by MAL id alone, are read by nothing and go
/// with any removal.
#[test]
fn delete_removes_the_shows_skip_times() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    let older = HistoryEntry {
        kitsu_id: None,
        own_number: false,
        ..row("hianime:seitokai-10497", "Seitokai")
    };
    write_atomic(&path, &[row("one-piece-69", "One Piece"), older]).unwrap();
    crate::commands::kitsu::allmanga_kitsu_put(&s, "hianime:seitokai-10497", "1555").unwrap();
    put(&s, &tm("hianime:seitokai:c1"), "1777");
    for key in [
        "aniskip:v2:49877:59970:1",
        "aniskip:v2:1555:111:1",
        "aniskip:v2:1777:222:2",
        "aniskip:v2:4987:333:1",
        "aniskip:v2:12:21:1",
        "aniskip:v1:21:1",
    ] {
        put(&s, key, "[]");
    }

    assert!(history_delete(&s, "one-piece-69").unwrap());
    assert_eq!(
        cached(&s, "aniskip:v2:49877:59970:1"),
        None,
        "the recorded id's"
    );
    assert_eq!(cached(&s, "aniskip:v1:21:1"), None, "the old key's");
    assert!(
        cached(&s, "aniskip:v2:4987:333:1").is_some(),
        "another id's"
    );

    assert!(history_delete(&s, "hianime:seitokai-10497").unwrap());
    assert_eq!(cached(&s, "aniskip:v2:1555:111:1"), None, "the mapped id's");
    assert_eq!(
        cached(&s, "aniskip:v2:1777:222:2"),
        None,
        "the title match's"
    );
    assert!(
        cached(&s, "aniskip:v2:12:21:1").is_some(),
        "a show never in history"
    );
}

#[test]
fn clear_removes_every_skip_time() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(&path, &[row("one-piece-69", "One Piece")]).unwrap();
    put(&s, "aniskip:v2:12:21:1", "[]");
    put(&s, "aniskip:v1:21:1", "[]");

    history_clear(&s).unwrap();

    assert_eq!(cached(&s, "aniskip:v2:12:21:1"), None);
    assert_eq!(cached(&s, "aniskip:v1:21:1"), None);
}

/// A Kitsu id another row still claims keeps its skip times: deleting
/// one row never removes what a remaining row's show cached, whether
/// that row records the id, maps to it, or matched it by title — as
/// two providers' rows of one show do, or a row a wrong match bound to
/// another show's id.
#[test]
fn delete_keeps_the_skip_times_of_ids_a_remaining_row_claims() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    let unrecorded = |id: &str, title: &str| HistoryEntry {
        kitsu_id: None,
        own_number: false,
        ..row(id, title)
    };
    write_atomic(
        &path,
        &[
            unrecorded("hianime:seitokai-10497", "Seitokai"),
            HistoryEntry {
                kitsu_id: Some("1623".into()),
                own_number: false,
                ..row("hianime:here-is-greenwood-3081", "Here is Greenwood")
            },
            unrecorded("naruto-20", "Naruto"),
            unrecorded("bleach-30", "Bleach"),
        ],
    )
    .unwrap();
    crate::commands::kitsu::allmanga_kitsu_put(&s, "hianime:seitokai-10497", "1623").unwrap();
    put(&s, &tm("hianime:seitokai:c1"), "11");
    put(&s, "allmanga2kitsu:v2:hianime:seitokai-10497", "20");
    crate::commands::kitsu::allmanga_kitsu_put(&s, "naruto-20", "11").unwrap();
    put(&s, &tm("legacy:bleach:c1"), "20");
    for key in [
        "aniskip:v2:1623:1:1",
        "aniskip:v2:11:2:1",
        "aniskip:v2:20:3:1",
    ] {
        put(&s, key, "[]");
    }

    assert!(history_delete(&s, "hianime:seitokai-10497").unwrap());

    assert!(
        cached(&s, "aniskip:v2:1623:1:1").is_some(),
        "a recorded id's"
    );
    assert!(cached(&s, "aniskip:v2:11:2:1").is_some(), "a mapped id's");
    assert!(
        cached(&s, "aniskip:v2:20:3:1").is_some(),
        "a title-matched id's"
    );
}

/// An empty Kitsu id names no show, so it finds no row — not even one
/// recording an empty id would.
#[test]
fn by_kitsu_with_an_empty_id_finds_no_row() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(&path, &[row("one-piece-69", "One Piece")]).unwrap();
    assert_eq!(history_by_kitsu(&s, "").unwrap(), None);
}

/// A history that exists but cannot be read cannot be cleared: the
/// clear could not name the rows whose offsets go with them, so it
/// fails with the file and the offsets as they were.
#[cfg(unix)]
#[test]
fn a_clear_of_an_unreadable_history_fails_and_changes_nothing() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(&path, &[row("one-piece-69", "One Piece")]).unwrap();
    crate::commands::numbering_offset::put(&s, "one-piece-69", 4);
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
    if std::fs::read(&path).is_ok() {
        return; // permissions do not hold here (root)
    }

    assert!(history_clear(&s).is_err());

    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(history_list(&s).unwrap().len(), 1, "the row stays");
    assert_eq!(
        crate::commands::numbering_offset::get(&s, "one-piece-69"),
        4,
        "with its offset"
    );
}

// — a delete that fails part-way, retried after a restart ——————————
//
// A row from before rows recorded the Kitsu id finds the show's id
// only through its mapping and the title match under its current
// title; a match stored under an earlier title is found by the id it
// names. A retry in a later process has no pages noted in memory, so a
// failure must leave it the finders it needs.

const RENAMED_ID: &str = "hianime:the-show-100";
/// The title match stored under the show's earlier title.
fn old_title_match() -> String {
    tm("hianime:the show:c1")
}

fn renamed_legacy_row(s: &AppState) {
    write_atomic(
        &s.history_path,
        &[HistoryEntry {
            kitsu_id: None,
            own_number: false,
            ..row(RENAMED_ID, "The Show: Renamed")
        }],
    )
    .unwrap();
    put(s, &old_title_match(), "77");
}

/// Make the cache refuse to delete the row under `key`.
fn refuse_delete_of(s: &AppState, key: &str) {
    s.cache_pool
        .get()
        .unwrap()
        .execute_batch(&format!(
            "CREATE TRIGGER refused BEFORE DELETE ON meta_cache \
             WHEN old.key = '{key}' BEGIN SELECT RAISE(ABORT, 'refused'); END;"
        ))
        .unwrap();
}

/// The same history and cache in a process that has held neither.
fn restarted(s: &AppState, dir: &std::path::Path) -> crate::scratch::Scratch<AppState> {
    let path = dir.join("history-after-restart");
    std::fs::copy(&s.history_path, &path).unwrap();
    let mut state = make_state(path);
    state.cache_pool = s.cache_pool.clone();
    state
}

fn delete_fails_then_retries_after_a_restart(s: &AppState, dir: &std::path::Path) {
    refuse_delete_of(s, &old_title_match());
    assert!(history_delete(s, RENAMED_ID).is_err());
    s.cache_pool
        .get()
        .unwrap()
        .execute_batch("DROP TRIGGER refused;")
        .unwrap();

    let after = restarted(s, dir);
    assert!(history_delete(&after, RENAMED_ID).unwrap());
    assert_eq!(
        cached(&after, &old_title_match()),
        None,
        "the old title's match"
    );
}

#[test]
fn a_retry_after_a_restart_still_finds_the_old_title_match_by_the_mapping() {
    let tmp = tempfile::tempdir().unwrap();
    let s = make_state(tmp.path().join("history"));
    renamed_legacy_row(&s);
    crate::commands::kitsu::allmanga_kitsu_put(&s, RENAMED_ID, "77").unwrap();

    delete_fails_then_retries_after_a_restart(&s, tmp.path());
}

#[test]
fn a_retry_after_a_restart_still_finds_the_old_title_match_by_the_current_one() {
    let tmp = tempfile::tempdir().unwrap();
    let s = make_state(tmp.path().join("history"));
    renamed_legacy_row(&s);
    put(&s, &tm("hianime:the show: renamed:c1"), "77");

    delete_fails_then_retries_after_a_restart(&s, tmp.path());
}

#[test]
fn a_list_read_while_a_writer_holds_the_guard_waits_for_it() {
    // A list read takes the guard every writer holds: one that starts
    // inside a writer's hold waits for the hold to end, and reads what
    // the writer left, however many writes the hold makes.
    let td = tempfile::tempdir().expect("td");
    let state = make_state(td.path().join("history"));
    let show = "hianime:stitched-show-4";
    let reader = crate::history::guard::hold(&state.history_path, |held| {
        // Watched from inside the hold: a wait this case's own hold met
        // on the way in is not the reader's.
        let queue = crate::held::queue(state.history_path.display().to_string());
        held.upsert(HistoryEntry {
            ep_no: "2".into(),
            id: show.into(),
            title: "Stitched Show".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: false,
        })
        .expect("row");
        let reading = state.clone();
        let reader = std::thread::spawn(move || history_list(&reading).expect("list"));
        // Behind the hold, not merely not there yet: a reader that has
        // not reached the history has not read it either, and proves
        // nothing.
        queue.joined_blocking(|| reader.is_finished());
        assert!(
            !reader.is_finished(),
            "a reader waits for the writer's hold to end"
        );
        held.upsert(HistoryEntry {
            ep_no: "1.5".into(),
            id: show.into(),
            title: "Stitched Show".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: true,
        })
        .expect("own-number row");
        reader
    });
    let rows = reader.join().expect("reader");
    let row = rows.into_iter().find(|e| e.id == show).expect("the row");
    assert_eq!(row.ep_no, "1.5");
}

/// A clear whose history write lands and whose cache then refuses to
/// forget still finishes what follows the write: the cleared rows'
/// numbering goes, as it would on success, since a retry reads an empty
/// history and could no longer name those rows. The clear still fails,
/// and a retry drops the cache.
#[test]
fn clear_whose_cache_refuses_after_the_write_still_sweeps_the_numbering() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history");
    let s = make_state(path.clone());
    write_atomic(&path, &[row("abc", "T")]).unwrap();
    crate::commands::numbering_offset::put(&s, "abc", 12);
    put(&s, "watched-at:v1:abc", "1");
    s.cache_pool
        .get()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER refuse BEFORE DELETE ON meta_cache \
             BEGIN SELECT RAISE(ABORT, 'refused'); END",
        )
        .unwrap();

    assert!(history_clear(&s).is_err());
    assert!(history_list(&s).unwrap().is_empty(), "the write landed");
    assert!(
        !crate::commands::numbering_offset::has(&s, "abc"),
        "the cleared row's numbering stayed behind"
    );
    s.cache_pool
        .get()
        .unwrap()
        .execute_batch("DROP TRIGGER refuse")
        .unwrap();
    history_clear(&s).unwrap();
    assert_eq!(cached(&s, "watched-at:v1:abc"), None, "the retry drops it");
}
