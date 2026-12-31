//! A play's audio, from the click to the master the built-in player
//! reads.
//!
//! Drives `POST /api/play` through the API router against a local
//! hianime stub whose embed names a dual-audio master — the one
//! megaplay.buzz served for a dub episode, Japanese marked the
//! default — then asks the stream proxy for the session's master as
//! hls.js does, and reads which audio rendition it marks the default:
//! the one hls.js starts on.
//!
//! Linux-only, as `api_play.rs` is: the state's paths are a POSIX
//! temp-dir layout.

#![cfg(target_os = "linux")]

use std::sync::Arc;

use ani_gui::app::AppState;
use ani_gui::cache;
use ani_gui::meta::kitsu::KitsuClient;
use ani_gui::provider_set::ProviderSet;
use ani_gui::proxy::{AppSecret, ProxyOrigin, SessionTable};
use ani_gui::scraper::provider::ProviderId;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use tempfile::TempDir;
use tower::ServiceExt;

/// megaplay.buzz's master for a dub episode: Japanese is the default.
const JAPANESE_DEFAULT: &str =
    include_str!("../../tests/fixtures/hls/dual_audio_japanese_default.m3u8");

fn build_api_router(state: Arc<AppState>) -> axum::Router {
    let secret = state.internal_secret.as_hex().to_owned();
    ani_gui::api::build_api_router(state).layer(axum::middleware::map_request(
        move |mut req: axum::extract::Request| {
            let secret = secret.clone();
            async move {
                if let Ok(v) = axum::http::HeaderValue::from_str(&secret) {
                    req.headers_mut()
                        .insert(ani_gui::account::INTERNAL_SECRET_HEADER, v);
                }
                req
            }
        },
    ))
}

fn build_state(tmp: &std::path::Path, hianime_base: &str) -> AppState {
    let providers = ProviderSet::listing(vec![ProviderId::Hianime])
        .with_origin(ProviderId::Hianime, hianime_base);
    AppState {
        providers,
        secret: AppSecret::random(),
        sessions: SessionTable::new(),
        proxy_http: reqwest::Client::new(),
        host_budget: ani_gui::proxy::host_budget::HostBudget::fresh(),
        meta_http: reqwest::Client::new(),
        proxy_origin: ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: ani_gui::legacy_script::SweepReport::default(),
        history_path: tmp.join("hist/history"),
        image_cache_dir: tmp.join("images"),
        cache_pool: cache::open_in_memory().expect("in-mem pool"),
        kitsu: KitsuClient::with_base(reqwest::Client::new(), "http://127.0.0.1:1"),
        config_path: tmp.join("config.toml"),
        state_dir: tmp.join("state"),
        internal_secret: ani_gui::account::InternalSecret::random(),
        mal_refresh: ani_gui::meta::mal_user::MalRefreshState::new(),
        account_write_locks: ani_gui::commands::account::AccountWriteLocks::new(),
        availability_refreshes: ani_gui::commands::availability_refresh::AvailabilityRefreshes::new(
        ),
        ids_reads: ani_gui::commands::IdsReads::new(),
        detail_reads: ani_gui::commands::DetailReads::new(),
        fill_lookups: ani_gui::commands::FillLookups::new(),
        flags: ani_gui::flags::FlagStore::fixed(ani_gui::flags::DECLARED),
    }
}

/// The embed page's payload as the site ships it: the player JSON
/// XOR'd under its versioned key, then base64'd.
fn embed_blob(payload: &str) -> String {
    use base64::Engine as _;
    const KEY: &[u8] = b"otaku-embed-v1";
    let xored: Vec<u8> = payload
        .bytes()
        .zip(KEY.iter().cycle())
        .map(|(b, k)| b ^ k)
        .collect();
    base64::engine::general_purpose::STANDARD.encode(xored)
}

async fn answer(server: &wiremock::MockServer, path: &str, body: String) {
    wiremock::Mock::given(wiremock::matchers::method("GET"))
        .and(wiremock::matchers::path(path))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(body))
        .mount(server)
        .await;
}

/// A hianime stub whose one show lists a server in `mode` for each
/// episode, its embed naming the dual-audio master.
async fn stub_hianime(mode: &str) -> wiremock::MockServer {
    use base64::Engine as _;
    let server = wiremock::MockServer::start().await;
    let base = server.uri();
    let search = format!(
        r#"<div class="film_list-wrap"><div class="flw-item"><div class="film-detail"><h3 class="film-name"><a href="{base}/test-show-1" title="test" class="dynamic-name">test</a></h3><div class="fd-infor"><span class="fdi-item">TV</span></div></div></div></div><div id="main-sidebar"></div>"#
    );
    answer(&server, "/search", search).await;
    let entry = r#"<div class="item item-list"><span class="item-head">Genres:</span><a href="/genres/drama" title="Drama">Drama</a></div>"#;
    answer(&server, "/test-show-1", entry.to_string()).await;
    let eps: Vec<String> = (1..=12)
        .map(|n| {
            format!(
                r#"<a class="ep-item" data-number="{n}" data-id="{}"></a>"#,
                1000 + n
            )
        })
        .collect();
    let list = serde_json::json!({ "status": true, "html": eps.join("") }).to_string();
    answer(&server, "/api/theme/episode/list/1", list).await;
    let embed_path = format!("/stream/mal/1/1/{mode}");
    let hash = base64::engine::general_purpose::STANDARD.encode(format!("{base}{embed_path}"));
    let servers = serde_json::json!({
        "status": true,
        "html": format!(r#"<div class="server-item" data-type="{mode}" data-server-name="HD-1" data-hash="{hash}"></div>"#),
    })
    .to_string();
    answer(&server, "/api/theme/episode/servers", servers).await;
    let payload =
        serde_json::json!({ "src": format!("{base}/ep/master.m3u8"), "subtitles": [] }).to_string();
    let embed = format!(
        r#"<html><body><script>window.__P="{}"</script></body></html>"#,
        embed_blob(&payload)
    );
    answer(&server, &embed_path, embed).await;
    answer(&server, "/ep/master.m3u8", JAPANESE_DEFAULT.to_string()).await;
    server
}

/// Play episode 1 in `mode` and return the master the proxy serves the
/// player for the session the play opened.
async fn master_served_for(mode: &str) -> String {
    let tmp = TempDir::new().expect("tempdir");
    std::fs::create_dir_all(tmp.path().join("hist")).expect("mkdir hist");
    let hianime = stub_hianime(mode).await;
    let state = Arc::new(build_state(tmp.path(), &hianime.uri()));
    let body = format!(
        r#"{{"title":"test","episode":"1","mode":"{mode}","quality":"best","episode_count":12}}"#
    );
    let response = build_api_router(state.clone())
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/play")
                .header("content-type", "application/json")
                .body(Body::from(body))
                .expect("req"),
        )
        .await
        .expect("oneshot");
    let status = response.status();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes();
    assert_eq!(
        status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&bytes)
    );
    let resp: serde_json::Value = serde_json::from_slice(&bytes).expect("json");
    let session = resp["session_id"].as_str().expect("session id");
    let proxy = ani_gui::proxy::build_router(state.proxy_state());
    let served = proxy
        .oneshot(
            Request::builder()
                .uri(format!("/s/{session}/master.m3u8"))
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert_eq!(served.status(), StatusCode::OK);
    let bytes = served.into_body().collect().await.expect("body").to_bytes();
    String::from_utf8(bytes.to_vec()).expect("utf8")
}

/// The `NAME`s of the audio renditions `master` marks `DEFAULT=YES`.
fn default_audio(master: &str) -> Vec<String> {
    master
        .lines()
        .filter(|l| l.starts_with("#EXT-X-MEDIA:") && l.contains("TYPE=AUDIO"))
        .filter(|l| l.contains("DEFAULT=YES"))
        .filter_map(|l| {
            let name = l.split("NAME=\"").nth(1)?;
            Some(name.split('"').next()?.to_string())
        })
        .collect()
}

#[tokio::test]
async fn a_dub_play_hands_the_player_a_master_that_starts_on_english() {
    let master = master_served_for("dub").await;
    assert_eq!(default_audio(&master), ["English"], "{master}");
}

#[tokio::test]
async fn a_sub_play_hands_the_player_a_master_that_starts_on_japanese() {
    let master = master_served_for("sub").await;
    assert_eq!(default_audio(&master), ["Japanese"], "{master}");
}
