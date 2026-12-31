//! What a recorded watch writes, and in what order.

use super::*;
use crate::meta::kitsu::KitsuAnimeRef;
use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use wiremock::matchers::method;
use wiremock::{Mock, MockServer, ResponseTemplate};

fn state_at(dir: &Path, kitsu_uri: &str) -> AppState {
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
        kitsu: crate::meta::kitsu::KitsuClient::with_base(reqwest::Client::new(), kitsu_uri),
        config_path: dir.join("config.toml"),
        state_dir: dir.join("state"),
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

/// Seed the Kitsu detail cache so the cour guard reads `slug` for `id`
/// without a request.
fn cache_detail(state: &AppState, id: &str, slug: &str) {
    let detail = KitsuAnimeRef {
        id: id.into(),
        canonical_title: "Stone Ocean".into(),
        titles: std::collections::HashMap::new(),
        abbreviated_titles: Vec::new(),
        slug: Some(slug.into()),
        synopsis: None,
        start_date: None,
        end_date: None,
        episode_count: Some(12),
        average_rating: None,
        subtype: Some("ONA".into()),
        status: Some("finished".into()),
        age_rating: None,
        popularity_rank: None,
        poster_image: None,
        anilist_banner: None,
        cover_image: None,
    };
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &crate::commands::kitsu::anime_detail_key(id),
        &serde_json::to_string(&detail).expect("ser"),
        3600,
    )
    .expect("seed detail");
}

fn part_two() -> Watch {
    Watch {
        show_id: "hianime:stone-ocean-part-2-100".into(),
        title: "JoJo no Kimyou na Bouken Part 6: Stone Ocean Part 2".into(),
        ep_no: "1".into(),
    }
}

fn row_id(state: &AppState, show_id: &str) -> Option<String> {
    crate::history::read_all(&state.history_path)
        .expect("rows")
        .into_iter()
        .find(|r| r.id == show_id)
        .and_then(|r| r.kitsu_id)
}

/// The row and its stamp are written before the cour guard's Kitsu
/// read, so a slow or failing Kitsu neither delays the watch nor, when
/// the app closes meanwhile, loses it. The guard is read once.
#[tokio::test]
async fn a_slow_kitsu_does_not_hold_the_row_back() {
    let kitsu = MockServer::start().await;
    let (hold, gate) = crate::held::gate();
    Mock::given(method("GET"))
        .respond_with(crate::held::Held::new(hold, ResponseTemplate::new(500)))
        .expect(1)
        .mount(&kitsu)
        .await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = Arc::new(state_at(td.path(), &kitsu.uri()));
    // A title with a cour is one the guard reads Kitsu for.
    let watch = part_two();

    let mut recording = {
        let state = Arc::clone(&state);
        let watch = watch.clone();
        tokio::spawn(async move { record_watch(&state, &watch, Some("45412")).await })
    };
    guard_reading_kitsu(&gate, &mut recording).await;

    let rows = crate::history::read_all(&state.history_path).expect("rows");
    let row = rows.iter().find(|r| r.id == watch.show_id);
    assert!(row.is_some(), "the row is on disk while the guard waits");
    assert_eq!(
        row.and_then(|r| r.kitsu_id.clone()),
        None,
        "an id the guard has not judged is not on the row"
    );
    assert!(
        crate::commands::kitsu::watched_at_get(&state, &watch.show_id)
            .expect("stamp read")
            .is_some(),
        "the stamp is written while the guard waits"
    );
    gate.release();
    recording.await.expect("recording");
    // A failed read is no evidence against the pairing: the id stands.
    assert_eq!(row_id(&state, &watch.show_id).as_deref(), Some("45412"));
}

/// Returns once the recording's cour guard has its Kitsu read out on
/// `gate`; fails the test if the recording ends without one.
async fn guard_reading_kitsu(
    gate: &crate::held::Gate,
    recording: &mut tokio::task::JoinHandle<()>,
) {
    tokio::select! {
        () = gate.asked() => {}
        ended = &mut *recording => panic!("the recording ended without reading Kitsu: {ended:?}"),
    }
}

/// The Kitsu detail the guard reads, naming `slug` as the entry's,
/// held until the gate it returns is released ([`crate::held`]).
async fn serve_detail(kitsu: &MockServer, id: &str, slug: &str) -> crate::held::Gate {
    let (hold, gate) = crate::held::gate();
    let mut body: serde_json::Value = serde_json::from_slice(include_bytes!(
        "../../../tests/fixtures/kitsu/anime_one_piece_detail.json"
    ))
    .expect("fixture");
    body["data"]["id"] = serde_json::Value::from(id);
    body["data"]["attributes"]["slug"] = serde_json::Value::from(slug);
    Mock::given(method("GET"))
        .respond_with(crate::held::Held::new(
            hold,
            ResponseTemplate::new(200).set_body_json(body),
        ))
        .mount(kitsu)
        .await;
    gate
}

/// An id the guard refuses is never on the row, not even while the
/// guard waits on Kitsu: a Continue load in that window would render
/// the refused cour.
#[tokio::test]
async fn a_refused_id_is_never_on_the_row() {
    let kitsu = MockServer::start().await;
    let gate = serve_detail(&kitsu, "44294", "jojo-no-kimyou-na-bouken-stone-ocean").await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = Arc::new(state_at(td.path(), &kitsu.uri()));
    let watch = part_two();

    let mut recording = {
        let state = Arc::clone(&state);
        let watch = watch.clone();
        tokio::spawn(async move { record_watch(&state, &watch, Some("44294")).await })
    };
    guard_reading_kitsu(&gate, &mut recording).await;
    assert!(
        crate::history::read_all(&state.history_path)
            .expect("rows")
            .iter()
            .any(|r| r.id == watch.show_id),
        "the row is on disk while the guard waits"
    );
    assert_eq!(
        row_id(&state, &watch.show_id),
        None,
        "while the guard waits"
    );
    gate.release();
    recording.await.expect("recording");
    assert_eq!(row_id(&state, &watch.show_id), None, "once it refused");
}

/// A pairing the cache can already judge goes on the row in the same
/// write as the watch.
#[tokio::test]
async fn a_pairing_the_cache_accepts_goes_on_with_the_row() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    cache_detail(
        &state,
        "45412",
        "jojo-no-kimyou-na-bouken-stone-ocean-part-2",
    );
    let watch = part_two();

    record_watch(&state, &watch, Some("45412")).await;

    assert_eq!(row_id(&state, &watch.show_id).as_deref(), Some("45412"));
    assert!(kitsu
        .received_requests()
        .await
        .unwrap_or_default()
        .is_empty());
}

/// A play the cour guard refuses records no id, and a stale id the
/// row held that disagrees with the title the same way goes too —
/// the row's counterpart of the mapping the refusal drops.
#[tokio::test]
async fn a_refused_play_clears_a_stale_id_the_title_disagrees_with() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    cache_detail(&state, "44294", "jojo-no-kimyou-na-bouken-stone-ocean");
    let watch = part_two();
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: watch.show_id.clone(),
            title: watch.title.clone(),
            watched_at: None,
            kitsu_id: Some("44294".into()),
            own_number: false,
        },
    )
    .expect("seed row");

    record_watch(&state, &watch, Some("44294")).await;

    assert_eq!(row_id(&state, &watch.show_id), None);
}

/// A refused watch never takes away the id the user linked the row to:
/// the user named the show, and the stream's title doubting it is what
/// the link overrules. A guessed card linked from its player plays its
/// later episodes naming the link, and a Continue click on the linked
/// card names it too: either watch would otherwise turn the card back
/// into a guess. The mapping is still not written.
#[tokio::test]
async fn a_refused_play_keeps_the_id_the_user_linked() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    cache_detail(&state, "44294", "jojo-no-kimyou-na-bouken-stone-ocean");
    let watch = part_two();
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: watch.show_id.clone(),
            title: watch.title.clone(),
            watched_at: None,
            kitsu_id: Some("44294".into()),
            own_number: false,
        },
    )
    .expect("seed row");
    crate::commands::linked_note::record(&state, &watch.show_id, "44294").expect("note");

    record_watch(&state, &watch, Some("44294")).await;

    assert_eq!(row_id(&state, &watch.show_id).as_deref(), Some("44294"));
    assert_eq!(
        crate::commands::kitsu::allmanga_kitsu_get(&state, &watch.show_id).expect("mapping"),
        None
    );
}

/// A refused play leaves a recorded id the title agrees with.
#[tokio::test]
async fn a_refused_play_keeps_an_id_the_title_agrees_with() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    cache_detail(&state, "44294", "jojo-no-kimyou-na-bouken-stone-ocean");
    cache_detail(
        &state,
        "45412",
        "jojo-no-kimyou-na-bouken-stone-ocean-part-2",
    );
    let watch = part_two();
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: watch.show_id.clone(),
            title: watch.title.clone(),
            watched_at: None,
            kitsu_id: Some("45412".into()),
            own_number: false,
        },
    )
    .expect("seed row");

    record_watch(&state, &watch, Some("44294")).await;

    assert_eq!(row_id(&state, &watch.show_id).as_deref(), Some("45412"));
}

// — a removal while a watch is still being recorded ————————————————
//
// A recorded watch writes its row and watched-at stamp at once and the
// rest after the cour guard has read Kitsu: the mapping, and the id on
// the row.
// The frontend does not wait for it, so the user can be back on the
// home page deleting the row while that read is still out. A removal
// wins over what a watch begun before it was still going to write.

/// Everything on disk that names `show_id`: its history row, its
/// numbering offset, and any cache entry whose key or value carries
/// the id.
fn left_behind(state: &AppState, show_id: &str) -> Vec<String> {
    let mut left = Vec::new();
    let rows = crate::history::read_all(&state.history_path).expect("rows");
    if rows.iter().any(|r| r.id == show_id) {
        left.push("history row".to_owned());
    }
    let offsets = state.history_path.with_file_name("ani-gui-offsets");
    if std::fs::read_to_string(offsets)
        .unwrap_or_default()
        .contains(show_id)
    {
        left.push("numbering offset".to_owned());
    }
    for (key, body) in
        crate::cache::meta_cache_entries_prefix(&state.cache_pool, "").expect("cache")
    {
        if key.contains(show_id) || body.contains(show_id) {
            left.push(key);
        }
    }
    left
}

/// A watch of Part 2 from its own page, its recording held on the
/// guard's Kitsu read: it returns once that read is out, and the read
/// answers when the returned gate is released.
async fn recording_held_on_kitsu(
    state: &Arc<AppState>,
    kitsu: &MockServer,
) -> (tokio::task::JoinHandle<()>, crate::held::Gate) {
    let gate = serve_detail(
        kitsu,
        "45412",
        "jojo-no-kimyou-na-bouken-stone-ocean-part-2",
    )
    .await;
    let mut recording = {
        let state = Arc::clone(state);
        tokio::spawn(async move { record_watch(&state, &part_two(), Some("45412")).await })
    };
    guard_reading_kitsu(&gate, &mut recording).await;
    (recording, gate)
}

#[tokio::test]
async fn a_delete_while_the_guard_reads_kitsu_leaves_nothing_of_the_show() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = Arc::new(state_at(td.path(), &kitsu.uri()));
    let (recording, gate) = recording_held_on_kitsu(&state, &kitsu).await;

    assert!(
        crate::commands::history::history_delete(&state, &part_two().show_id).expect("delete"),
        "the row was there to delete"
    );
    gate.release();
    recording.await.expect("recording");

    assert_eq!(
        left_behind(&state, &part_two().show_id),
        Vec::<String>::new()
    );
}

#[tokio::test]
async fn a_clear_while_the_guard_reads_kitsu_leaves_nothing_of_the_show() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = Arc::new(state_at(td.path(), &kitsu.uri()));
    let (recording, gate) = recording_held_on_kitsu(&state, &kitsu).await;

    crate::commands::history::history_clear(&state).expect("clear");
    gate.release();
    recording.await.expect("recording");

    assert_eq!(
        left_behind(&state, &part_two().show_id),
        Vec::<String>::new()
    );
}

/// Only the removed show's pending writes are dropped: removing another
/// show while the guard reads Kitsu leaves this watch recorded whole —
/// the row with its id, the stamp and the mapping.
#[tokio::test]
async fn removing_another_show_leaves_a_pending_recording_whole() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = Arc::new(state_at(td.path(), &kitsu.uri()));
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: "one-piece-69".into(),
            title: "One Piece".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: false,
        },
    )
    .expect("seed another row");
    let (recording, gate) = recording_held_on_kitsu(&state, &kitsu).await;

    assert!(crate::commands::history::history_delete(&state, "one-piece-69").expect("delete"));
    gate.release();
    recording.await.expect("recording");

    let show = part_two().show_id;
    assert_eq!(row_id(&state, &show).as_deref(), Some("45412"));
    assert!(crate::commands::kitsu::watched_at_get(&state, &show)
        .expect("stamp")
        .is_some());
    assert_eq!(
        crate::commands::kitsu::allmanga_kitsu_get(&state, &show)
            .expect("mapping")
            .as_deref(),
        Some("45412")
    );
}

/// While the guard reads Kitsu the watch's row carries no Kitsu id,
/// but a removal in that window still knows the page the watch was
/// recorded from: the skip times cached under it go with the row.
#[tokio::test]
async fn a_delete_while_the_guard_reads_kitsu_takes_the_pages_skip_times() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = Arc::new(state_at(td.path(), &kitsu.uri()));
    crate::cache::meta_cache_put(&state.cache_pool, "aniskip:v2:45412:9:1", "[]", 3600)
        .expect("seed skip times");
    let (recording, gate) = recording_held_on_kitsu(&state, &kitsu).await;

    assert!(crate::commands::history::history_delete(&state, &part_two().show_id).expect("delete"));
    gate.release();
    recording.await.expect("recording");

    assert_eq!(
        crate::cache::meta_cache_get(&state.cache_pool, "aniskip:v2:45412:9:1").expect("cache"),
        None
    );
}

/// A handoff's resolve can land on another provider's key than the row
/// the user removes while it runs. The watch recorded after the spawn
/// names the page it was asked from, and a show known by that page
/// removed since the request began is not recorded under the new key.
#[tokio::test]
async fn a_handoff_whose_show_was_removed_under_another_key_records_nothing() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: "hianime:the-show-100".into(),
            title: "The Show".into(),
            watched_at: None,
            kitsu_id: Some("77".into()),
            own_number: false,
        },
    )
    .expect("seed row");
    let requested = crate::history::guard::WatchAsked::now(&state.history_path);
    assert!(
        crate::commands::history::history_delete(&state, "hianime:the-show-100").expect("delete")
    );

    let watch = Watch {
        show_id: "the-show-77".into(),
        title: "The Show".into(),
        ep_no: "1".into(),
    };
    record_watch_requested_at(&state, &watch, Some("77"), requested, None).await;

    assert_eq!(left_behind(&state, "the-show-77"), Vec::<String>::new());
}

/// Two watches of the same show from different pages overlap: A waits
/// on the guard's Kitsu read while B, whose verdict the cache already
/// has, writes and settles the row. The row and the mapping are B's;
/// A's verdict, landing after, is for a row that is no longer its.
#[tokio::test]
async fn a_later_watch_keeps_its_row_from_an_earlier_watchs_verdict() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = Arc::new(state_at(td.path(), &kitsu.uri()));
    cache_detail(
        &state,
        "45413",
        "jojo-no-kimyou-na-bouken-stone-ocean-part-2",
    );
    let (a, gate) = recording_held_on_kitsu(&state, &kitsu).await;

    record_watch(&state, &part_two(), Some("45413")).await;
    assert_eq!(
        row_id(&state, &part_two().show_id).as_deref(),
        Some("45413")
    );
    gate.release();
    a.await.expect("recording");

    assert_eq!(
        row_id(&state, &part_two().show_id).as_deref(),
        Some("45413"),
        "the row keeps the later watch's id"
    );
    assert_eq!(
        crate::commands::kitsu::allmanga_kitsu_get(&state, &part_two().show_id)
            .expect("read")
            .as_deref(),
        Some("45413"),
        "the mapping keeps the later watch's id"
    );
}

/// The refusal side of the same overlap: A's pairing is refused after
/// B has settled the row with a mapping B's own guard accepted. A's
/// verdict is about a row that is no longer its, so it does not drop
/// B's mapping, whatever A's title says of it.
#[tokio::test]
async fn a_later_watchs_mapping_survives_an_earlier_watchs_refusal() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = Arc::new(state_at(td.path(), &kitsu.uri()));
    // A, from a page whose slug names no part: refused for Part 2.
    let gate = serve_detail(&kitsu, "45412", "jojo-no-kimyou-na-bouken-stone-ocean").await;
    let mut a = {
        let state = Arc::clone(&state);
        tokio::spawn(async move { record_watch(&state, &part_two(), Some("45412")).await })
    };
    guard_reading_kitsu(&gate, &mut a).await;
    // B, under a title that names no part, from a page the cache knows.
    cache_detail(&state, "45413", "jojo-no-kimyou-na-bouken-stone-ocean");
    let b = Watch {
        title: "Stone Ocean".into(),
        ..part_two()
    };
    record_watch(&state, &b, Some("45413")).await;
    let mapping =
        || crate::commands::kitsu::allmanga_kitsu_get(&state, &part_two().show_id).expect("read");
    assert_eq!(mapping().as_deref(), Some("45413"));
    gate.release();
    a.await.expect("recording");

    assert_eq!(
        mapping().as_deref(),
        Some("45413"),
        "the later watch's mapping stands"
    );
}

/// The history row for `show_id`, as the file holds it.
fn row_of(state: &AppState, show_id: &str) -> crate::history::HistoryEntry {
    crate::history::read_all(&state.history_path)
        .expect("read history")
        .into_iter()
        .find(|e| e.id == show_id)
        .expect("row")
}

/// Two watches of one show overlap: A's request begins, then stalls —
/// on a cached stream's check, on a handoff's resolve — while B records
/// a later episode. When A reaches its write, the row and its stamp
/// are B's: a request begun before a watch was recorded does not
/// replace it.
#[tokio::test]
async fn an_earlier_request_does_not_replace_a_later_watch() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    let requested = crate::history::guard::WatchAsked::now(&state.history_path);
    let b = Watch {
        ep_no: "5".into(),
        ..part_two()
    };
    record_watch(&state, &b, None).await;
    let b_stamp = row_of(&state, &b.show_id).watched_at;
    tokio::time::sleep(Duration::from_millis(5)).await;

    let a = Watch {
        ep_no: "3".into(),
        ..part_two()
    };
    record_watch_requested_at(&state, &a, None, requested, None).await;

    let row = row_of(&state, &b.show_id);
    assert_eq!(row.ep_no, "5", "the row keeps the later watch's episode");
    assert_eq!(
        row.watched_at, b_stamp,
        "the row keeps the later watch's moment"
    );
    assert_eq!(
        crate::commands::kitsu::watched_at_get(&state, &b.show_id).expect("read"),
        b_stamp,
        "the stamp keeps the later watch's moment"
    );
}

/// What a play's resolve writes between a watch's request and its
/// recording — the row's episode, with neither a watch moment nor a
/// Kitsu id — is not another watch, and the watch still records.
#[tokio::test]
async fn a_resolve_written_while_a_watch_waits_does_not_drop_it() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    let requested = crate::history::guard::WatchAsked::now(&state.history_path);
    let watch = Watch {
        ep_no: "3".into(),
        ..part_two()
    };
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "3".into(),
            id: watch.show_id.clone(),
            title: watch.title.clone(),
            watched_at: None,
            kitsu_id: None,
            own_number: false,
        },
    )
    .expect("resolve row");

    record_watch_requested_at(&state, &watch, None, requested, None).await;

    let row = row_of(&state, &watch.show_id);
    assert_eq!(row.ep_no, "3");
    assert!(row.watched_at.is_some(), "the watch is recorded");
    assert_eq!(
        crate::commands::kitsu::watched_at_get(&state, &watch.show_id).expect("read"),
        row.watched_at
    );
}

/// A refused play keeps an id the title agrees with even when the
/// history could not be read a moment before the row's write: the id
/// the row held is read with the history held, so a read that failed
/// and recovered is never taken for a row with no id.
#[cfg(unix)]
#[tokio::test]
async fn a_history_unreadable_before_the_write_keeps_the_rows_id() {
    use std::os::unix::fs::PermissionsExt;
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    cache_detail(&state, "44294", "jojo-no-kimyou-na-bouken-stone-ocean");
    cache_detail(
        &state,
        "45412",
        "jojo-no-kimyou-na-bouken-stone-ocean-part-2",
    );
    let watch = part_two();
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: watch.show_id.clone(),
            title: watch.title.clone(),
            watched_at: None,
            kitsu_id: Some("45412".into()),
            own_number: false,
        },
    )
    .expect("seed row");
    let begun = crate::history::guard::WatchAsked::now(&state.history_path);
    // Another writer holds the history with the file unreadable, and
    // makes it readable again before letting go — once the recording
    // has come to the history and is waiting for it. A recording that
    // reached the file only after it was readable again would read it
    // whether it held the history or not, and prove nothing.
    let path = state.history_path.clone();
    let (ready, held) = std::sync::mpsc::channel();
    let holder = std::thread::spawn(move || {
        crate::history::guard::hold(&path, |_| {
            // Watched from inside the hold: a wait this holder met on
            // the way in is not the recording's.
            let queue = crate::held::queue(path.display().to_string());
            let mode = |m| std::fs::set_permissions(&path, std::fs::Permissions::from_mode(m));
            mode(0o000).expect("unreadable");
            ready.send(()).expect("ready");
            queue.joined_blocking(|| false);
            mode(0o600).expect("readable");
        });
    });
    held.recv().expect("held");

    record_watch_requested_at(&state, &watch, Some("44294"), begun, None).await;
    holder.join().expect("holder");

    assert_eq!(row_id(&state, &watch.show_id).as_deref(), Some("45412"));
}

/// Gintama Season 2 played from its own page: Kitsu's entry is
/// Gintama' under the slug `gintama-2`, which carries no cour suffix,
/// and titles it "Gintama Season 2" — the provider's card title. The
/// entry names the watch's season, so the row records its id and the
/// mapping is stored, with no Kitsu request.
#[tokio::test]
async fn a_season_kitsu_titles_as_the_provider_does_is_recorded() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    cache_titled(
        &state,
        "5971",
        "gintama-2",
        "Gintama'",
        &[
            ("en_jp", "Gintama'"),
            ("en_us", "Gintama Season 2"),
            ("ja_jp", "銀魂'"),
        ],
        &["Gintama (2011)"],
    );
    let watch = Watch {
        show_id: "hianime:gintama-season-2-1153".into(),
        title: "Gintama Season 2".into(),
        ep_no: "1".into(),
    };

    record_watch(&state, &watch, Some("5971")).await;

    assert_eq!(row_id(&state, &watch.show_id).as_deref(), Some("5971"));
    assert_eq!(
        crate::commands::kitsu::allmanga_kitsu_get(&state, &watch.show_id).expect("mapping read"),
        Some("5971".to_string())
    );
    // The show page's resume lookup finds the row by the entry's id.
    assert_eq!(resumed_from(&state, "5971"), Some(watch.show_id.clone()));
    assert!(kitsu
        .received_requests()
        .await
        .unwrap_or_default()
        .is_empty());
}

/// The row the show page for `kitsu_id` resumes from, as its lookup
/// (`/api/history/by-kitsu/:id`) answers it.
fn resumed_from(state: &AppState, kitsu_id: &str) -> Option<String> {
    crate::commands::history::history_by_kitsu(state, kitsu_id)
        .expect("resume lookup")
        .map(|r| r.id)
}

/// A Kitsu detail with its titles, cached so the guard reads it
/// without a request.
fn cache_titled(
    state: &AppState,
    id: &str,
    slug: &str,
    canonical: &str,
    titles: &[(&str, &str)],
    abbr: &[&str],
) {
    let detail = KitsuAnimeRef {
        id: id.into(),
        canonical_title: canonical.into(),
        titles: titles
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect(),
        abbreviated_titles: abbr.iter().map(|s| (*s).to_string()).collect(),
        slug: Some(slug.into()),
        synopsis: None,
        start_date: None,
        end_date: None,
        episode_count: Some(12),
        average_rating: None,
        subtype: Some("TV".into()),
        status: Some("finished".into()),
        age_rating: None,
        popularity_rank: None,
        poster_image: None,
        anilist_banner: None,
        cover_image: None,
    };
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &crate::commands::kitsu::anime_detail_key(id),
        &serde_json::to_string(&detail).expect("ser"),
        3600,
    )
    .expect("seed detail");
}

/// Stone Ocean Part 2 played from Part 1's page: Part 1's entry
/// carries no title naming Part 2, so the pairing stays refused — no
/// id on the row, no mapping, and Part 1's page offers no resume
/// from it.
#[tokio::test]
async fn another_season_s_page_play_links_nothing() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    cache_titled(
        &state,
        "44294",
        "jojo-no-kimyou-na-bouken-stone-ocean",
        "JoJo's Bizarre Adventure: Stone Ocean",
        &[
            ("en", "JoJo's Bizarre Adventure: Stone Ocean"),
            ("en_jp", "JoJo no Kimyou na Bouken: Stone Ocean"),
        ],
        &["Jojo part 6"],
    );
    let watch = Watch {
        show_id: "hianime:jojos-bizarre-adventure-stone-ocean-part-2-1464".into(),
        title: "JoJo's Bizarre Adventure Part 6: Stone Ocean Part 2".into(),
        ep_no: "1".into(),
    };

    record_watch(&state, &watch, Some("44294")).await;

    assert_eq!(row_id(&state, &watch.show_id), None);
    assert_eq!(
        crate::commands::kitsu::allmanga_kitsu_get(&state, &watch.show_id).expect("mapping read"),
        None
    );
    assert_eq!(resumed_from(&state, "44294"), None);
}

/// Slime Season 2 played from its own page stays unlinked, as before
/// the name comparison: Kitsu titles the entry "That Time I Got
/// Reincarnated as a Slime 2" and "2nd Season Part 1", never as the
/// provider does, and its slug's bare `-2` is no cour suffix. Recorded
/// in docs/deferred-work.md.
#[tokio::test]
async fn slime_season_two_s_page_play_still_links_nothing() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    cache_titled(
        &state,
        "42196",
        "tensei-shitara-slime-datta-ken-2",
        "Tensei shitara Slime Datta Ken 2",
        &[
            ("en", "That Time I Got Reincarnated as a Slime 2"),
            ("en_jp", "Tensei shitara Slime Datta Ken 2"),
        ],
        &[
            "TenSura 2",
            "Tensei Shitara Slime Datta Ken 2nd Season Part 1",
        ],
    );
    let watch = Watch {
        show_id: "hianime:that-time-i-got-reincarnated-as-a-slime-season-2-1".into(),
        title: "That Time I Got Reincarnated as a Slime Season 2".into(),
        ep_no: "1".into(),
    };

    record_watch(&state, &watch, Some("42196")).await;

    assert_eq!(row_id(&state, &watch.show_id), None);
    assert_eq!(
        crate::commands::kitsu::allmanga_kitsu_get(&state, &watch.show_id).expect("mapping read"),
        None
    );
    assert_eq!(resumed_from(&state, "42196"), None);
}

/// The show's watches are ordered by when the viewer asked for each,
/// not by when each reaches the history: a try of an older watch that
/// was already sent and lands while a newer watch's own request is out
/// — between that request's beginning and its write — is no newer
/// watch, and the newer watch is recorded over it. The row records the
/// moment the newer watch was asked for.
#[tokio::test]
async fn a_newer_watch_is_recorded_over_an_older_one_landing_while_its_request_is_out() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    // The newer watch's request begins.
    let newer = crate::history::guard::WatchAsked::now(&state.history_path);
    // The older watch, asked for a minute before, lands meanwhile.
    let older = crate::history::guard::WatchAsked {
        begun: newer.begun,
        at_ms: newer.at_ms - 60_000,
    };
    let three = Watch {
        ep_no: "3".into(),
        ..part_two()
    };
    try_record_watch_requested_at(&state, &three, None, older, None)
        .await
        .expect("the older watch");
    let four = Watch {
        ep_no: "4".into(),
        ..part_two()
    };
    try_record_watch_requested_at(&state, &four, None, newer, None)
        .await
        .expect("the newer watch");

    let row = row_of(&state, &four.show_id);
    assert_eq!(row.ep_no, "4", "the newer watch's episode");
    assert_eq!(row.watched_at, Some(newer.at_ms));
    assert_eq!(
        crate::commands::kitsu::watched_at_get(&state, &four.show_id).expect("stamp"),
        Some(newer.at_ms)
    );
}

/// The other way round: the older watch's try lands after the newer
/// watch is on the row, and records nothing over it.
#[tokio::test]
async fn an_older_watch_landing_after_a_newer_one_is_recorded_leaves_the_row() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    let newer = crate::history::guard::WatchAsked::now(&state.history_path);
    let four = Watch {
        ep_no: "4".into(),
        ..part_two()
    };
    try_record_watch_requested_at(&state, &four, None, newer, None)
        .await
        .expect("the newer watch");
    // The older watch's try, its request beginning only now.
    let older = crate::history::guard::WatchAsked {
        begun: crate::history::guard::epoch(&state.history_path),
        at_ms: newer.at_ms - 60_000,
    };
    let three = Watch {
        ep_no: "3".into(),
        ..part_two()
    };
    try_record_watch_requested_at(&state, &three, None, older, None)
        .await
        .expect("the older watch");

    let row = row_of(&state, &four.show_id);
    assert_eq!(row.ep_no, "4");
    assert_eq!(row.watched_at, Some(newer.at_ms));
}

/// A handoff is asked for before its stream resolves, which takes
/// seconds. An older watch of the show still being tried again that
/// lands during the resolve is older than the handoff, and the
/// handoff's watch, recorded once its program started, goes over it.
#[tokio::test]
async fn a_handoff_is_recorded_over_an_older_watch_landing_during_its_resolve() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    let handoff = crate::history::guard::WatchAsked::now(&state.history_path);
    let older = crate::history::guard::WatchAsked {
        begun: handoff.begun,
        at_ms: handoff.at_ms - 5_000,
    };
    let three = Watch {
        ep_no: "3".into(),
        ..part_two()
    };
    try_record_watch_requested_at(&state, &three, None, older, None)
        .await
        .expect("the older watch");
    let four = Watch {
        ep_no: "4".into(),
        ..part_two()
    };
    let unsaved = record_watch_requested_at(&state, &four, None, handoff, None).await;

    assert_eq!(unsaved, None, "the handoff's watch is on the history");
    let row = row_of(&state, &four.show_id);
    assert_eq!(row.ep_no, "4", "the handoff's episode");
    assert_eq!(row.watched_at, Some(handoff.at_ms));
}

/// A row whose moment is past the clock now was written by a clock that
/// ran ahead, since corrected. It cannot show it was watched after a
/// watch asked for now, and the watch is recorded over it.
#[tokio::test]
async fn a_row_dated_after_now_does_not_stand_over_a_watch() {
    let kitsu = MockServer::start().await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    let ahead = Watch {
        ep_no: "3".into(),
        ..part_two()
    };
    try_record_watch_requested_at(
        &state,
        &ahead,
        None,
        crate::history::guard::WatchAsked {
            begun: crate::history::guard::epoch(&state.history_path),
            at_ms: crate::history::now_ms() + 9 * 3_600_000,
        },
        None,
    )
    .await
    .expect("the watch from a clock ahead");
    let asked = crate::history::guard::WatchAsked::now(&state.history_path);
    let four = Watch {
        ep_no: "4".into(),
        ..part_two()
    };
    try_record_watch_requested_at(&state, &four, None, asked, None)
        .await
        .expect("the watch");

    let row = row_of(&state, &four.show_id);
    assert_eq!(row.ep_no, "4");
    assert_eq!(row.watched_at, Some(asked.at_ms));
}

/// The viewer links the row to another show while a watch's request is
/// out — a handoff resolving its stream. The link is the viewer's word
/// on which show the row is: the watch records its episode and moment,
/// and leaves the row's id and the show's mapping as the link left them.
#[tokio::test]
async fn a_link_saved_while_a_watch_is_out_keeps_the_rows_show() {
    let kitsu = MockServer::start().await;
    // A failed read is no evidence against the pairing: left alone, the
    // watch would put its page's id on the row.
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(500))
        .mount(&kitsu)
        .await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    let watch = part_two();
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: watch.show_id.clone(),
            title: watch.title.clone(),
            watched_at: None,
            kitsu_id: None,
            own_number: true,
        },
    )
    .expect("the row");
    let asked = crate::history::guard::WatchAsked::now(&state.history_path);
    crate::history::guard::hold(&state.history_path, |held| {
        let ticket = held.link_ticket();
        held.set_kitsu_id(&watch.show_id, Some("999".into()))?;
        held.linked(ticket, &watch.show_id);
        Ok::<_, crate::error::AniError>(())
    })
    .expect("the link");

    let three = Watch {
        ep_no: "3".into(),
        ..watch.clone()
    };
    try_record_watch_requested_at(&state, &three, Some("45412"), asked, None)
        .await
        .expect("the watch");

    let row = row_of(&state, &watch.show_id);
    assert_eq!(row.ep_no, "3", "the watch's episode");
    assert_eq!(row.watched_at, Some(asked.at_ms));
    assert_eq!(row.kitsu_id.as_deref(), Some("999"), "the link's show");
    assert_ne!(
        crate::commands::kitsu::allmanga_kitsu_get(&state, &watch.show_id)
            .expect("mapping")
            .as_deref(),
        Some("45412"),
        "no mapping to the page the link replaced"
    );
}

/// The app's own player tries a watch again over a minute, each try a
/// request of its own. A link the viewer saved between the tries is
/// still newer than the watch, asked for at its first try: the next try
/// keeps the row's show as well.
#[tokio::test]
async fn a_link_saved_between_a_watchs_tries_keeps_the_rows_show() {
    let kitsu = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(500))
        .mount(&kitsu)
        .await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    let watch = part_two();
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: watch.show_id.clone(),
            title: watch.title.clone(),
            watched_at: None,
            kitsu_id: None,
            own_number: true,
        },
    )
    .expect("the row");
    let first_asked = crate::history::now_ms() - 30_000;
    crate::history::guard::hold(&state.history_path, |held| {
        let ticket = held.link_ticket();
        held.set_kitsu_id(&watch.show_id, Some("999".into()))?;
        held.linked(ticket, &watch.show_id);
        Ok::<_, crate::error::AniError>(())
    })
    .expect("the link");
    // The next try: its request begins after the link.
    let asked = crate::history::guard::WatchAsked::asked(&state.history_path, first_asked);

    let three = Watch {
        ep_no: "3".into(),
        ..watch.clone()
    };
    try_record_watch_requested_at(&state, &three, Some("45412"), asked, None)
        .await
        .expect("the watch");

    let row = row_of(&state, &watch.show_id);
    assert_eq!(row.ep_no, "3");
    assert_eq!(row.kitsu_id.as_deref(), Some("999"), "the link's show");
}

/// A link saved while the clock ran a day ahead, the clock corrected
/// since. A watch the viewer asks for after the link is newer than it,
/// though its moment reads earlier than the link's: it records its
/// show on the row, and the show's mapping, as any watch after a link
/// does. A link moment later than now proves nothing, as a row's does.
#[tokio::test]
async fn a_link_saved_while_the_clock_ran_ahead_does_not_hold_later_watches() {
    let kitsu = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(500))
        .mount(&kitsu)
        .await;
    let td = tempfile::tempdir().expect("tempdir");
    let state = state_at(td.path(), &kitsu.uri());
    let watch = part_two();
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: watch.show_id.clone(),
            title: watch.title.clone(),
            watched_at: None,
            kitsu_id: None,
            own_number: true,
        },
    )
    .expect("the row");
    let a_day_ahead = crate::history::now_ms() + 86_400_000;
    crate::history::guard::hold(&state.history_path, |held| {
        let ticket = held.link_ticket();
        held.set_kitsu_id(&watch.show_id, Some("999".into()))?;
        held.linked_at(ticket, &watch.show_id, a_day_ahead);
        Ok::<_, crate::error::AniError>(())
    })
    .expect("the link");
    // Asked for after the link: its request begins after it.
    let asked = crate::history::guard::WatchAsked::now(&state.history_path);

    let three = Watch {
        ep_no: "3".into(),
        ..watch.clone()
    };
    try_record_watch_requested_at(&state, &three, Some("45412"), asked, None)
        .await
        .expect("the watch");

    let row = row_of(&state, &watch.show_id);
    assert_eq!(row.ep_no, "3");
    assert_eq!(row.kitsu_id.as_deref(), Some("45412"), "the watch's show");
    assert_eq!(
        crate::commands::kitsu::allmanga_kitsu_get(&state, &watch.show_id)
            .expect("mapping")
            .as_deref(),
        Some("45412"),
        "the watch's mapping"
    );
}
