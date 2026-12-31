//! Every route that takes a Kitsu id from the renderer decides at its
//! boundary whether the value is one. A required id that is not one
//! answers 400 `invalid_kitsu_id` before anything is read, written or
//! requested; an optional one reads as no id at all.

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use tempfile::TempDir;
use tower::ServiceExt;
use wiremock::MockServer;

use crate::app::AppState;
use crate::commands::availability::{
    AvailabilityArgs, AvailabilityBatchArgs, AvailabilityWarmArgs,
};
use crate::commands::download::DownloadArgs;
use crate::commands::play::PlayArgs;

/// App state whose Kitsu client points at `kitsu`, so a test can see
/// whether a route asked Kitsu for anything.
fn state(td: &TempDir, kitsu: &str) -> Arc<AppState> {
    Arc::new(AppState {
        secret: crate::proxy::AppSecret::random(),
        sessions: crate::proxy::SessionTable::new(),
        proxy_http: reqwest::Client::new(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: reqwest::Client::new(),
        proxy_origin: crate::proxy::ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: td.path().join("history"),
        providers: crate::provider_set::ProviderSet::for_tests(),
        image_cache_dir: td.path().join("images"),
        cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
        kitsu: crate::meta::kitsu::KitsuClient::with_base(reqwest::Client::new(), kitsu),
        config_path: td.path().join("config.toml"),
        state_dir: td.path().join("state"),
        internal_secret: crate::account::InternalSecret::random(),
        mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        ids_reads: crate::commands::IdsReads::new(),
        detail_reads: crate::commands::DetailReads::new(),
        fill_lookups: crate::commands::FillLookups::new(),
        flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    })
}

async fn send(state: Arc<AppState>, method: &str, uri: &str, body: &str) -> (StatusCode, String) {
    let r = super::test_router(state)
        .oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .header("content-type", "application/json")
                .header("authorization", "Bearer t")
                .body(Body::from(body.to_owned()))
                .expect("req"),
        )
        .await
        .expect("oneshot");
    let status = r.status();
    let bytes = r.into_body().collect().await.expect("body").to_bytes();
    (status, String::from_utf8_lossy(&bytes).into_owned())
}

/// The id forms the review found reaching keys and URLs, percent-
/// encoded where they sit in a path segment.
const NOT_IDS: [&str; 4] = ["..%2F49877", "49877%2Fx", "12:21", "kid-1"];

/// A stand-in Kitsu that answers nothing and records every connection
/// made to it, by the peer's address. Spawned on the test's own
/// runtime: a pooled mock server per call deadlocked on drop when a
/// test ran dozens of them.
async fn counting_kitsu() -> (String, Arc<Mutex<Vec<SocketAddr>>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("addr"));
    let peers = Arc::new(Mutex::new(Vec::new()));
    let seen = peers.clone();
    tokio::spawn(async move {
        while let Ok((conn, peer)) = listener.accept().await {
            seen.lock().expect("peers").push(peer);
            drop(conn);
        }
    });
    (base, peers)
}

/// The connections the stand-in at `kitsu` has seen, once anything a
/// route left running has ended. A request a handler awaits is made
/// before the route answers; one spawned and not awaited would be made
/// by a task the route left running, and is counted only once that task
/// has had its turn — a count taken before then is a count of nothing.
///
/// So the count waits, first, until the stand-in's accept loop is the
/// only task left on the runtime: every task a route spawned has ended,
/// and whatever it connected is in the stand-in's queue. Work a route
/// handed to the blocking pool is not a task and is not waited for; no
/// route asks Kitsu from there. Then the count connects once itself and
/// waits to see that connection accepted, which the queue does after
/// every connection made before it. What the stand-in saw ahead of it
/// is what the routes made.
async fn connections(kitsu: &str, peers: &Mutex<Vec<SocketAddr>>) -> usize {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(30);
    while tokio::runtime::Handle::current()
        .metrics()
        .num_alive_tasks()
        > 1
    {
        assert!(
            tokio::time::Instant::now() < deadline,
            "a route left a task running"
        );
        tokio::time::sleep(std::time::Duration::from_millis(2)).await;
    }
    let ours = tokio::net::TcpStream::connect(kitsu.trim_start_matches("http://"))
        .await
        .expect("connect to the stand-in");
    let ours = ours.local_addr().expect("our address");
    loop {
        if let Some(at) = peers.lock().expect("peers").iter().position(|p| *p == ours) {
            return at;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "the stand-in never took our connection"
        );
        tokio::time::sleep(std::time::Duration::from_millis(2)).await;
    }
}

/// Each call runs against fresh state, so nothing one refusal could
/// have written is visible to the next; the stand-in Kitsu is shared
/// so the test can assert at the end that nothing reached it.
async fn assert_refused(kitsu: &str, method: &str, uri: &str, body: &str) {
    let td = TempDir::new().expect("tempdir");
    let (status, text) = send(state(&td, kitsu), method, uri, body).await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "{method} {uri} {body}: {text}"
    );
    let v: serde_json::Value = serde_json::from_str(&text).expect("json error body");
    assert_eq!(
        v["kind"], "invalid_kitsu_id",
        "{method} {uri} {body}: {text}"
    );
    assert_eq!(
        v["key"], "error.request.invalid_kitsu_id",
        "{method} {uri} {body}: {text}"
    );
}

#[tokio::test]
async fn the_id_routes_refuse_a_value_that_is_not_an_id() {
    let (kitsu, asked) = counting_kitsu().await;
    let kitsu = kitsu.as_str();
    for id in NOT_IDS {
        assert_refused(kitsu, "GET", &format!("/api/kitsu/anime/{id}"), "").await;
        assert_refused(
            kitsu,
            "GET",
            &format!("/api/kitsu/episodes/{id}?page=1"),
            "",
        )
        .await;
        assert_refused(
            kitsu,
            "GET",
            &format!("/api/kitsu/episodes/{id}?page=1&refresh=true"),
            "",
        )
        .await;
        assert_refused(kitsu, "GET", &format!("/api/kitsu/airing/{id}"), "").await;
        assert_refused(kitsu, "GET", &format!("/api/kitsu/franchise/{id}"), "").await;
        assert_refused(
            kitsu,
            "GET",
            &format!("/api/kitsu/franchise/{id}/first-hop"),
            "",
        )
        .await;
        assert_refused(
            kitsu,
            "GET",
            &format!("/api/kitsu/airing/{id}?refresh=true"),
            "",
        )
        .await;
        assert_refused(
            kitsu,
            "GET",
            &format!("/api/aniskip/{id}/1?episode_length=1400"),
            "",
        )
        .await;
        assert_refused(kitsu, "GET", &format!("/api/history/by-kitsu/{id}"), "").await;
        for route in ["show", "franchise", "handoff"] {
            assert_refused(
                kitsu,
                "POST",
                &format!("/api/watch-order/{id}/{route}"),
                r#"{"today":"2026-11-02"}"#,
            )
            .await;
        }
        assert_refused(
            kitsu,
            "POST",
            &format!("/api/watch-order/{id}/up-next"),
            r#"{"today":"2026-11-02","episode":1}"#,
        )
        .await;
        assert_refused(
            kitsu,
            "GET",
            &format!("/api/account/entry/anilist?kitsu_id={id}"),
            "",
        )
        .await;
        assert_refused(
            kitsu,
            "DELETE",
            &format!("/api/account/entry/anilist?kitsu_id={id}"),
            "",
        )
        .await;
    }
    for method in ["GET", "DELETE"] {
        assert_refused(kitsu, method, "/api/account/entry/anilist?kitsu_id=", "").await;
    }
    assert_eq!(
        connections(kitsu, &asked).await,
        0,
        "a refused route asked Kitsu"
    );
}

#[tokio::test]
async fn the_id_bodies_refuse_a_value_that_is_not_an_id() {
    let (kitsu, asked) = counting_kitsu().await;
    let kitsu = kitsu.as_str();
    for id in ["../49877", "49877/x", "12:21", "kid-1", ""] {
        assert_refused(
            kitsu,
            "POST",
            "/api/account/update/anilist",
            &format!(r#"{{"kitsu_id":"{id}","progress":3}}"#),
        )
        .await;
        assert_refused(
            kitsu,
            "POST",
            "/api/account/set/anilist",
            &format!(r#"{{"kitsu_id":"{id}","status":"watching"}}"#),
        )
        .await;
        assert_refused(
            kitsu,
            "PUT",
            "/api/title-match",
            &format!(r#"{{"title":"Naruto","cour":1,"kitsu_id":"{id}"}}"#),
        )
        .await;
    }
    assert_eq!(
        connections(kitsu, &asked).await,
        0,
        "a refused route asked Kitsu"
    );
}

#[tokio::test]
async fn a_refused_title_match_stores_nothing() {
    let td = TempDir::new().expect("tempdir");
    let s = state(&td, "http://127.0.0.1:1");
    let body = r#"{"title":"Naruto","cour":1,"kitsu_id":"../49877"}"#;
    let (status, _) = send(s.clone(), "PUT", "/api/title-match", body).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, text) = send(s, "GET", "/api/title-match?title=Naruto&cour=1", "").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(text, "null");
}

#[tokio::test]
async fn a_padded_id_asks_kitsu_for_its_digits() {
    let td = TempDir::new().expect("tempdir");
    let kitsu = MockServer::start().await;
    let s = state(&td, &kitsu.uri());
    let _ = send(s, "GET", "/api/kitsu/anime/%2049877%20", "").await;
    let asked = kitsu.received_requests().await.unwrap_or_default();
    assert!(!asked.is_empty(), "the detail read asked Kitsu nothing");
    for r in asked {
        assert_eq!(r.url.path(), "/anime/49877", "asked for {}", r.url);
    }
}

fn play_body(id: &str) -> String {
    format!(r#"{{"title":"Naruto","episode":"1","mode":"sub","kitsu_id":"{id}"}}"#)
}

#[test]
fn play_and_download_args_read_a_non_id_as_no_id() {
    for id in ["../49877", "49877/x", "12:21", "kid-1", ""] {
        let play: PlayArgs = serde_json::from_str(&play_body(id)).expect("play json");
        assert_eq!(play.kitsu_id, None, "play json {id:?}");
        let dl: DownloadArgs = serde_json::from_str(&play_body(id)).expect("download json");
        assert_eq!(dl.kitsu_id, None, "download json {id:?}");
        let q = format!(
            "title=Naruto&episode=1&mode=sub&kitsu_id={}",
            id.replace('/', "%2F").replace(':', "%3A")
        );
        let play: PlayArgs = serde_urlencoded::from_str(&q).expect("play query");
        assert_eq!(play.kitsu_id, None, "play query {id:?}");
        let dl: DownloadArgs = serde_urlencoded::from_str(&q).expect("download query");
        assert_eq!(dl.kitsu_id, None, "download query {id:?}");
    }
    let play: PlayArgs = serde_json::from_str(&play_body(" 49877 ")).expect("play json");
    assert_eq!(play.kitsu_id.as_deref(), Some("49877"));
}

#[test]
fn availability_args_read_a_non_id_as_no_id() {
    let body = |id: &str| format!(r#"{{"title":"Naruto","mode":"sub","kitsu_id":"{id}"}}"#);
    for id in ["../49877", "49877/x", "12:21", "kid-1"] {
        let one: AvailabilityArgs = serde_json::from_str(&body(id)).expect("check json");
        assert_eq!(one.kitsu_id, None, "check {id:?}");
        let warm: AvailabilityWarmArgs =
            serde_json::from_str(&format!(r#"{{"items":[{}]}}"#, body(id))).expect("warm json");
        assert_eq!(warm.items[0].kitsu_id, None, "warm {id:?}");
    }
    let batch: AvailabilityBatchArgs =
        serde_json::from_str(r#"{"kitsu_ids":["1","../2"," 3 ","4/x","5:6"],"mode":"sub"}"#)
            .expect("batch json");
    assert_eq!(batch.kitsu_ids, vec!["1", "3"]);
}

/// A row written before the boundary rule existed can still hold a
/// value that is not an id. The routes that read those rows hand it
/// back as no mapping, and the detail read the reverse resolver and
/// the cour guard make from a stored id asks Kitsu nothing for it.
#[tokio::test]
async fn a_stored_value_that_is_not_an_id_reaches_neither_the_renderer_nor_kitsu() {
    use crate::commands::kitsu as k;
    use crate::scraper::provider::ProviderId;
    let (kitsu, asked) = counting_kitsu().await;
    let td = TempDir::new().expect("tempdir");
    let s = state(&td, &kitsu);
    k::allmanga_kitsu_put(&s, "show-a", "../49877").expect("seed");
    k::title_match_put(&s, Some(ProviderId::TestA), "Naruto", 1, "12:21").expect("seed");

    let (status, text) = send(s.clone(), "GET", "/api/allmanga-kitsu-map/show-a", "").await;
    assert_eq!((status, text.as_str()), (StatusCode::OK, "null"));
    let (status, text) = send(s.clone(), "GET", "/api/title-match?title=Naruto&cour=1", "").await;
    assert_eq!((status, text.as_str()), (StatusCode::OK, "null"));

    let err = k::kitsu_anime_detail(&s, "../49877")
        .await
        .expect_err("not an id");
    assert_eq!(err.key(), "error.request.invalid_kitsu_id");
    assert_eq!(
        connections(&kitsu, &asked).await,
        0,
        "a stored non-id asked Kitsu"
    );

    k::allmanga_kitsu_put(&s, "show-b", " 49877 ").expect("seed");
    let (_, text) = send(s, "GET", "/api/allmanga-kitsu-map/show-b", "").await;
    assert_eq!(text, "\"49877\"");
}

/// Evicting a reverse mapping "only while it is still this id" takes
/// that id from the renderer. A value that is not an id is refused
/// rather than read as absent, which would remove whatever mapping
/// stands; a padded one is its digits.
#[tokio::test]
async fn a_named_eviction_refuses_a_value_that_is_not_an_id() {
    use crate::commands::kitsu as k;
    let td = TempDir::new().expect("tempdir");
    let s = state(&td, "http://127.0.0.1:1");
    k::allmanga_kitsu_put(&s, "show-a", "49877").expect("seed");
    for id in ["..%2F49877", "49877%2Fx", "12:21", "kid-1", ""] {
        let uri = format!("/api/allmanga-kitsu-map/show-a?kitsu_id={id}");
        let (status, text) = send(s.clone(), "DELETE", &uri, "").await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{uri}: {text}");
        let v: serde_json::Value = serde_json::from_str(&text).expect("json error body");
        assert_eq!(v["kind"], "invalid_kitsu_id", "{uri}: {text}");
        assert_eq!(v["key"], "error.request.invalid_kitsu_id", "{uri}: {text}");
        assert_eq!(
            k::allmanga_kitsu_get(&s, "show-a")
                .expect("read")
                .as_deref(),
            Some("49877"),
            "{uri} left the mapping"
        );
    }
    let uri = "/api/allmanga-kitsu-map/show-a?kitsu_id=%2049877%20";
    let (status, _) = send(s.clone(), "DELETE", uri, "").await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(k::allmanga_kitsu_get(&s, "show-a").expect("read"), None);
}

/// The played-mapping read hands the renderer a stored value too, and
/// holds it to the same rule.
#[tokio::test]
async fn a_played_mapping_that_is_not_an_id_reads_as_none() {
    use crate::commands::kitsu as k;
    let td = TempDir::new().expect("tempdir");
    let s = state(&td, "http://127.0.0.1:1");
    k::allmanga_kitsu_put(&s, "show-a", "../49877").expect("seed");
    crate::cache::meta_cache_put(
        &s.cache_pool,
        &k::allmanga_kitsu_played_key("show-a"),
        "../49877",
        3600,
    )
    .expect("seed");
    let (status, text) = send(s, "GET", "/api/allmanga-kitsu-map/show-a/played", "").await;
    assert_eq!((status, text.as_str()), (StatusCode::OK, "null"));
}

/// The mapping read hands the renderer a stored padded id as its
/// digits, and the renderer names those digits when it evicts; the
/// eviction compares the stored value the same way, so the round trip
/// removes what the read showed.
#[tokio::test]
async fn a_named_eviction_matches_a_stored_mapping_by_its_digits() {
    use crate::commands::kitsu as k;
    let td = TempDir::new().expect("tempdir");
    let s = state(&td, "http://127.0.0.1:1");
    k::allmanga_kitsu_put(&s, "show-a", " 49877 ").expect("seed");
    let (_, read) = send(s.clone(), "GET", "/api/allmanga-kitsu-map/show-a", "").await;
    assert_eq!(read, "\"49877\"");
    let uri = "/api/allmanga-kitsu-map/show-a?kitsu_id=49877";
    let (status, _) = send(s.clone(), "DELETE", uri, "").await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(k::allmanga_kitsu_get(&s, "show-a").expect("read"), None);
}
