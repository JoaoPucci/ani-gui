//! The boot sweep over a history and cache on disk. The tests walk
//! `test-a` alone, so a `hianime:` key is as retired here as a bare
//! one: the rule names no provider.

use super::*;
use crate::app::AppState;
use crate::cache::{meta_cache_get, meta_cache_put};
use crate::history::{read_all, write_atomic, HistoryEntry};
use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
use std::path::Path;

const DAY: u64 = 86_400;

fn state_in(dir: &Path) -> AppState {
    AppState {
        secret: AppSecret::random(),
        sessions: SessionTable::new(),
        proxy_http: reqwest::Client::new(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: reqwest::Client::new(),
        proxy_origin: ProxyOrigin::new("127.0.0.1", 0),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: dir.join("history"),
        providers: crate::provider_set::ProviderSet::for_tests(),
        image_cache_dir: dir.join("images"),
        cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
        kitsu: crate::meta::kitsu::KitsuClient::new(reqwest::Client::new()),
        config_path: dir.join("config.toml"),
        state_dir: dir.to_path_buf(),
        internal_secret: crate::account::InternalSecret::random(),
        mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        ids_reads: crate::commands::IdsReads::new(),
        detail_reads: crate::commands::DetailReads::new(),
        fill_lookups: crate::commands::FillLookups::new(),
        flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    }
}

fn entry(ep: &str, id: &str, title: &str, at: Option<i64>, kitsu: Option<&str>) -> HistoryEntry {
    HistoryEntry {
        ep_no: ep.into(),
        id: id.into(),
        title: title.into(),
        watched_at: at,
        kitsu_id: kitsu.map(str::to_string),
        own_number: false,
    }
}

fn put(state: &AppState, key: &str, body: &str) {
    meta_cache_put(&state.cache_pool, key, body, 30 * DAY).expect("put");
}

/// Store a row as long expired: written a year ago for a day.
fn put_expired(state: &AppState, key: &str, body: &str) {
    put(state, key, body);
    let conn = state.cache_pool.get().expect("conn");
    conn.execute(
        "UPDATE meta_cache SET fetched_at = fetched_at - 31536000, ttl_seconds = 86400 WHERE key = ?1",
        [key],
    )
    .expect("age");
}

fn present(state: &AppState, key: &str) -> bool {
    let conn = state.cache_pool.get().expect("conn");
    conn.query_row(
        "SELECT count(*) FROM meta_cache WHERE key = ?1",
        [key],
        |r| r.get::<_, i64>(0),
    )
    .expect("count")
        == 1
}

fn offsets(dir: &Path) -> String {
    std::fs::read_to_string(dir.join("ani-gui-offsets")).unwrap_or_default()
}

fn title_match_key(provider: Option<ProviderId>, title: &str) -> String {
    format!(
        "{}1",
        crate::commands::kitsu::title_match_prefix(provider, title)
    )
}

/// A retired row superseded by a walked one, a retired row with no
/// other row for its show (a continuation the retired provider listed
/// at slot 21 with an offset of 13), and the walked row.
fn seed_history(state: &AppState, dir: &Path) {
    write_atomic(
        &state.history_path,
        &[
            entry(
                "388",
                "naruto-shippuden-3687",
                "Naruto Shippuden",
                None,
                None,
            ),
            entry("21", "the-separation-677", "The Separation", None, None),
            entry(
                "425",
                "test-a:naruto-shippuden-600",
                "Naruto: Shippuden",
                Some(1_792_499_281_363),
                Some("1555"),
            ),
        ],
    )
    .expect("history");
    std::fs::write(
        dir.join("ani-gui-offsets"),
        "naruto-shippuden-3687\t0\nthe-separation-677\t13\nfrieren-1663\t0\ntest-a:one-piece-1\t0\n",
    )
    .expect("offsets");
    put(state, &title_match_key(None, "Naruto Shippuden"), "1555");
    put(state, &title_match_key(None, "The Separation"), "46903");
    put_expired(
        state,
        "watched-at:v1:naruto-shippuden-3687",
        "1788436545407",
    );
    put_expired(state, "allmanga2kitsu:v3:naruto-shippuden-3687", "1555");
}

#[test]
fn a_superseded_named_line_leaves_its_naming_on_the_walked_row_of_its_listing() {
    // The user named the retired line's show, and its next play landed
    // on the walked listing with the same words, which records the
    // show. The sweep removes the retired line; the naming stays with
    // the line that replaces it, so its card keeps the way to change
    // the show again.
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    seed_history(&state, dir.path());
    let mut rows = read_all(&state.history_path).unwrap();
    rows[0].kitsu_id = Some("1555".into());
    write_atomic(&state.history_path, &rows).expect("history");
    crate::commands::linked_note::record(&state, "naruto-shippuden-3687", "1555").expect("note");

    let _ = sweep(&state);

    assert!(read_all(&state.history_path)
        .unwrap()
        .iter()
        .all(|e| e.id != "naruto-shippuden-3687"));
    assert_eq!(
        crate::commands::linked_note::linked(&state, "test-a:naruto-shippuden-600").as_deref(),
        Some("1555")
    );
    assert_eq!(
        crate::commands::linked_note::linked(&state, "naruto-shippuden-3687"),
        None
    );
}

#[test]
fn a_superseded_line_named_for_another_show_names_no_walked_row() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    seed_history(&state, dir.path());
    // A stale note: the row records nothing it names.
    crate::commands::linked_note::record(&state, "naruto-shippuden-3687", "9999").expect("note");

    let _ = sweep(&state);

    assert_eq!(
        crate::commands::linked_note::linked(&state, "test-a:naruto-shippuden-600"),
        None
    );
}

#[test]
fn a_superseded_retired_row_goes_with_what_is_kept_about_it() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    seed_history(&state, dir.path());

    let report = sweep(&state);

    let ids: Vec<String> = read_all(&state.history_path)
        .unwrap()
        .into_iter()
        .map(|e| e.id)
        .collect();
    assert_eq!(ids, ["the-separation-677", "test-a:naruto-shippuden-600"]);
    assert_eq!(report.superseded, ["Naruto Shippuden"]);
    assert!(!present(&state, "watched-at:v1:naruto-shippuden-3687"));
    assert!(!present(&state, "allmanga2kitsu:v3:naruto-shippuden-3687"));
    assert!(!offsets(dir.path()).contains("naruto-shippuden-3687"));
}

#[test]
fn a_kept_retired_row_reads_the_same_episode_in_the_apps_own_numbering() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    seed_history(&state, dir.path());
    let shown = |state: &AppState| {
        crate::commands::history::history_list(state)
            .unwrap()
            .into_iter()
            .find(|e| e.id == "the-separation-677")
            .map(|e| e.ep_no)
    };
    assert_eq!(shown(&state).as_deref(), Some("8"));

    let report = sweep(&state);

    assert_eq!(shown(&state).as_deref(), Some("8"));
    let row = read_all(&state.history_path)
        .unwrap()
        .into_iter()
        .find(|e| e.id == "the-separation-677")
        .expect("kept");
    assert!(row.own_number);
    assert_eq!(
        row.kitsu_id, None,
        "a title match is a guess, never the row's id"
    );
    assert_eq!(report.renumbered, ["The Separation"]);
    assert!(!offsets(dir.path()).contains("the-separation-677"));
}

#[test]
fn numbering_of_a_retired_key_with_no_row_goes_and_a_walked_keys_stays() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    seed_history(&state, dir.path());

    let report = sweep(&state);

    let store = offsets(dir.path());
    assert!(!store.contains("frieren-1663"), "{store}");
    assert!(store.contains("test-a:one-piece-1"), "{store}");
    assert_eq!(report.numbering_rows, 3);
}

#[test]
fn cache_rows_only_a_retired_provider_could_be_read_by_go() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    seed_history(&state, dir.path());
    let retired_play = "play:v12:Naruto: Shippuuden:sub:best:366:2007:500:TV";
    let walked_play = "play:v25:Naruto: Shippuuden:sub:best:425:2007:500:TV";
    put_expired(
        &state,
        retired_play,
        r#"{"upstream_url":"https://hls.example/m.m3u8","show_id":"naruto-shippuden-3687"}"#,
    );
    put(
        &state,
        walked_play,
        r#"{"upstream_url":"https://cdn.example/m.m3u8","show_id":"test-a:naruto-shippuden-600"}"#,
    );
    put(
        &state,
        "availability:v24:1:sub",
        r#"{"available":true,"provider":"hianime"}"#,
    );
    put(&state, "availability:v24:2:sub", r#"{"available":true}"#);
    put(
        &state,
        "availability:v24:3:sub",
        r#"{"available":true,"provider":"testa"}"#,
    );
    let retired_title = title_match_key(Some(ProviderId::Hianime), "Naruto: Shippuden");
    let walked_title = title_match_key(Some(ProviderId::TestA), "Naruto: Shippuden");
    put(&state, &retired_title, "1555");
    put(&state, &walked_title, "1555");
    put(
        &state,
        "title-match:v3:anidb.app:naruto shippuden:c1",
        "1555",
    );
    put(&state, "watched-at:v1:hianime:gone-1", "1");
    put(&state, "allmanga2kitsu:v8:hianime:gone-1", "7");
    put(&state, "allmanga2kitsu:played:v1:hianime:gone-1", "7");

    let report = sweep(&state);

    for gone in [
        retired_play,
        "availability:v24:1:sub",
        "availability:v24:2:sub",
        retired_title.as_str(),
        "title-match:v3:anidb.app:naruto shippuden:c1",
        "watched-at:v1:hianime:gone-1",
        "allmanga2kitsu:v8:hianime:gone-1",
        "allmanga2kitsu:played:v1:hianime:gone-1",
    ] {
        assert!(!present(&state, gone), "{gone} stayed");
    }
    for kept in [walked_play, "availability:v24:3:sub", walked_title.as_str()] {
        assert!(present(&state, kept), "{kept} went");
    }
    // The kept retired row's title match is what Continue Watching
    // shows it by.
    assert_eq!(
        meta_cache_get(&state.cache_pool, &title_match_key(None, "The Separation")).unwrap(),
        Some("46903".to_string())
    );
    // The cache pass's own deletions: two verdicts, the retired label's
    // title match and the rowless key's stamp, mapping and mark. The
    // superseded row's stamp, mapping, resolution row and title matches
    // — the anidb.app-segment one included — went with its removal.
    assert_eq!(report.cache_rows, 6, "{report:?}");
}

#[test]
fn a_second_sweep_finds_nothing_and_writes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    seed_history(&state, dir.path());
    let _ = sweep(&state);
    let history = std::fs::read(&state.history_path).unwrap();
    let store = offsets(dir.path());

    let report = sweep(&state);

    assert_eq!(report, RetiredSweepReport::default());
    assert_eq!(std::fs::read(&state.history_path).unwrap(), history);
    assert_eq!(offsets(dir.path()), store);
}

#[test]
fn a_history_with_nothing_retired_is_left_as_it_is() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    write_atomic(
        &state.history_path,
        &[entry(
            "3",
            "test-a:show-1",
            "Show",
            Some(1_792_499_281_363),
            Some("9"),
        )],
    )
    .unwrap();

    assert_eq!(sweep(&state), RetiredSweepReport::default());
    assert!(!dir.path().join("ani-gui-offsets").exists());
}

#[test]
fn a_walked_row_known_by_a_guess_supersedes_nothing() {
    // A play from a guessed Continue card records no Kitsu id, so the
    // walked row is matched by its title alone; the detail page reads
    // the retired row by its mapping and would lose its resume.
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    write_atomic(
        &state.history_path,
        &[
            entry("7", "old-show-505", "Old Show", None, None),
            entry(
                "8",
                "test-a:old-show-9",
                "Old Show",
                Some(1_793_125_986_100),
                None,
            ),
        ],
    )
    .unwrap();
    put(&state, "allmanga2kitsu:v8:old-show-505", "262");
    put(&state, &title_match_key(None, "Old Show"), "262");
    put(
        &state,
        &title_match_key(Some(ProviderId::TestA), "Old Show"),
        "262",
    );

    let report = sweep(&state);

    assert!(report.superseded.is_empty(), "{report:?}");
    assert_eq!(read_all(&state.history_path).unwrap().len(), 2);
}

#[test]
fn a_retired_row_whose_recorded_entry_kitsu_serves_is_that_entry_alone() {
    // A user linked the retired row to its show, so it records 262; the
    // title match and mapping a guess stored for it before still name
    // 999. Both surfaces read the row by the id it recorded while Kitsu
    // serves that id, so the walked row recording 262 is all it takes.
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    write_atomic(
        &state.history_path,
        &[
            entry("7", "old-show-505", "Old Show", None, Some("262")),
            entry(
                "8",
                "test-a:old-show-9",
                "Old Show",
                Some(1_793_125_986_100),
                Some("262"),
            ),
        ],
    )
    .unwrap();
    put(&state, &title_match_key(None, "Old Show"), "999");
    put(&state, "allmanga2kitsu:v8:old-show-505", "999");

    let report = sweep(&state);

    assert_eq!(report.superseded, ["Old Show"]);
    let ids: Vec<String> = read_all(&state.history_path)
        .unwrap()
        .into_iter()
        .map(|e| e.id)
        .collect();
    assert_eq!(ids, ["test-a:old-show-9"]);
}

#[test]
fn a_walked_row_whose_recorded_entry_is_gone_supersedes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    write_atomic(
        &state.history_path,
        &[
            entry("7", "old-show-505", "Old Show", None, None),
            entry(
                "8",
                "test-a:old-show-9",
                "Old Show",
                Some(1_793_125_986_100),
                Some("262"),
            ),
        ],
    )
    .unwrap();
    put(&state, &title_match_key(None, "Old Show"), "262");
    put(
        &state,
        &format!("{}262", crate::commands::kitsu_gone::GONE_PREFIX),
        "1",
    );
    assert!(
        crate::commands::kitsu_gone::is_gone(&state, "262").unwrap(),
        "the case marks the entry gone the way the detail fetch does"
    );

    assert!(sweep(&state).superseded.is_empty());
}

#[test]
fn a_kept_row_under_a_known_retired_label_keeps_its_own_title_match() {
    // A provider the build can still name, and the state's set no
    // longer knows, files its rows' title matches under its label; a
    // kept row's must stay, or every launch would delete what the
    // next Home load writes back.
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    write_atomic(
        &state.history_path,
        &[entry("3", "hianime:kept-1", "Kept Show", None, None)],
    )
    .unwrap();
    let own = title_match_key(Some(ProviderId::Hianime), "Kept Show");
    let other = title_match_key(Some(ProviderId::Hianime), "Removed Show");
    put(&state, &own, "5");
    put(&state, &other, "6");

    let _ = sweep(&state);

    assert!(present(&state, &own));
    assert!(!present(&state, &other));
    assert_eq!(sweep(&state), RetiredSweepReport::default());
}

#[test]
fn a_kept_rows_former_number_stays_with_its_numbering() {
    // The former stamp is what a position kept under the row's earlier
    // number is found by.
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    write_atomic(
        &state.history_path,
        &[entry("5", "old-show-1", "Old", None, None)],
    )
    .unwrap();
    std::fs::write(
        dir.path().join("ani-gui-offsets"),
        "old-show-1\t0\t5\t4\t5\t5\n",
    )
    .unwrap();

    let _ = sweep(&state);

    assert!(
        offsets(dir.path()).contains("old-show-1"),
        "{}",
        offsets(dir.path())
    );
}

#[test]
fn the_cache_count_is_what_the_sweep_deleted() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    write_atomic(
        &state.history_path,
        &[entry("1", "test-a:a-1", "A", Some(1), Some("9"))],
    )
    .unwrap();
    put(
        &state,
        "availability:v24:1:sub",
        r#"{"available":true,"provider":"hianime"}"#,
    );
    put(&state, "kitsu:v5:anime:1", "{}");

    assert_eq!(sweep(&state).cache_rows, 1);
}

#[test]
fn a_kept_rows_title_match_under_a_retired_segment_stays_while_its_page_reads_it() {
    // A row whose recorded entry Kitsu answered gone is found by the
    // detail page through its title matches, the retired segments its
    // title was filed under included.
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    write_atomic(
        &state.history_path,
        &[entry("4", "old-show-7", "Old Show", None, Some("11"))],
    )
    .unwrap();
    put(
        &state,
        &format!("{}11", crate::commands::kitsu_gone::GONE_PREFIX),
        "1",
    );
    let retired_segment = "title-match:v3:anidb.app:old show:c1";
    put(&state, retired_segment, "22");

    let _ = sweep(&state);

    assert!(present(&state, retired_segment));
}

/// Every store's bytes as they are, to tell a sweep that wrote nothing.
fn snapshot(state: &AppState, dir: &Path) -> (Vec<u8>, String, Vec<(String, String)>) {
    let rows = state
        .cache_pool
        .get()
        .ok()
        .and_then(|c| {
            let mut stmt = c
                .prepare("SELECT key, body FROM meta_cache ORDER BY key")
                .ok()?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .ok()?
                .collect::<std::result::Result<Vec<_>, _>>()
                .ok()?;
            Some(rows)
        })
        .unwrap_or_default();
    (
        std::fs::read(&state.history_path).unwrap_or_default(),
        offsets(dir),
        rows,
    )
}

#[test]
fn an_unreadable_numbering_sidecar_stops_the_whole_sweep() {
    // Read as empty, the sidecar would have the kept row's slot 21
    // written as its own number instead of the episode 8 it shows.
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    seed_history(&state, dir.path());
    put(
        &state,
        "availability:v24:1:sub",
        r#"{"available":true,"provider":"hianime"}"#,
    );
    let sidecar = dir.path().join("ani-gui-offsets");
    let held = dir.path().join("offsets-held");
    std::fs::rename(&sidecar, &held).unwrap();
    std::fs::create_dir(&sidecar).unwrap();
    let before = snapshot(&state, dir.path());

    let report = sweep(&state);

    assert_eq!(report, RetiredSweepReport::default());
    assert_eq!(snapshot(&state, dir.path()), before);
}

#[test]
fn an_unreadable_history_stops_the_whole_sweep() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    std::fs::create_dir(&state.history_path).unwrap();
    std::fs::write(dir.path().join("ani-gui-offsets"), "frieren-1663\t0\n").unwrap();
    put(
        &state,
        "availability:v24:1:sub",
        r#"{"available":true,"provider":"hianime"}"#,
    );
    put(&state, "watched-at:v1:hianime:gone-1", "1");
    let before = snapshot(&state, dir.path());

    assert_eq!(sweep(&state), RetiredSweepReport::default());
    assert_eq!(snapshot(&state, dir.path()), before);
}

#[test]
fn a_history_out_of_reach_stops_the_whole_sweep() {
    // The stamp and the mapping belong to a retired provider's row that
    // is in the history; with the history read as empty they would be
    // taken for a removed row's, and dropped.
    for case in crate::unreachable_cases::all("history") {
        let state = state_in(&case.app);
        std::fs::write(&state.history_path, "3\told-show-1\tOld Show\n").unwrap();
        put(&state, "watched-at:v1:old-show-1", "1");
        let before = snapshot(&state, &case.app);
        if !case.out_of_reach() {
            continue;
        }

        assert_eq!(
            sweep(&state),
            RetiredSweepReport::default(),
            "{}",
            case.name
        );

        case.back();
        assert_eq!(snapshot(&state, &case.app), before, "{}", case.name);
    }
}

#[test]
fn an_unreadable_cache_stops_the_whole_sweep() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    seed_history(&state, dir.path());
    state
        .cache_pool
        .get()
        .unwrap()
        .execute("ALTER TABLE meta_cache RENAME TO meta_cache_held", [])
        .unwrap();
    let history = std::fs::read(&state.history_path).unwrap();
    let store = offsets(dir.path());

    assert_eq!(sweep(&state), RetiredSweepReport::default());
    assert_eq!(std::fs::read(&state.history_path).unwrap(), history);
    assert_eq!(offsets(dir.path()), store);
}

#[test]
fn a_write_that_fails_part_way_still_reports_the_numbering_that_went() {
    // The superseded row's removal takes its numbering row; the kept
    // row's renumbering then fails, so its own numbering stays. The
    // report counts the one row that went, not none.
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    seed_history(&state, dir.path());
    super::renumber::fail_next_for_tests();

    let report = sweep(&state);

    assert_eq!(report.superseded, ["Naruto Shippuden"]);
    assert!(report.renumbered.is_empty());
    let store = offsets(dir.path());
    assert!(!store.contains("naruto-shippuden-3687"), "{store}");
    assert!(store.contains("the-separation-677"), "{store}");
    assert_eq!(report.numbering_rows, 1, "{report:?}");
}

#[test]
fn a_sidecar_unreadable_after_the_writes_still_counts_the_rows_the_sweep_removed() {
    // The renumbering and the numbering removal both succeed; the read
    // that would count them fails. The rows the sweep itself removed
    // are still counted: the kept row's and the rowless key's.
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    seed_history(&state, dir.path());
    super::apply::fail_count_read_for_tests();

    let report = sweep(&state);

    let store = offsets(dir.path());
    assert!(!store.contains("the-separation-677"), "{store}");
    assert!(!store.contains("frieren-1663"), "{store}");
    assert!(report.numbering_rows >= 2, "{report:?}");
}

/// A state whose provider set knows `test-a` and `test-b` and walks
/// `test-a` alone: a provider left out of the walk, not out of the set.
fn state_walking_one_of_the_two_it_knows(dir: &Path) -> AppState {
    let mut state = state_in(dir);
    state.providers =
        crate::provider_set::ProviderSet::listing(vec![ProviderId::TestA, ProviderId::TestB]);
    state.providers.set_order(vec![ProviderId::TestA]);
    state
}

/// Everything `test-b` could have left, in the shapes the sweep
/// removes for a provider the set does not know: a row a walked row
/// of the same show resumes over, numbering for a key with no row, a
/// stamp, a mapping and a played mark for a key with no row, a
/// resolution row, a verdict, and a title match no row searches.
/// Returns the cache keys.
fn seed_what_test_b_left(state: &AppState, dir: &Path) -> Vec<String> {
    write_atomic(
        &state.history_path,
        &[
            entry(
                "388",
                "test-b:naruto-shippuden-3687",
                "Naruto Shippuden",
                Some(1_792_499_281_000),
                Some("1555"),
            ),
            entry(
                "425",
                "test-a:naruto-shippuden-600",
                "Naruto: Shippuden",
                Some(1_792_499_281_363),
                Some("1555"),
            ),
        ],
    )
    .expect("history");
    std::fs::write(
        dir.join("ani-gui-offsets"),
        "test-b:naruto-shippuden-3687\t0\ntest-b:one-piece-1\t0\n",
    )
    .expect("offsets");
    let play = "play:v25:Frieren:sub:best:5:2023:28:TV".to_string();
    put(
        state,
        &play,
        r#"{"upstream_url":"https://cdn.example/m.m3u8","show_id":"test-b:frieren-1"}"#,
    );
    let verdict = "availability:v24:1:sub".to_string();
    put(state, &verdict, r#"{"available":true,"provider":"testb"}"#);
    let title = title_match_key(Some(ProviderId::TestB), "Gone Show");
    put(state, &title, "7");
    let rowless = [
        "watched-at:v1:test-b:gone-1",
        "allmanga2kitsu:v8:test-b:gone-1",
        "allmanga2kitsu:played:v1:test-b:gone-1",
    ];
    for key in rowless {
        put(state, key, "7");
    }
    let mut keys = vec![play, verdict, title];
    keys.extend(rowless.map(str::to_string));
    keys
}

/// What the sweep changed of what `test-b` left, one line per change.
fn changes_to_what_test_b_left(state: &AppState, dir: &Path, keys: &[String]) -> Vec<String> {
    let mut changes = Vec::new();
    let rows: Vec<(String, String)> = read_all(&state.history_path)
        .expect("history")
        .into_iter()
        .map(|e| (e.id, e.ep_no))
        .collect();
    let seeded = [
        ("test-b:naruto-shippuden-3687", "388"),
        ("test-a:naruto-shippuden-600", "425"),
    ]
    .map(|(id, ep)| (id.to_string(), ep.to_string()));
    if rows != seeded {
        changes.push(format!("history rows: {rows:?}"));
    }
    let store = offsets(dir);
    for line in ["test-b:naruto-shippuden-3687\t0", "test-b:one-piece-1\t0"] {
        if !store.lines().any(|l| l == line) {
            changes.push(format!("numbering row gone: {line:?}"));
        }
    }
    for key in keys {
        if !present(state, key) {
            changes.push(format!("cache row gone: {key}"));
        }
    }
    changes
}

/// A provider is retired when the state's provider set does not know
/// it, not when the walk is not asking it. For one the set knows and
/// the walk leaves out, the sweep removes nothing: its history rows,
/// their numbering, and every cache row its keys and verdicts read
/// are as they were.
#[test]
fn a_provider_the_set_knows_keeps_what_it_left_while_the_walk_leaves_it_out() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_walking_one_of_the_two_it_knows(dir.path());
    let keys = seed_what_test_b_left(&state, dir.path());

    let report = sweep(&state);

    assert_eq!(
        changes_to_what_test_b_left(&state, dir.path(), &keys),
        Vec::<String>::new()
    );
    assert!(report.is_empty(), "{report:?}");
}

/// The same stores under a set that does not know `test-b`: every
/// piece is one the sweep takes. This is what makes the test
/// above a statement about knowing the provider, and not about rows
/// the sweep would have kept anyway.
#[test]
fn the_same_rows_go_when_the_set_does_not_know_their_provider() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    let keys = seed_what_test_b_left(&state, dir.path());

    let report = sweep(&state);

    let changes = changes_to_what_test_b_left(&state, dir.path(), &keys);
    assert_eq!(report.superseded, ["Naruto Shippuden"], "{changes:?}");
    assert!(
        changes.iter().any(|c| c.starts_with("history rows")),
        "{changes:?}"
    );
    for line in ["test-b:naruto-shippuden-3687\t0", "test-b:one-piece-1\t0"] {
        assert!(
            changes.contains(&format!("numbering row gone: {line:?}")),
            "{changes:?}"
        );
    }
    for key in &keys {
        assert!(
            changes.contains(&format!("cache row gone: {key}")),
            "{changes:?}"
        );
    }
}

/// What the sweep logs when it removed something. It removes what a
/// provider the app no longer has left: one the state's set does not
/// know. A provider the set knows and the walk is not asking is "no
/// longer walked" too, and the sweep removes nothing of its, so the
/// line may not put it that way.
#[test]
fn the_sweep_logs_that_it_removed_what_a_provider_the_app_no_longer_has_left() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    seed_what_test_b_left(&state, dir.path());

    // The line is one the default log keeps, so it is read from the
    // subscriber the binary installs.
    let lines = crate::default_log::lines(|| {
        let report = sweep(&state);
        assert!(!report.is_empty(), "{report:?}");
    });

    assert!(
        crate::default_log::has(
            &lines,
            "removed what a provider the app no longer has left behind"
        ),
        "{lines:#?}"
    );
    assert!(
        !lines.iter().any(|l| l.contains("no longer walks")),
        "{lines:#?}"
    );
}

#[test]
fn what_a_sweep_changed_reaches_the_default_log() {
    // The line is how a launch that rewrote the history shows up in a
    // log at all: the report itself goes no further than the Debug page.
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    seed_history(&state, dir.path());

    let lines = crate::default_log::lines(|| {
        let report = sweep(&state);
        assert!(!report.is_empty(), "the sweep had work: {report:?}");
    });

    assert!(
        crate::default_log::has(
            &lines,
            "removed what a provider the app no longer has left behind"
        ),
        "{lines:#?}"
    );
}

#[test]
fn a_sweep_with_nothing_to_do_logs_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());

    let lines = crate::default_log::lines(|| {
        let report = sweep(&state);
        assert!(report.is_empty(), "{report:?}");
    });

    assert!(
        !lines.iter().any(|l| l.contains("left behind")),
        "{lines:#?}"
    );
}

/// A row the video sources wrote is keyed by its Kitsu entry
/// (`kitsu:<id>`) and names no provider; it is no retired provider's.
/// A walked provider's later row for the same show does not supersede
/// it as it would a retired row: the sweep leaves both rows, their
/// stamps and their episodes as they are.
#[test]
fn a_row_keyed_by_its_kitsu_entry_is_no_retired_providers() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_in(dir.path());
    let neutral = HistoryEntry {
        own_number: true,
        ..entry(
            "12",
            "kitsu:46474",
            "Frieren",
            Some(1_792_400_000_000),
            Some("46474"),
        )
    };
    let walked = entry(
        "13",
        "test-a:frieren-18542",
        "Frieren",
        Some(1_792_499_281_363),
        Some("46474"),
    );
    write_atomic(&state.history_path, &[neutral.clone(), walked.clone()]).expect("history");
    put(&state, "watched-at:v1:kitsu:46474", "1792400000000");

    let report = sweep(&state);

    assert!(report.is_empty(), "{report:?}");
    assert_eq!(read_all(&state.history_path).unwrap(), [neutral, walked]);
    assert!(present(&state, "watched-at:v1:kitsu:46474"));
}
