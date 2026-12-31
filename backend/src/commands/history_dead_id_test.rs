//! A row whose recorded Kitsu id Kitsu no longer has. Kitsu can delete
//! an entry; the home page's read of the row's id then gets a 404 (or
//! 410), and the backend remembers the answer. The detail page's
//! resume lookup then takes the row as one that records no id: its
//! stored mapping when that names a live entry, and otherwise the
//! title match the home page stored for it — so the entry the row is
//! now matched to finds the row. A failure that says nothing about the
//! id marks nothing, and a later read that succeeds revives it.

use super::*;
use crate::app::AppState;
use crate::history::{write_atomic, HistoryEntry};
use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
use crate::scraper::provider::ShowKey;
use std::path::PathBuf;
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

const DETAIL_FIXTURE: &[u8] =
    include_bytes!("../../../tests/fixtures/kitsu/anime_one_piece_detail.json");

const SHOW: &str = "cowboy-bebop-1";
const TITLE: &str = "Cowboy Bebop";

fn state_at(history_path: PathBuf, kitsu_base: &str) -> crate::scratch::Scratch<AppState> {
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
        kitsu: crate::meta::kitsu::KitsuClient::with_base(reqwest::Client::new(), kitsu_base),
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

/// A history holding one row that records `recorded`, with Kitsu
/// answering `/anime/<recorded>` with `status`.
async fn row_recording(
    recorded: &str,
    status: u16,
) -> (
    tempfile::TempDir,
    MockServer,
    crate::scratch::Scratch<AppState>,
) {
    row_recording_titled(recorded, status, TITLE).await
}

/// [`row_recording`], the row titled `title`.
async fn row_recording_titled(
    recorded: &str,
    status: u16,
    title: &str,
) -> (
    tempfile::TempDir,
    MockServer,
    crate::scratch::Scratch<AppState>,
) {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(format!("/anime/{recorded}")))
        .respond_with(ResponseTemplate::new(status))
        .mount(&mock)
        .await;
    let tmp = tempfile::tempdir().unwrap();
    let history = tmp.path().join("history");
    write_atomic(
        &history,
        &[HistoryEntry {
            ep_no: "5".into(),
            id: SHOW.into(),
            title: title.into(),
            watched_at: None,
            kitsu_id: Some(recorded.into()),
            own_number: false,
        }],
    )
    .unwrap();
    let state = state_at(history, &mock.uri());
    (tmp, mock, state)
}

fn found(state: &AppState, kitsu_id: &str) -> Option<String> {
    history_by_kitsu(state, kitsu_id)
        .expect("lookup")
        .map(|e| e.id)
}

fn title_match(state: &AppState, kitsu_id: &str) {
    crate::commands::kitsu::title_match_put(
        state,
        ShowKey::parse(SHOW).provider,
        TITLE,
        1,
        kitsu_id,
    )
    .unwrap();
}

#[tokio::test]
async fn a_deleted_recorded_entry_gives_way_to_the_rows_live_mapping() {
    for status in [404, 410] {
        let (_tmp, _mock, state) = row_recording("999", status).await;
        crate::commands::kitsu::allmanga_kitsu_put(&state, SHOW, "1").unwrap();
        assert!(kitsu_anime_detail_fails(&state, "999").await);

        assert_eq!(found(&state, "1").as_deref(), Some(SHOW), "status {status}");
        assert_eq!(found(&state, "999"), None, "status {status}");
    }
}

#[tokio::test]
async fn a_lookup_of_several_ids_names_a_deleted_entry_s_row_by_what_stands_in_for_it() {
    let (_tmp, _mock, state) = row_recording("999", 404).await;
    crate::commands::kitsu::allmanga_kitsu_put(&state, SHOW, "999").unwrap();
    title_match(&state, "1");
    assert!(kitsu_anime_detail_fails(&state, "999").await);

    let ids = vec!["1".to_owned(), "999".to_owned()];
    let each = history_by_kitsu_each(&state, &ids).unwrap();
    assert_eq!(each["1"].as_ref().map(|e| e.id.as_str()), Some(SHOW));
    assert!(each["999"].is_none());
}

#[tokio::test]
async fn a_deleted_recorded_entry_gives_way_to_the_title_match_past_a_dead_mapping() {
    // A play stamps the mapping with the id it records, so the common
    // case is a mapping naming the same deleted entry: that mapping is
    // no answer either, and the title match the home page stored for
    // the row is.
    let (_tmp, _mock, state) = row_recording("999", 404).await;
    crate::commands::kitsu::allmanga_kitsu_put(&state, SHOW, "999").unwrap();
    title_match(&state, "1");
    assert!(kitsu_anime_detail_fails(&state, "999").await);

    assert_eq!(found(&state, "1").as_deref(), Some(SHOW));
    assert_eq!(found(&state, "999"), None);
}

/// A row whose recorded entry is gone is named by the one title match
/// Continue Watching reads for it: the one under the cour its title
/// names. A match stored under another cour of the same title is
/// another row's guess, and names nothing for this one.
#[tokio::test]
async fn a_deleted_recorded_entry_gives_way_to_the_title_match_of_its_own_cour_alone() {
    let (_tmp, _mock, state) = row_recording("999", 404).await;
    title_match(&state, "1");
    crate::commands::kitsu::title_match_put(&state, ShowKey::parse(SHOW).provider, TITLE, 2, "2")
        .unwrap();
    assert!(kitsu_anime_detail_fails(&state, "999").await);

    assert_eq!(found(&state, "1").as_deref(), Some(SHOW));
    assert_eq!(found(&state, "2"), None);
}

/// A row titled for its second season is named by the match under
/// that cour, not by one stored under the first.
#[tokio::test]
async fn a_deleted_recorded_entry_of_a_later_season_gives_way_to_that_season_s_match() {
    let title = "Cowboy Bebop Season 2";
    let (_tmp, _mock, state) = row_recording_titled("999", 404, title).await;
    let provider = ShowKey::parse(SHOW).provider;
    crate::commands::kitsu::title_match_put(&state, provider, title, 1, "1").unwrap();
    crate::commands::kitsu::title_match_put(&state, provider, title, 2, "2").unwrap();
    assert!(kitsu_anime_detail_fails(&state, "999").await);

    assert_eq!(found(&state, "2").as_deref(), Some(SHOW));
    assert_eq!(found(&state, "1"), None);
}

#[tokio::test]
async fn a_title_match_the_version_before_stored_names_no_show() {
    // Home no longer reads a title match an earlier pick order stored —
    // Black Clover's special for the TV series — so neither does the
    // resume lookup: the row is named by the match Home reads now.
    let (_tmp, _mock, state) = row_recording("999", 404).await;
    let before = crate::commands::kitsu::TITLE_MATCH_VERSION - 1;
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!(
            "{}1",
            crate::commands::kitsu::title_match_prefix_at(
                before,
                ShowKey::parse(SHOW).provider,
                TITLE
            )
        ),
        "1",
        86_400,
    )
    .unwrap();
    assert!(kitsu_anime_detail_fails(&state, "999").await);

    assert_eq!(found(&state, "1"), None);
}

#[tokio::test]
async fn a_deleted_recorded_entry_gives_way_to_the_title_match_its_year_keyed() {
    // A row whose title ends with the year it names keeps its guess
    // keyed by that year; the resume lookup reads it there.
    let (_tmp, _mock, state) = row_recording_titled("999", 404, "Show (12 episodes) (2009)").await;
    crate::commands::kitsu::title_match_put(
        &state,
        ShowKey::parse(SHOW).provider,
        "Show (2009)",
        1,
        "1",
    )
    .unwrap();
    assert!(kitsu_anime_detail_fails(&state, "999").await);

    assert_eq!(found(&state, "1").as_deref(), Some(SHOW));
}

#[tokio::test]
async fn a_row_naming_a_year_is_not_named_by_the_guess_of_a_row_naming_none() {
    // A row naming 2009 keeps its guess under "Show (2009)"; the guess
    // under "Show" alone is another row's, titled alike but naming no
    // year, and names a different show.
    let (_tmp, _mock, state) = row_recording_titled("999", 404, "Show (12 episodes) (2009)").await;
    crate::commands::kitsu::title_match_put(&state, ShowKey::parse(SHOW).provider, "Show", 1, "1")
        .unwrap();
    assert!(kitsu_anime_detail_fails(&state, "999").await);

    assert_eq!(found(&state, "1"), None);
}

#[tokio::test]
async fn a_deleted_recorded_entry_with_nothing_else_names_no_show() {
    let (_tmp, _mock, state) = row_recording("999", 404).await;
    assert!(kitsu_anime_detail_fails(&state, "999").await);

    assert_eq!(found(&state, "999"), None);
    assert_eq!(found(&state, "1"), None);
}

#[tokio::test]
async fn a_transient_failure_leaves_the_recorded_id_standing() {
    for status in [500, 503, 429, 403, 400] {
        let (_tmp, _mock, state) = row_recording("999", status).await;
        crate::commands::kitsu::allmanga_kitsu_put(&state, SHOW, "1").unwrap();
        title_match(&state, "1");
        assert!(kitsu_anime_detail_fails(&state, "999").await);

        assert_eq!(
            found(&state, "999").as_deref(),
            Some(SHOW),
            "status {status}"
        );
        assert_eq!(found(&state, "1"), None, "status {status}");
    }
}

#[tokio::test]
async fn an_unreachable_kitsu_leaves_the_recorded_id_standing() {
    let tmp = tempfile::tempdir().unwrap();
    let history = tmp.path().join("history");
    write_atomic(
        &history,
        &[HistoryEntry {
            ep_no: "5".into(),
            id: SHOW.into(),
            title: TITLE.into(),
            watched_at: None,
            kitsu_id: Some("999".into()),
            own_number: false,
        }],
    )
    .unwrap();
    let state = state_at(history, "http://127.0.0.1:9");
    crate::commands::kitsu::allmanga_kitsu_put(&state, SHOW, "1").unwrap();
    assert!(kitsu_anime_detail_fails(&state, "999").await);

    assert_eq!(found(&state, "999").as_deref(), Some(SHOW));
}

#[tokio::test]
async fn a_recorded_entry_kitsu_serves_again_is_the_rows_once_more() {
    let (_tmp, mock, state) = row_recording("12", 404).await;
    crate::commands::kitsu::allmanga_kitsu_put(&state, SHOW, "1").unwrap();
    assert!(kitsu_anime_detail_fails(&state, "12").await);
    assert_eq!(found(&state, "1").as_deref(), Some(SHOW));

    mock.reset().await;
    Mock::given(method("GET"))
        .and(path("/anime/12"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "application/vnd.api+json")
                .set_body_bytes(DETAIL_FIXTURE.to_vec()),
        )
        .mount(&mock)
        .await;
    crate::commands::kitsu::kitsu_anime_detail(&state, "12")
        .await
        .expect("served again");

    assert_eq!(found(&state, "12").as_deref(), Some(SHOW));
    assert_eq!(found(&state, "1"), None);
}

async fn kitsu_anime_detail_fails(state: &AppState, id: &str) -> bool {
    crate::commands::kitsu::kitsu_anime_detail(state, id)
        .await
        .is_err()
}

fn marked(state: &AppState, id: &str) -> bool {
    crate::commands::kitsu_gone::is_gone(state, id).expect("mark read")
}

// The mark is written by reading an id a history row recorded, so it
// is history the user can remove: a clear takes every mark, and a
// delete takes the marks of the ids the removed show was known by
// that no remaining row claims.

#[tokio::test]
async fn clearing_the_history_takes_every_gone_mark() {
    let (_tmp, _mock, state) = row_recording("999", 404).await;
    assert!(kitsu_anime_detail_fails(&state, "999").await);
    assert!(marked(&state, "999"));

    history_clear(&state).expect("clear");

    assert!(!marked(&state, "999"));
}

#[tokio::test]
async fn deleting_a_show_takes_the_gone_marks_of_its_ids() {
    let (_tmp, _mock, state) = row_recording("999", 404).await;
    assert!(kitsu_anime_detail_fails(&state, "999").await);

    assert!(history_delete(&state, SHOW).expect("delete"));

    assert!(!marked(&state, "999"));
}

#[tokio::test]
async fn deleting_a_show_keeps_a_gone_mark_another_row_claims() {
    let (_tmp, _mock, state) = row_recording("999", 404).await;
    let mut rows = crate::history::read_all(&state.history_path).unwrap();
    rows.push(HistoryEntry {
        ep_no: "2".into(),
        id: "hianime:cowboy-bebop-77".into(),
        title: TITLE.into(),
        watched_at: None,
        kitsu_id: Some("999".into()),
        own_number: false,
    });
    write_atomic(&state.history_path, &rows).unwrap();
    assert!(kitsu_anime_detail_fails(&state, "999").await);

    assert!(history_delete(&state, SHOW).expect("delete"));

    assert!(marked(&state, "999"));
}

// A detail read waits on Kitsu before it marks. A removal that lands
// while it waits took the marks of the ids the show was known by, and
// a 404 that arrives after it does not bring one back: the read began
// before the removal. A read begun after it is new, and marks as any
// does; a removal of another show leaves the read's mark alone.

const OTHER: &str = "hianime:trigun-3";

/// A history of two rows, `SHOW` recording 999 and `OTHER` recording
/// 555, with Kitsu answering `/anime/999` with a 404.
async fn two_rows_with_a_404() -> (
    tempfile::TempDir,
    MockServer,
    crate::scratch::Scratch<AppState>,
) {
    two_rows_answering_999(ResponseTemplate::new(404)).await
}

/// [`two_rows_with_a_404`], the 404 held until the returned gate is
/// released ([`crate::held`]), so history can be removed while the read
/// waits on Kitsu.
async fn two_rows_with_a_held_404() -> (
    tempfile::TempDir,
    MockServer,
    crate::scratch::Scratch<AppState>,
    crate::held::Gate,
) {
    let (hold, gate) = crate::held::gate();
    let (tmp, mock, state) =
        two_rows_answering_999(crate::held::Held::new(hold, ResponseTemplate::new(404))).await;
    (tmp, mock, state, gate)
}

async fn two_rows_answering_999(
    answer: impl wiremock::Respond + 'static,
) -> (
    tempfile::TempDir,
    MockServer,
    crate::scratch::Scratch<AppState>,
) {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/anime/999"))
        .respond_with(answer)
        .mount(&mock)
        .await;
    let tmp = tempfile::tempdir().unwrap();
    let history = tmp.path().join("history");
    let row = |id: &str, kitsu_id: &str| HistoryEntry {
        ep_no: "5".into(),
        id: id.into(),
        title: TITLE.into(),
        watched_at: None,
        kitsu_id: Some(kitsu_id.into()),
        own_number: false,
    };
    write_atomic(&history, &[row(SHOW, "999"), row(OTHER, "555")]).unwrap();
    let state = state_at(history, &mock.uri());
    (tmp, mock, state)
}

/// Read `/anime/999`, running `removal` once Kitsu has the request and
/// before it answers: the answer is held on `kitsu` until the removal
/// is done.
async fn read_999_while(
    state: &AppState,
    kitsu: &crate::held::Gate,
    removal: impl FnOnce(&AppState),
) {
    let read = kitsu_anime_detail_fails(state, "999");
    tokio::pin!(read);
    tokio::select! {
        () = kitsu.asked() => {}
        failed = &mut read => panic!("the read ended without asking Kitsu: failed={failed}"),
    }
    removal(state);
    kitsu.release();
    assert!(read.await);
}

#[tokio::test]
async fn a_404_that_arrives_after_the_show_was_deleted_marks_nothing() {
    let (_tmp, _mock, state, kitsu) = two_rows_with_a_held_404().await;

    read_999_while(&state, &kitsu, |state| {
        assert!(history_delete(state, SHOW).expect("delete"));
    })
    .await;

    assert!(!marked(&state, "999"));
}

#[tokio::test]
async fn a_404_that_arrives_after_the_history_was_cleared_marks_nothing() {
    let (_tmp, _mock, state, kitsu) = two_rows_with_a_held_404().await;

    read_999_while(&state, &kitsu, |state| history_clear(state).expect("clear")).await;

    assert!(!marked(&state, "999"));
}

#[tokio::test]
async fn a_404_that_arrives_after_another_show_was_deleted_still_marks() {
    let (_tmp, _mock, state, kitsu) = two_rows_with_a_held_404().await;

    read_999_while(&state, &kitsu, |state| {
        assert!(history_delete(state, OTHER).expect("delete"));
    })
    .await;

    assert!(marked(&state, "999"));
}

#[tokio::test]
async fn a_read_begun_after_the_removal_marks_as_any_does() {
    let (_tmp, _mock, state) = two_rows_with_a_404().await;
    assert!(history_delete(&state, SHOW).expect("delete"));

    assert!(kitsu_anime_detail_fails(&state, "999").await);

    assert!(marked(&state, "999"));
}

// A read is in flight from its first step, the cache read, not from
// the moment it reaches Kitsu: a removal that lands between the two
// took the marks of the show's ids, and the 404 that follows does not
// bring one back.

#[tokio::test]
async fn a_404_after_a_deletion_between_the_cache_read_and_kitsu_marks_nothing() {
    let (_tmp, _mock, state) = two_rows_with_a_404().await;

    let read = crate::commands::kitsu::anime_detail_past_cache(&state, "999", |state| {
        assert!(history_delete(state, SHOW).expect("delete"));
    })
    .await;

    assert!(read.is_err());
    assert!(!marked(&state, "999"));
}

// Two reads of one id can overlap: one that misses the cache and waits
// on Kitsu, and a later one served meanwhile. Kitsu serving the id
// after the waiting read began says it is not gone, whatever the
// waiting read is answered.

#[tokio::test]
async fn a_404_after_the_id_was_served_since_the_read_began_marks_nothing() {
    let (_tmp, _mock, state) = two_rows_with_a_404().await;

    let read = crate::commands::kitsu::anime_detail_past_cache(&state, "999", |state| {
        crate::commands::kitsu::warm_anime_detail_cache(state, &served("999"));
    })
    .await;

    assert!(read.is_err());
    assert!(!marked(&state, "999"));
}

// A success and a failure of one id can interleave the other way: a
// read that begins once a success is noted is newer than it, and a 404
// that read is answered stands, whatever the success goes on to do.

#[tokio::test]
async fn a_404_begun_after_a_success_was_noted_keeps_its_mark() {
    let (_tmp, _mock, state) = two_rows_with_a_404().await;

    crate::commands::kitsu_gone::note_served_then(&state, "999", |state| {
        let begun = crate::history::guard::epoch(&state.history_path);
        let gone = crate::error::AniError::Upstream { status: 404 };
        crate::commands::kitsu_gone::note_failure(state, begun, "999", &gone);
    });

    assert!(marked(&state, "999"), "the newer answer is not erased");
}

/// A detail row in the cache is Kitsu serving the id: a read it
/// answers takes a mark left beside it.
#[tokio::test]
async fn a_cached_detail_takes_a_stale_gone_mark() {
    let (_tmp, _mock, state) = two_rows_with_a_404().await;
    crate::commands::kitsu::warm_anime_detail_cache(&state, &served("999"));
    crate::cache::meta_cache_put(&state.cache_pool, "kitsu:dead:999", "1", 3600).unwrap();

    assert!(!kitsu_anime_detail_fails(&state, "999").await);

    assert!(!marked(&state, "999"));
}

// A success is published — its detail row cached, the mark taken —
// only as one step with the verdict it rests on. A read Kitsu served
// and that is still finishing (the banner backfill, the cache write)
// is older than a 404 to a read begun after Kitsu served it, so it
// leaves that newer mark standing, caches nothing a later read would
// take as Kitsu serving the id again, and answers its caller as the
// mark does: the entry is gone.

fn detail_row(state: &AppState, id: &str) -> Option<String> {
    crate::cache::meta_cache_get(
        &state.cache_pool,
        &crate::commands::kitsu::anime_detail_key(id),
    )
    .expect("detail row read")
}

fn a_404_now(state: &AppState, id: &str) {
    let begun = crate::history::guard::epoch(&state.history_path);
    let gone = crate::error::AniError::Upstream { status: 404 };
    crate::commands::kitsu_gone::note_failure(state, begun, id, &gone);
}

#[tokio::test]
async fn a_success_still_finishing_leaves_a_newer_404_standing() {
    let mock = MockServer::start().await;
    // The banner backfill asks Kitsu's mappings first; holding it there
    // holds the served read between Kitsu's answer and its cache write.
    let (hold, mappings) = crate::held::gate();
    Mock::given(method("GET"))
        .and(path("/anime/999"))
        .and(query_param("include", "mappings"))
        .respond_with(crate::held::Held::new(
            hold,
            ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "data": { "id": "999", "type": "anime", "attributes": {} },
                "included": [],
            })),
        ))
        .with_priority(1)
        .mount(&mock)
        .await;
    let mut detail: serde_json::Value = serde_json::from_slice(DETAIL_FIXTURE).expect("fixture");
    detail["data"]["attributes"]["coverImage"] = serde_json::Value::Null;
    Mock::given(method("GET"))
        .and(path("/anime/999"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "application/vnd.api+json")
                .set_body_json(detail),
        )
        .mount(&mock)
        .await;
    let tmp = tempfile::tempdir().unwrap();
    let state = state_at(tmp.path().join("history"), &mock.uri());

    let read = crate::commands::kitsu::kitsu_anime_detail(&state, "999");
    tokio::pin!(read);
    tokio::select! {
        () = mappings.asked() => {}
        served = &mut read => panic!("the read ended before the backfill asked: {served:?}"),
    }
    a_404_now(&state, "999");
    mappings.release();
    let served = read.await;

    assert!(
        served
            .as_ref()
            .is_err_and(crate::error::AniError::is_not_found_shaped),
        "the read reports the newer answer, as the mark does: {served:?}"
    );
    assert!(marked(&state, "999"), "the newer 404 stands");
    assert_eq!(detail_row(&state, "999"), None, "nothing cached over it");
}

#[tokio::test]
async fn a_404_takes_the_detail_row_beside_it() {
    let (_tmp, _mock, state) = two_rows_with_a_404().await;
    crate::commands::kitsu::warm_anime_detail_cache(&state, &served("999"));

    a_404_now(&state, "999");

    assert!(marked(&state, "999"));
    assert_eq!(detail_row(&state, "999"), None);
    assert!(
        kitsu_anime_detail_fails(&state, "999").await,
        "no cached row answers for the id"
    );
    assert!(marked(&state, "999"), "the mark outlives the next read");
}

// Kitsu serving an id takes its mark. When the mark cannot be taken
// the read does not report the id served: the detail page would load
// as live while its resume lookup still reads the id as gone.

fn refuse_mark_deletes(state: &AppState) {
    state
        .cache_pool
        .get()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER refused BEFORE DELETE ON meta_cache \
             WHEN old.key LIKE 'kitsu:dead:%' BEGIN SELECT RAISE(ABORT, 'refused'); END;",
        )
        .unwrap();
}

#[tokio::test]
async fn a_served_read_whose_mark_cannot_be_taken_fails() {
    let (_tmp, mock, state) = row_recording("12", 200).await;
    mock.reset().await;
    Mock::given(method("GET"))
        .and(path("/anime/12"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "application/vnd.api+json")
                .set_body_bytes(DETAIL_FIXTURE.to_vec()),
        )
        .mount(&mock)
        .await;
    crate::cache::meta_cache_put(&state.cache_pool, "kitsu:dead:12", "1", 3600).unwrap();
    refuse_mark_deletes(&state);

    assert!(kitsu_anime_detail_fails(&state, "12").await);
    assert!(marked(&state, "12"));
}

#[tokio::test]
async fn a_cached_read_whose_mark_cannot_be_taken_fails() {
    let (_tmp, _mock, state) = two_rows_with_a_404().await;
    crate::commands::kitsu::warm_anime_detail_cache(&state, &served("999"));
    crate::cache::meta_cache_put(&state.cache_pool, "kitsu:dead:999", "1", 3600).unwrap();
    refuse_mark_deletes(&state);

    assert!(kitsu_anime_detail_fails(&state, "999").await);
    assert!(marked(&state, "999"));
}

fn served(id: &str) -> crate::meta::kitsu::KitsuAnimeRef {
    crate::meta::kitsu::KitsuAnimeRef {
        id: id.into(),
        canonical_title: TITLE.into(),
        titles: std::collections::HashMap::new(),
        abbreviated_titles: Vec::new(),
        slug: None,
        synopsis: None,
        start_date: None,
        end_date: None,
        episode_count: Some(26),
        average_rating: None,
        subtype: None,
        status: Some("finished".into()),
        age_rating: None,
        popularity_rank: None,
        poster_image: None,
        anilist_banner: None,
        cover_image: Some(crate::meta::kitsu::KitsuCoverImage {
            tiny: None,
            small: None,
            large: None,
            original: None,
        }),
    }
}
