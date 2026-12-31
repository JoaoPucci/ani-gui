//! Tests for `crate::commands::account_edit`. Extracted via `#[path]`
//! so the test ccn doesn't pile onto the command file's CRAP budget —
//! per `project_crap_inline_test_gotcha`.
//!
//! The happy paths drive the real `update_entry`/`current_entry`/
//! `delete_entry`/`me` round-trips against a wiremock-backed MAL
//! provider injected into the `*_via` seams, so the explicit-edit
//! command bodies are covered without touching the live host.

use std::sync::Arc;

use super::{get_entry, get_entry_via, remove_entry_via, set_entry, set_entry_via};
use crate::account::provider::{EntryUpdate, ProviderKind, Tokens};
use crate::account::status::ListStatus;
use crate::app::AppState;
use crate::meta::mal_user::{MalProvider, MalRefreshState};

/// `AppState` whose Kitsu client points at `kitsu_uri` (a wiremock
/// server) so id resolution can be exercised.
fn state_with_kitsu(kitsu_uri: &str) -> crate::scratch::Scratch<Arc<AppState>> {
    let dirs = crate::scratch::dir();
    let state = Arc::new(AppState {
        secret: crate::proxy::AppSecret::random(),
        sessions: crate::proxy::SessionTable::new(),
        proxy_http: reqwest::Client::new(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: reqwest::Client::new(),
        proxy_origin: crate::proxy::ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: dirs.history(),
        providers: crate::provider_set::ProviderSet::for_tests(),
        image_cache_dir: dirs.images(),
        cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
        kitsu: crate::meta::kitsu::KitsuClient::with_base(reqwest::Client::new(), kitsu_uri),
        config_path: dirs.config(),
        state_dir: dirs.state(),
        internal_secret: crate::account::InternalSecret::random(),
        mal_refresh: MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        ids_reads: crate::commands::IdsReads::new(),
        detail_reads: crate::commands::DetailReads::new(),
        fill_lookups: crate::commands::FillLookups::new(),
        flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    });
    dirs.hold(state)
}

/// A MAL provider pointed at a wiremock server.
fn mal_provider(api_uri: &str) -> MalProvider {
    MalProvider::with_bases(
        reqwest::Client::new(),
        api_uri.to_string(),
        "http://unused-token".to_string(),
        MalRefreshState::new(),
    )
}

fn test_tokens() -> Tokens {
    Tokens {
        access_token: "t".into(),
        refresh_token: None,
        expires_at_epoch_s: i64::MAX,
    }
}

/// Kitsu `/anime/12` → MAL id 21 (the happy-path mapping).
const KITSU_MAL_MAPPING_BODY: &str = r#"{
    "data": { "id": "12", "type": "anime", "attributes": { "canonicalTitle": "One Piece" } },
    "included": [{
        "id": "1175",
        "type": "mappings",
        "attributes": { "externalSite": "myanimelist/anime", "externalId": "21" }
    }]
}"#;

async fn mappable_kitsu() -> wiremock::MockServer {
    use wiremock::matchers::{method, path};
    let kitsu = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/12"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(KITSU_MAL_MAPPING_BODY))
        .mount(&kitsu)
        .await;
    kitsu
}

/// Kitsu `/anime/999` with empty `included` → no MAL mapping → the
/// explicit commands short-circuit before any upstream provider call.
async fn unmappable_kitsu() -> wiremock::MockServer {
    use wiremock::matchers::{method, path};
    let kitsu = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/999"))
        .respond_with(
            wiremock::ResponseTemplate::new(200)
                .set_body_string(r#"{"data":{"id":"999","type":"anime"},"included":[]}"#),
        )
        .mount(&kitsu)
        .await;
    kitsu
}

/// Mount MAL `/users/@me` so the folded cache write-through resolves an
/// owner id (4242) and the upsert/delete-row line runs.
async fn mount_mal_me(server: &wiremock::MockServer) {
    use wiremock::matchers::{method, path};
    wiremock::Mock::given(method("GET"))
        .and(path("/users/@me"))
        .respond_with(
            wiremock::ResponseTemplate::new(200).set_body_string(r#"{"id":4242,"name":"shiro"}"#),
        )
        .mount(server)
        .await;
}

// ─── Skip-path: unmappable show short-circuits before any write ──────

#[tokio::test]
async fn set_entry_skips_unmappable_show_without_writing() {
    // Exercises the public wrapper: provider_for_kind builds the real MAL
    // provider, but resolve_native_media_id returns None first, so
    // update_entry is never reached (a stray write would surface as
    // Network/Upstream, not Ok(None)).
    let kitsu = unmappable_kitsu().await;
    let state = state_with_kitsu(&kitsu.uri());
    let got = set_entry(
        &state,
        ProviderKind::MyAnimeList,
        &test_tokens(),
        "999",
        EntryUpdate {
            progress_episodes: Some(3),
            ..Default::default()
        },
    )
    .await
    .expect("set ok");
    assert!(got.is_none(), "unmappable show must short-circuit to None");
}

#[tokio::test]
async fn get_entry_returns_none_for_unmappable_show() {
    let kitsu = unmappable_kitsu().await;
    let state = state_with_kitsu(&kitsu.uri());
    let got = get_entry(&state, ProviderKind::MyAnimeList, &test_tokens(), "999")
        .await
        .expect("get ok");
    assert!(got.is_none(), "unmappable show has no current entry");
}

// ─── Happy-path: injected wiremock provider covers the round-trips ───

#[tokio::test]
async fn get_entry_via_reads_live_current_entry() {
    use wiremock::matchers::{method, path, query_param};
    let kitsu = mappable_kitsu().await;
    let mal = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/21"))
        .and(query_param("fields", "my_list_status"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(
            r#"{"id":21,"my_list_status":{"status":"watching","num_episodes_watched":5}}"#,
        ))
        .mount(&mal)
        .await;
    let state = state_with_kitsu(&kitsu.uri());
    let provider = mal_provider(&mal.uri());
    let got = get_entry_via(
        &state,
        ProviderKind::MyAnimeList,
        &provider,
        &test_tokens(),
        "12",
    )
    .await
    .expect("get ok")
    .expect("on the list");
    assert_eq!(got.status, ListStatus::Watching);
    assert_eq!(got.progress_episodes, 5);
}

#[tokio::test]
async fn get_entry_via_waits_for_an_in_flight_write_on_the_same_show() {
    // A mark-watched sync holds the per-show lock
    // while it reconciles and writes the newer progress. The editor's seed
    // read must take the SAME lock, or it can read a value mid-overwrite —
    // and a later explicit Save would then force-write that stale value back
    // over the just-synced higher one. Proven here by holding the show lock
    // (as the in-flight sync would) and asserting the read can't complete
    // until it's released.
    use wiremock::matchers::{method, path, query_param};
    let kitsu = mappable_kitsu().await;
    let mal = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/21"))
        .and(query_param("fields", "my_list_status"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(
            r#"{"id":21,"my_list_status":{"status":"watching","num_episodes_watched":5}}"#,
        ))
        .mount(&mal)
        .await;
    let state = state_with_kitsu(&kitsu.uri());
    let provider = mal_provider(&mal.uri());
    let tokens = test_tokens();
    // Hold the per-show write lock keyed on the Kitsu id ("12"), as a
    // mark-watched sync does before it resolves the native id. The seed
    // read must take the SAME lock before its own resolve, so it blocks.
    let show_lock = state
        .account_write_locks
        .for_show(ProviderKind::MyAnimeList, "12");
    let guard = show_lock.lock().await;
    // Queued behind the lock, not merely not there yet: a read that
    // has not reached the lock has not read either, and proves
    // nothing.
    let queue = crate::held::queue(crate::held::lock_key(&*show_lock));
    tokio::select! {
        () = queue.joined() => {}
        _ = get_entry_via(&state, ProviderKind::MyAnimeList, &provider, &tokens, "12") => {
            panic!("get_entry_via read the entry while the show's write lock was held");
        }
    }
    // Releasing the lock lets the queued read settle and return the entry.
    drop(guard);
    let got = get_entry_via(&state, ProviderKind::MyAnimeList, &provider, &tokens, "12")
        .await
        .expect("get ok")
        .expect("on the list");
    assert_eq!(got.progress_episodes, 5);
}

#[tokio::test]
async fn set_entry_via_writes_explicit_lower_progress_verbatim() {
    // The editor can correct an over-count downward. set_entry_via does
    // NOT read current first (no monotonic reconcile), so the lower value
    // is PATCHed as-is; the returned entry echoes it and the forced cache
    // write-through (via the mocked /users/@me) records it.
    use wiremock::matchers::{body_string_contains, method, path};
    let kitsu = mappable_kitsu().await;
    let mal = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("PATCH"))
        .and(path("/anime/21/my_list_status"))
        .and(body_string_contains("num_watched_episodes=3"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(
            r#"{"status":"watching","num_episodes_watched":3,"is_rewatching":false}"#,
        ))
        .mount(&mal)
        .await;
    mount_mal_me(&mal).await;
    let state = state_with_kitsu(&kitsu.uri());
    let provider = mal_provider(&mal.uri());
    let entry = set_entry_via(
        &state,
        ProviderKind::MyAnimeList,
        &provider,
        &test_tokens(),
        "12",
        EntryUpdate {
            progress_episodes: Some(3),
            ..Default::default()
        },
    )
    .await
    .expect("set ok")
    .expect("mapped + written");
    assert_eq!(entry.progress_episodes, 3, "explicit lower value written");
}

#[tokio::test]
async fn remove_entry_via_deletes_then_drops_cache_row() {
    use wiremock::matchers::{method, path};
    let kitsu = mappable_kitsu().await;
    let mal = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("DELETE"))
        .and(path("/anime/21/my_list_status"))
        .respond_with(wiremock::ResponseTemplate::new(200))
        .mount(&mal)
        .await;
    mount_mal_me(&mal).await;
    let state = state_with_kitsu(&kitsu.uri());
    let provider = mal_provider(&mal.uri());
    let removed = remove_entry_via(
        &state,
        ProviderKind::MyAnimeList,
        &provider,
        &test_tokens(),
        "12",
    )
    .await
    .expect("remove ok");
    assert!(removed, "a mapped show is removed");
}

#[tokio::test]
async fn remove_entry_via_treats_a_failed_delete_as_removed_when_the_entry_is_gone() {
    // AniList doesn't report an already-absent row
    // as Upstream{404} — its delete fails at the row-id lookup (a
    // parse/GraphQL error). So the idempotency check can't key off 404;
    // instead, on ANY delete error, confirm with a live read — if the
    // show is no longer on the list, the delete's goal is already met.
    // Modelled here with a generic 500 delete + a current_entry that
    // reports the show absent.
    use wiremock::matchers::{method, path, query_param};
    let kitsu = mappable_kitsu().await;
    let mal = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("DELETE"))
        .and(path("/anime/21/my_list_status"))
        .respond_with(wiremock::ResponseTemplate::new(500))
        .mount(&mal)
        .await;
    // Live read confirms it's gone (no my_list_status → None).
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/21"))
        .and(query_param("fields", "my_list_status"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(r#"{"id":21}"#))
        .mount(&mal)
        .await;
    mount_mal_me(&mal).await;
    let state = state_with_kitsu(&kitsu.uri());
    let provider = mal_provider(&mal.uri());
    let removed = remove_entry_via(
        &state,
        ProviderKind::MyAnimeList,
        &provider,
        &test_tokens(),
        "12",
    )
    .await
    .expect("a delete error must not surface when the entry is already gone");
    assert!(removed, "an already-gone entry reports removed");
}

#[tokio::test]
async fn remove_entry_via_propagates_a_delete_error_when_the_entry_is_still_present() {
    // The flip side: a genuine failure (the show is still on the list)
    // must propagate, not be silently swallowed.
    use wiremock::matchers::{method, path, query_param};
    let kitsu = mappable_kitsu().await;
    let mal = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("DELETE"))
        .and(path("/anime/21/my_list_status"))
        .respond_with(wiremock::ResponseTemplate::new(500))
        .expect(1)
        .mount(&mal)
        .await;
    // Live read shows it's STILL on the list → the failure is real.
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/21"))
        .and(query_param("fields", "my_list_status"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(
            r#"{"id":21,"my_list_status":{"status":"watching","num_episodes_watched":3}}"#,
        ))
        .expect(1)
        .mount(&mal)
        .await;
    mount_mal_me(&mal).await;
    let state = state_with_kitsu(&kitsu.uri());
    let provider = mal_provider(&mal.uri());
    let res = remove_entry_via(
        &state,
        ProviderKind::MyAnimeList,
        &provider,
        &test_tokens(),
        "12",
    )
    .await;
    assert!(
        matches!(
            res,
            Err(crate::error::AniError::Upstream { status: 500, .. })
        ),
        "the original delete failure must propagate: {res:?}"
    );
}

#[tokio::test]
async fn remove_entry_via_treats_a_404_delete_as_already_removed() {
    // The title was already gone upstream (MAL 404 —
    // the user double-clicked Remove, or removed it in another client).
    // The DELETE route is documented idempotent, so once the live read
    // confirms it's absent the call returns true and drops the cache row.
    use wiremock::matchers::{method, path, query_param};
    let kitsu = mappable_kitsu().await;
    let mal = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("DELETE"))
        .and(path("/anime/21/my_list_status"))
        .respond_with(wiremock::ResponseTemplate::new(404))
        .mount(&mal)
        .await;
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/21"))
        .and(query_param("fields", "my_list_status"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(r#"{"id":21}"#))
        .mount(&mal)
        .await;
    mount_mal_me(&mal).await;
    let state = state_with_kitsu(&kitsu.uri());
    let provider = mal_provider(&mal.uri());
    let removed = remove_entry_via(
        &state,
        ProviderKind::MyAnimeList,
        &provider,
        &test_tokens(),
        "12",
    )
    .await
    .expect("a 404 delete must not surface as an error");
    assert!(removed, "an already-removed title still reports removed");
}

/// An edit with nothing in it makes no request: MAL's PATCH upserts, so
/// an empty one would create a row of MAL's defaults on a show not on
/// the list. The edit is a no-op, not a failure.
#[tokio::test]
async fn set_entry_via_sends_nothing_for_an_empty_edit() {
    use wiremock::matchers::method;
    let kitsu = mappable_kitsu().await;
    let mal = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("PATCH"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(
            r#"{"status":"watching","num_episodes_watched":0,"is_rewatching":false}"#,
        ))
        .expect(0)
        .mount(&mal)
        .await;
    mount_mal_me(&mal).await;
    let state = state_with_kitsu(&kitsu.uri());
    let provider = mal_provider(&mal.uri());
    let got = set_entry_via(
        &state,
        ProviderKind::MyAnimeList,
        &provider,
        &test_tokens(),
        "12",
        EntryUpdate::default(),
    )
    .await
    .expect("a no-op, not a failure");
    assert!(got.is_none());
}

// ─── A disconnect while a write is out ─────────────────────────────────

/// MAL's answer to the editor's PATCH for MAL 21.
fn mal_patch_answer() -> wiremock::ResponseTemplate {
    wiremock::ResponseTemplate::new(200)
        .set_body_string(r#"{"status":"watching","num_episodes_watched":3,"is_rewatching":false}"#)
}

/// MAL answering the editor's PATCH for MAL 21 — held until `hold`'s
/// gate is released, when there is one — and `/users/@me`.
async fn mount_mal_patch(mal: &wiremock::MockServer, hold: Option<crate::held::Hold>) {
    use wiremock::matchers::{method, path};
    let patch = wiremock::Mock::given(method("PATCH")).and(path("/anime/21/my_list_status"));
    match hold {
        Some(hold) => {
            patch
                .respond_with(crate::held::Held::new(hold, mal_patch_answer()))
                .mount(mal)
                .await;
        }
        None => patch.respond_with(mal_patch_answer()).mount(mal).await,
    }
    mount_mal_me(mal).await;
}

fn cached_rows(state: &AppState) -> usize {
    crate::account::cache::list_entries(&state.cache_pool, ProviderKind::MyAnimeList, "4242")
        .expect("cache read")
        .len()
}

#[tokio::test]
async fn a_save_that_lands_after_a_disconnect_does_not_put_the_account_back_in_the_cache() {
    // The user disconnects MAL while an editor save is out: the
    // disconnect purges the account's cached list, and the save's
    // answer arriving afterwards must not write a row for it again.
    let kitsu = mappable_kitsu().await;
    // The server first, so the gate goes first however the test ends.
    let mal = wiremock::MockServer::start().await;
    let (hold, gate) = crate::held::gate();
    mount_mal_patch(&mal, Some(hold)).await;
    let state = state_with_kitsu(&kitsu.uri());
    let provider = mal_provider(&mal.uri());
    let tokens = test_tokens();
    let save = set_entry_via(
        &state,
        ProviderKind::MyAnimeList,
        &provider,
        &tokens,
        "12",
        EntryUpdate {
            progress_episodes: Some(3),
            ..Default::default()
        },
    );
    // The disconnect lands while the PATCH is at MAL: held there until
    // the purge is done.
    let disconnect = async {
        gate.asked().await;
        crate::commands::account::clear_cache(&state, ProviderKind::MyAnimeList, "4242")
            .expect("purge");
        gate.release();
    };
    let (saved, ()) = tokio::join!(save, disconnect);
    saved.expect("the tracker took the write");
    assert_eq!(
        cached_rows(&state),
        0,
        "the disconnected account's row came back"
    );
}

#[tokio::test]
async fn a_save_started_after_a_reconnect_is_cached_again() {
    // A disconnect does not stop the cache for good: the account
    // connected again writes through as before.
    let kitsu = mappable_kitsu().await;
    let mal = wiremock::MockServer::start().await;
    mount_mal_patch(&mal, None).await;
    let state = state_with_kitsu(&kitsu.uri());
    crate::commands::account::clear_cache(&state, ProviderKind::MyAnimeList, "4242")
        .expect("purge");
    let provider = mal_provider(&mal.uri());
    let tokens = test_tokens();
    set_entry_via(
        &state,
        ProviderKind::MyAnimeList,
        &provider,
        &tokens,
        "12",
        EntryUpdate {
            progress_episodes: Some(3),
            ..Default::default()
        },
    )
    .await
    .expect("saved");
    assert_eq!(cached_rows(&state), 1);
}

#[tokio::test]
async fn a_save_waiting_on_its_show_lock_through_a_disconnect_does_not_put_the_account_back() {
    // The save arrives while another write of the show holds the lock;
    // the user disconnects while it waits. Its request began before the
    // purge, so its answer must not write the account back.
    let kitsu = mappable_kitsu().await;
    let mal = wiremock::MockServer::start().await;
    mount_mal_patch(&mal, None).await;
    let state = state_with_kitsu(&kitsu.uri());
    let provider = mal_provider(&mal.uri());
    let tokens = test_tokens();
    let lock = state
        .account_write_locks
        .for_show(ProviderKind::MyAnimeList, "12");
    let guard = lock.lock().await;
    // Queued behind the lock: the save has arrived, and noted its
    // epoch, before the purge.
    let queue = crate::held::queue(crate::held::lock_key(&*lock));
    let save = set_entry_via(
        &state,
        ProviderKind::MyAnimeList,
        &provider,
        &tokens,
        "12",
        EntryUpdate {
            progress_episodes: Some(3),
            ..Default::default()
        },
    );
    let disconnect = async {
        queue.joined().await;
        crate::commands::account::clear_cache(&state, ProviderKind::MyAnimeList, "4242")
            .expect("purge");
        drop(guard);
    };
    let (saved, ()) = tokio::join!(save, disconnect);
    saved.expect("the tracker took the write");
    assert_eq!(
        cached_rows(&state),
        0,
        "the disconnected account's row came back"
    );
}

// The write may spend the tracker's last allowance. No profile request
// after it may decide whether Home learns about the successful mutation.
async fn edit_at_the_end_of_the_allowance(removal: bool, profile_refused: bool, progress: bool) {
    use std::sync::atomic::{AtomicBool, Ordering};
    use wiremock::matchers::{method, path};
    let kitsu = mappable_kitsu().await;
    let mal = wiremock::MockServer::start().await;
    let state = state_with_kitsu(&kitsu.uri());
    let kind = ProviderKind::MyAnimeList;
    let planned = crate::account::provider::ListEntry {
        provider: kind,
        media_id: crate::account::provider::ProviderMediaId(21),
        mal_id: Some(21),
        status: ListStatus::Planning,
        progress_episodes: 0,
        score_0_to_100: None,
        updated_at_epoch_s: 1,
        title: "One Piece".into(),
    };
    crate::account::cache::write_entries(&state.cache_pool, kind, "4242", &[planned]).unwrap();
    let mutated = Arc::new(AtomicBool::new(false));
    let wrote = mutated.clone();
    wiremock::Mock::given(method(if removal { "DELETE" } else { "PATCH" }))
        .and(path("/anime/21/my_list_status"))
        .respond_with(move |_: &wiremock::Request| {
            wrote.store(true, Ordering::SeqCst);
            if removal {
                wiremock::ResponseTemplate::new(200)
            } else {
                mal_patch_answer()
            }
        })
        .mount(&mal)
        .await;
    let wrote = mutated.clone();
    wiremock::Mock::given(method("GET"))
        .and(path("/users/@me"))
        .respond_with(move |_: &wiremock::Request| {
            if profile_refused || wrote.load(Ordering::SeqCst) {
                wiremock::ResponseTemplate::new(429).insert_header("retry-after", "1")
            } else {
                wiremock::ResponseTemplate::new(200)
                    .set_body_string(r#"{"id":4242,"name":"shiro"}"#)
            }
        })
        .mount(&mal)
        .await;
    let provider = mal_provider(&mal.uri());
    let result = if progress {
        crate::commands::account::write_through(
            &state,
            kind,
            &provider,
            &test_tokens(),
            crate::account::provider::ProviderMediaId(21),
            EntryUpdate {
                status: Some(ListStatus::Watching),
                progress_episodes: Some(3),
                ..Default::default()
            },
            state.account_write_locks.epochs.current(kind),
        )
        .await
        .map(|_| ())
    } else if removal {
        remove_entry_via(&state, kind, &provider, &test_tokens(), "12")
            .await
            .map(|_| ())
    } else {
        set_entry_via(
            &state,
            kind,
            &provider,
            &test_tokens(),
            "12",
            EntryUpdate {
                status: Some(ListStatus::Watching),
                progress_episodes: Some(3),
                ..Default::default()
            },
        )
        .await
        .map(|_| ())
    };
    if profile_refused {
        assert!(
            result.is_err(),
            "a refused owner read must be retried before mutating the tracker"
        );
        assert!(
            !mutated.load(Ordering::SeqCst),
            "the tracker changed without a cache owner"
        );
    } else {
        result.expect("tracker took the mutation");
        let rows = crate::account::cache::list_entries(&state.cache_pool, kind, "4242").unwrap();
        assert!(
            rows.iter().all(|r| r.status != ListStatus::Planning),
            "Home kept the removed/planning row after a successful write"
        );
        assert_eq!(rows.len(), usize::from(!removal));
    }
}

#[tokio::test]
async fn removal_updates_home_before_any_further_profile_request_can_be_refused() {
    edit_at_the_end_of_the_allowance(true, false, false).await;
}
#[tokio::test]
async fn save_updates_home_before_any_further_profile_request_can_be_refused() {
    edit_at_the_end_of_the_allowance(false, false, false).await;
}
#[tokio::test]
async fn removal_waits_for_a_cache_owner_before_changing_the_tracker() {
    edit_at_the_end_of_the_allowance(true, true, false).await;
}
#[tokio::test]
async fn save_waits_for_a_cache_owner_before_changing_the_tracker() {
    edit_at_the_end_of_the_allowance(false, true, false).await;
}

#[tokio::test]
async fn progress_updates_home_before_any_further_profile_request_can_be_refused() {
    edit_at_the_end_of_the_allowance(false, false, true).await;
}
#[tokio::test]
async fn progress_waits_for_a_cache_owner_before_changing_the_tracker() {
    edit_at_the_end_of_the_allowance(false, true, true).await;
}

async fn stale_list_cannot_replace_an_edit(removal: bool) {
    use wiremock::matchers::{method, path};
    let kitsu = mappable_kitsu().await;
    let mal = wiremock::MockServer::start().await;
    let list_server = wiremock::MockServer::start().await;
    // The list read goes out before the edit and answers after it: the
    // edited show as it stood before, beside a show planned on the
    // website meanwhile. The read is sent once, however the edit lands.
    let unrelated = r#"{"node":{"id":22,"title":"Website addition"},"list_status":{"status":"plan_to_watch","num_episodes_watched":0,"score":0,"updated_at":"2024-01-02T00:00:00+00:00"}}"#;
    let stale = r#"{"node":{"id":21,"title":"One Piece"},"list_status":{"status":"plan_to_watch","num_episodes_watched":0,"score":0,"updated_at":"2024-01-01T00:00:00+00:00"}}"#;
    let (hold, gate) = crate::held::gate();
    wiremock::Mock::given(method("GET"))
        .and(path("/users/@me/animelist"))
        .respond_with(crate::held::Held::new(
            hold,
            wiremock::ResponseTemplate::new(200)
                .set_body_string(format!(r#"{{"data":[{stale},{unrelated}],"paging":{{}}}}"#)),
        ))
        .expect(1)
        .mount(&list_server)
        .await;
    mount_mal_patch(&mal, None).await;
    wiremock::Mock::given(method("DELETE"))
        .and(path("/anime/21/my_list_status"))
        .respond_with(wiremock::ResponseTemplate::new(200))
        .mount(&mal)
        .await;
    let state = state_with_kitsu(&kitsu.uri());
    let provider = mal_provider(&mal.uri());
    let kind = ProviderKind::MyAnimeList;
    let tokens = test_tokens();
    let list_provider = mal_provider(&list_server.uri());
    let read = crate::commands::account::list_all_and_cache_via(
        &state,
        kind,
        &list_provider,
        &tokens,
        "4242",
    );
    let edit = async {
        tokio::time::timeout(std::time::Duration::from_secs(5), gate.asked())
            .await
            .expect("the first list request reached its hold");
        if removal {
            remove_entry_via(&state, kind, &provider, &tokens, "12")
                .await
                .unwrap();
        } else {
            set_entry_via(
                &state,
                kind,
                &provider,
                &tokens,
                "12",
                EntryUpdate {
                    status: Some(ListStatus::Watching),
                    progress_episodes: Some(3),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        }
        gate.release();
    };
    let (read, ()) = tokio::join!(read, edit);
    let read = read.expect("the refresh caches what the edit did not touch");
    assert!(
        read.iter().any(|row| row.media_id.0 == 22),
        "the refresh lost the unrelated website addition"
    );
    let rows = crate::account::cache::list_entries(&state.cache_pool, kind, "4242").unwrap();
    assert_eq!(
        rows.len(),
        1 + usize::from(!removal),
        "the refresh must preserve the edit and cache the unrelated website addition"
    );
    assert!(
        rows.iter().any(|row| row.media_id.0 == 22),
        "website addition missing from cache"
    );
    assert!(
        rows.iter()
            .filter(|row| row.media_id.0 == 21)
            .all(|row| row.status == ListStatus::Watching && row.progress_episodes == 3),
        "old snapshot undid the save"
    );
}
#[tokio::test]
async fn a_list_refresh_started_before_removal_cannot_resurrect_the_removed_show() {
    stale_list_cannot_replace_an_edit(true).await;
}
#[tokio::test]
async fn a_list_refresh_started_before_save_cannot_undo_the_saved_status() {
    stale_list_cannot_replace_an_edit(false).await;
}

// ─── The cache's owner, asked once per bearer ──────────────────────────

#[tokio::test]
async fn a_save_files_its_row_once_the_bearer_s_user_is_known_even_when_the_lookup_is_refused() {
    // A held save lands right as the tracker's cool-down ends, when the
    // lookup of the bearer's user is the likeliest request to be refused.
    // The bearer's user was learned before — by the Watch Later row's
    // cached read, by an earlier save — so the write-through still files
    // the row, and the row on screen can show the write.
    use wiremock::matchers::{method, path};
    let kitsu = mappable_kitsu().await;
    let mal = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("PATCH"))
        .and(path("/anime/21/my_list_status"))
        .respond_with(mal_patch_answer())
        .mount(&mal)
        .await;
    wiremock::Mock::given(method("GET"))
        .and(path("/users/@me"))
        .respond_with(
            wiremock::ResponseTemplate::new(200).set_body_string(r#"{"id":4242,"name":"shiro"}"#),
        )
        .up_to_n_times(1)
        .mount(&mal)
        .await;
    wiremock::Mock::given(method("GET"))
        .and(path("/users/@me"))
        .respond_with(wiremock::ResponseTemplate::new(429).insert_header("retry-after", "30"))
        .mount(&mal)
        .await;
    let state = state_with_kitsu(&kitsu.uri());
    let provider = mal_provider(&mal.uri());
    let tokens = test_tokens();
    // The row's cached read learns who the bearer is.
    assert_eq!(
        crate::commands::account_owner::OwnerMemo::owner(
            &state.account_write_locks.owners,
            ProviderKind::MyAnimeList,
            &provider,
            &tokens,
        )
        .await
        .expect("owner"),
        "4242"
    );
    set_entry_via(
        &state,
        ProviderKind::MyAnimeList,
        &provider,
        &tokens,
        "12",
        EntryUpdate {
            progress_episodes: Some(3),
            ..Default::default()
        },
    )
    .await
    .expect("the tracker took the write")
    .expect("mapped + written");
    assert_eq!(cached_rows(&state), 1, "the written row is in the cache");
}

// Writes for a bearer whose user is already known: their own file.
#[path = "account_owner_known_test.rs"]
mod owner_known;

// Staleness cases that pair a full-list refresh with a write: their own
// file, so this one stays readable.
#[path = "account_staleness_test.rs"]
mod staleness;
