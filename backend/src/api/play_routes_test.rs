//! The play, download and hand-off routes in each mode. With the
//! switch off they are the released handlers, held to them byte for
//! byte with nothing of the video sources written; with it on, a play
//! naming a Kitsu entry goes through the plan and is kept under the
//! entry's key.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::response::Response;
use axum::routing::{get, post};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use crate::api::test_router;
use crate::app::AppState;
use crate::offer::mode::decided;
use crate::offer::testing::state_providing;
use crate::provider_set::ProviderSet;
use crate::scraper::table_provider::TableProvider;
use crate::scratch::Scratch;
use crate::sources::by_number::testing::StoodIn;
use crate::sources::health::{self, Failure, Outcome};
use crate::sources::registry::{self, SourceId, ORDER};

const MASTER: &str = "https://cdn.invalid/show-1/master.m3u8";

/// Kitsu answering for show 1: two episodes, finished, alone on
/// MyAnimeList's entry 1. No episode pages, so no play has a length
/// to check.
pub(crate) async fn kitsu() -> MockServer {
    kitsu_titled(&json!({ "en_jp": "Show 1" })).await
}

/// [`kitsu`], with entry 1 giving the show the titles `titles`.
pub(crate) async fn kitsu_titled(titles: &Value) -> MockServer {
    kitsu_counted(titles, 2).await
}

/// [`kitsu_titled`], the show `count` episodes long.
pub(crate) async fn kitsu_counted(titles: &Value, count: u32) -> MockServer {
    let server = MockServer::start().await;
    let entry = json!({
        "data": { "id": "1", "type": "anime", "attributes": {
            "canonicalTitle": "Show 1", "titles": titles, "abbreviatedTitles": [],
            "slug": "show-1", "synopsis": "", "startDate": "1998-04-03", "endDate": "1998-04-10",
            "episodeCount": count, "subtype": "TV", "status": "finished",
            "posterImage": null, "coverImage": null }},
        "included": [{ "id": "m1", "type": "mappings",
            "attributes": { "externalSite": "myanimelist/anime", "externalId": "1" } }]
    });
    let mapped = json!({
        "data": [{ "id": "m1", "type": "mappings",
                   "relationships": { "item": { "data": { "type": "anime", "id": "1" } } } }],
        "included": [{ "id": "1", "type": "anime", "attributes": {
            "canonicalTitle": "Show 1", "titles": {}, "abbreviatedTitles": [],
            "episodeCount": count, "startDate": "1998-04-03", "endDate": "1998-04-10",
            "subtype": "TV" } }],
        "meta": { "count": 1 }
    });
    for (at, body) in [("/anime/1", entry), ("/mappings", mapped)] {
        Mock::given(method("GET"))
            .and(path(at))
            .respond_with(ResponseTemplate::new(200).set_body_string(body.to_string()))
            .mount(&server)
            .await;
    }
    server
}

/// The two sources asked by number, in their order.
fn by_number() -> [SourceId; 2] {
    let ids: Vec<SourceId> = ORDER
        .iter()
        .copied()
        .filter(|id| id.descriptor().addressing == crate::sources::Addressing::ByTrackerNumber)
        .collect();
    [ids[0], ids[1]]
}

/// What each stand-in holds of MyAnimeList's entry 1, and of the
/// listing source's show.
pub(crate) struct Holding {
    pub(crate) sites: [Vec<u32>; 2],
    pub(crate) listing: Vec<u32>,
}

impl Holding {
    pub(crate) fn everything() -> Self {
        Self {
            sites: [vec![1, 2], vec![1, 2]],
            listing: vec![1, 2],
        }
    }
}

pub(crate) struct Seated {
    pub(crate) state: Scratch<Arc<AppState>>,
    pub(crate) sites: [Arc<StoodIn>; 2],
    pub(crate) table: Arc<TableProvider>,
}

/// A state with the switch `on` or off: Kitsu at `kitsu`, a site stood
/// in for each source asked by number, and the listing source a table
/// whose show 1 streams the episodes `holding` gives it.
pub(crate) fn seated(kitsu: &MockServer, on: bool, holding: &Holding) -> Seated {
    seated_titled(kitsu, on, holding, "Show 1")
}

/// [`seated`], with the listing source giving show 1 the title `title`.
pub(crate) fn seated_titled(
    kitsu: &MockServer,
    on: bool,
    holding: &Holding,
    title: &str,
) -> Seated {
    seated_with(kitsu, on, holding, title, |table| table)
}

/// [`seated_titled`], with the listing source's table as `table` makes
/// it of the one it would be.
pub(crate) fn seated_with(
    kitsu: &MockServer,
    on: bool,
    holding: &Holding,
    title: &str,
    table: impl FnOnce(TableProvider) -> TableProvider,
) -> Seated {
    let walk = registry::legacy_walk();
    let rows: Vec<(u64, u32)> = holding
        .listing
        .iter()
        .map(|n| (7000 + u64::from(*n), *n))
        .collect();
    let streaming: Vec<u64> = rows.iter().map(|(id, _)| *id).collect();
    let table = Arc::new(table(
        TableProvider::one_show("Show 1", ("show-1-7", title), &rows, &streaming, MASTER)
            .answering_as(walk[0]),
    ));
    let sites = [
        Arc::new(StoodIn::holding(1, holding.sites[0].clone())),
        Arc::new(StoodIn::holding(1, holding.sites[1].clone())),
    ];
    let mut providers = ProviderSet::listing(walk).with_stub(Arc::clone(&table));
    for (id, site) in by_number().into_iter().zip(&sites) {
        providers = providers.with_site(id, site.clone());
    }
    let state = state_providing(&kitsu.uri(), decided(on), providers);
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("{}1", crate::cache::families::ANILIST_MEDIA_RECORDING_MAL),
        "",
        3600,
    )
    .expect("seed AniList's media for the entry");
    Seated {
        state,
        sites,
        table,
    }
}

/// The released handlers alone, as the routes were before they
/// branched.
fn released(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/play", post(crate::api::post_play))
        .route("/api/play/stream", get(crate::api::get_play_stream))
        .route("/api/download/stream", get(crate::api::get_download_stream))
        .route("/api/play/external", post(crate::api::post_play_external))
        .route(
            "/api/play/syncplay",
            post(crate::api::syncplay::post_play_syncplay),
        )
        .with_state(state)
}

/// A play of show 1's first episode by a viewer who wants no
/// subtitle language, so no other source is asked for one.
const PLAY: &str = r#"{"title":"Show 1","episode":"1","mode":"sub","kitsu_id":"1","episode_count":2,"subtype":"TV","year":1998,"locale":""}"#;

pub(crate) fn with(extra: &Value) -> Value {
    let mut asked: Value = serde_json::from_str(PLAY).expect("the play");
    for (key, value) in extra.as_object().expect("an object") {
        asked[key] = value.clone();
    }
    asked
}

fn query_of(asked: &Value) -> String {
    let pairs: Vec<(String, String)> = asked
        .as_object()
        .expect("an object")
        .iter()
        .map(|(k, v)| {
            let v = match v {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            (k.clone(), v)
        })
        .collect();
    serde_urlencoded::to_string(pairs).expect("a query")
}

pub(crate) async fn send(router: &Router, http: &str, uri: &str, body: Option<&str>) -> Response {
    let request = Request::builder().method(http).uri(uri);
    let request = match body {
        Some(body) => request
            .header("content-type", "application/json")
            .body(Body::from(body.to_owned())),
        None => request.body(Body::empty()),
    };
    router
        .clone()
        .oneshot(request.expect("req"))
        .await
        .expect("oneshot")
}

/// Everything of a response a page can tell apart, the session's id
/// and its URL aside: they are new for every session made.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Told {
    pub(crate) status: StatusCode,
    kind: Option<String>,
    pub(crate) body: String,
}

pub(crate) async fn told(response: Response) -> Told {
    let kind = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let status = response.status();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("the body")
        .to_bytes();
    let body = String::from_utf8_lossy(&bytes).into_owned();
    Told {
        status,
        kind,
        body: unsessioned(&body),
    }
}

/// `body` with every session id and the URLs that carry one replaced
/// by a placeholder.
fn unsessioned(body: &str) -> String {
    let mut out = String::with_capacity(body.len());
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut String| {
        if run.len() >= 20 {
            out.push_str("<session>");
        } else {
            out.push_str(run);
        }
        run.clear();
    };
    for c in body.chars() {
        if c.is_ascii_hexdigit() || c == '-' {
            run.push(c);
        } else {
            flush(&mut run, &mut out);
            out.push(c);
        }
    }
    flush(&mut run, &mut out);
    out
}

fn rows(state: &AppState) -> Vec<String> {
    crate::cache::meta_cache_entries_prefix(&state.cache_pool, "")
        .expect("rows")
        .into_iter()
        .map(|(key, _)| key)
        .collect()
}

/// The video sources' own families, and the neutral key.
fn of_the_sources(rows: &[String]) -> Vec<&String> {
    let ours = [
        "foundation:",
        crate::cache::families::SOURCE_NOTE,
        crate::cache::families::SOURCE_COUNT,
        crate::cache::families::SOURCE_UNASKED,
        crate::cache::families::SOURCE_HEALTH,
        crate::cache::families::SOURCE_DUB,
        crate::cache::families::SOURCE_JOINED,
        crate::cache::families::DOWNLOAD_FILED,
    ];
    rows.iter()
        .filter(|key| ours.iter().any(|p| key.starts_with(p)) || key.contains("kitsu:1"))
        .collect()
}

async fn asked_of(kitsu: &MockServer) -> Vec<String> {
    kitsu
        .received_requests()
        .await
        .expect("requests")
        .iter()
        .map(|request| request.url.path().to_string())
        .collect()
}

pub(crate) fn history(state: &AppState) -> Vec<crate::history::HistoryEntry> {
    crate::history::read_all(&state.history_path).expect("history")
}

/// A player the configuration names that is not there: a hand-off
/// resolves, then fails to start it, the same way in both twins.
pub(crate) fn no_player(state: &AppState) {
    let config = crate::config::Config {
        external_player: "/nonexistent/ani-gui-test-player".into(),
        syncplay_binary: "/nonexistent/ani-gui-test-syncplay".into(),
        ..crate::config::Config::default()
    };
    crate::config::write_config(&state.config_path, &config).expect("settings written");
}

#[tokio::test]
async fn with_the_switch_off_every_route_is_the_released_handler_byte_for_byte() {
    let (kitsu_a, kitsu_b) = (kitsu().await, kitsu().await);
    let (a, b) = (
        seated(&kitsu_a, false, &Holding::everything()),
        seated(&kitsu_b, false, &Holding::everything()),
    );
    no_player(&a.state);
    no_player(&b.state);
    let (app, bare) = (
        test_router(Arc::clone(&a.state)),
        released(Arc::clone(&b.state)),
    );
    // A file where the folder would be: the download is refused the
    // same way in both, before any tool runs.
    let blocked = tempfile::NamedTempFile::new().expect("a file");
    let into_a_file = blocked.path().join("downloads").display().to_string();

    let plays = [
        with(&json!({})),
        with(&json!({ "episode": "2", "prefetch": true })),
        with(&json!({ "episode": "3" })),
        with(&json!({ "mode": "dub" })),
        with(&json!({ "kitsu_id": null })),
        with(&json!({ "guess_row": "show-1-7", "guess_id": "1" })),
        with(&json!({ "place": "2" })),
        // A viewer wanting a subtitle language no source may carry: the
        // released play, with no search for it and no margin.
        with(&json!({ "locale": "pt-BR" })),
        with(
            &json!({ "kitsu_id": null, "guess_row": "show-1-7", "guess_id": "2", "shown_id": "1" }),
        ),
    ];
    let mut asks: Vec<(&str, String, Option<String>)> = Vec::new();
    for play in &plays {
        asks.push(("POST", "/api/play".into(), Some(play.to_string())));
        asks.push(("GET", format!("/api/play/stream?{}", query_of(play)), None));
        asks.push(("POST", "/api/play/external".into(), Some(play.to_string())));
        asks.push(("POST", "/api/play/syncplay".into(), Some(play.to_string())));
    }
    asks.push(("POST", "/api/play".into(), Some("not json".into())));
    let download = with(&json!({ "download_dir": into_a_file }));
    asks.push((
        "GET",
        format!("/api/download/stream?{}", query_of(&download)),
        None,
    ));
    for (http, uri, body) in &asks {
        let (ours, theirs) = (
            told(send(&app, http, uri, body.as_deref()).await).await,
            told(send(&bare, http, uri, body.as_deref()).await).await,
        );
        assert_eq!(ours, theirs, "{http} {uri} {body:?}");
    }

    // The same site was asked the same, Kitsu the same, and the cache
    // holds the same rows: none of them the video sources'.
    assert!(!a.table.asked().is_empty(), "the site was never asked");
    assert_eq!(a.table.asked(), b.table.asked());
    assert!(a.sites.iter().all(|site| site.asked().is_empty()));
    assert_eq!(asked_of(&kitsu_a).await, asked_of(&kitsu_b).await);
    let kept = rows(&a.state);
    assert_eq!(kept, rows(&b.state));
    assert_eq!(of_the_sources(&kept), Vec::<&String>::new());
    assert_eq!(history(&a.state), history(&b.state));
}

#[tokio::test]
async fn with_the_switch_on_a_play_is_served_by_the_first_source_and_kept_under_its_kitsu_entry() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));

    let told = told(send(&app, "POST", "/api/play", Some(PLAY)).await).await;
    assert_eq!(told.status, StatusCode::OK, "{}", told.body);
    let answer: Value = serde_json::from_str(&told.body).expect("a session");
    assert_eq!(answer["episode"], "1");
    assert_eq!(answer["media_kind"], "hls");

    // The first source asked by number served it; nobody after it was
    // asked.
    let [first, second] = &seated.sites;
    assert!(first.asked().contains(&(1, 1)), "{:?}", first.asked());
    assert!(second.asked().is_empty(), "{:?}", second.asked());
    assert_eq!(seated.table.asked(), []);

    // The row names no source: the Kitsu entry, its catalogue title,
    // the episode in the app's own numbering, no watch yet.
    let rows_now = history(&seated.state);
    assert_eq!(rows_now.len(), 1, "{rows_now:?}");
    let row = &rows_now[0];
    assert_eq!(row.id, "kitsu:1");
    assert_eq!(row.title, "Show 1");
    assert_eq!(row.ep_no, "1");
    assert_eq!(row.kitsu_id.as_deref(), Some("1"));
    assert!(row.own_number);
    assert_eq!(row.watched_at, None);

    // Marked watched, the watch lands on the same row with its moment
    // and stamp, and nothing is mapped: the key is the entry.
    let marked = send(&app, "POST", "/api/play/mark-watched", Some(PLAY)).await;
    assert_eq!(marked.status(), StatusCode::NO_CONTENT);
    let rows_now = history(&seated.state);
    assert_eq!(rows_now.len(), 1, "{rows_now:?}");
    assert!(rows_now[0].watched_at.is_some());
    let kept = rows(&seated.state);
    assert!(
        kept.contains(&"watched-at:v1:kitsu:1".to_string()),
        "{kept:?}"
    );
    assert!(
        !kept.iter().any(|k| k.starts_with("allmanga2kitsu:")),
        "{kept:?}"
    );
}

#[tokio::test]
async fn with_the_switch_on_the_event_stream_ends_with_the_session() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    let uri = format!("/api/play/stream?{}", query_of(&with(&json!({}))));
    let told = told(send(&app, "GET", &uri, None).await).await;
    assert_eq!(told.status, StatusCode::OK);
    assert_eq!(told.kind.as_deref(), Some("text/event-stream"));
    assert!(told.body.contains("event: done"), "{}", told.body);
    assert!(told.body.contains(r#""episode":"1""#), "{}", told.body);
    assert_eq!(history(&seated.state)[0].id, "kitsu:1");
}

#[tokio::test]
async fn with_the_switch_on_a_play_recorded_later_writes_nothing_until_its_mark() {
    // Every play the renderer opens its player on asks to be recorded
    // later, on the event stream it reads, as the renderer sends it:
    // nothing is written as it resolves, and the mark-watched sent
    // once the player opened writes the row and its watch.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    let asked = with(&json!({ "episode": "2", "record_later": "1" }));
    let uri = format!("/api/play/stream?{}", query_of(&asked));
    let told = told(send(&app, "GET", &uri, None).await).await;
    assert_eq!(told.status, StatusCode::OK);
    assert!(told.body.contains("event: done"), "{}", told.body);
    assert_eq!(history(&seated.state), []);

    let marked = send(
        &app,
        "POST",
        "/api/play/mark-watched",
        Some(&with(&json!({ "episode": "2" })).to_string()),
    )
    .await;
    assert_eq!(marked.status(), StatusCode::NO_CONTENT);
    let rows = history(&seated.state);
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(rows[0].id, "kitsu:1");
    assert_eq!(rows[0].ep_no, "2");
    assert!(rows[0].watched_at.is_some());
}

#[tokio::test]
async fn with_the_switch_on_a_play_recorded_later_by_its_request_writes_no_history() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    let asked = with(&json!({ "episode": "2", "record_later": true })).to_string();
    let told = told(send(&app, "POST", "/api/play", Some(&asked)).await).await;
    assert_eq!(told.status, StatusCode::OK, "{}", told.body);
    assert_eq!(history(&seated.state), []);
}

#[tokio::test]
async fn with_the_switch_on_a_prefetch_writes_no_history() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    let asked = with(&json!({ "episode": "2", "prefetch": true })).to_string();
    let told = told(send(&app, "POST", "/api/play", Some(&asked)).await).await;
    assert_eq!(told.status, StatusCode::OK, "{}", told.body);
    assert_eq!(history(&seated.state), []);
}

#[tokio::test]
async fn with_the_switch_on_every_source_saying_no_is_the_episode_unavailable() {
    let kitsu = kitsu().await;
    let holding = Holding {
        sites: [vec![1], vec![1]],
        listing: vec![1],
    };
    let seated = seated(&kitsu, true, &holding);
    let app = test_router(Arc::clone(&seated.state));
    let asked = with(&json!({ "episode": "2" })).to_string();
    let told = told(send(&app, "POST", "/api/play", Some(&asked)).await).await;
    assert_eq!(told.status, StatusCode::NOT_FOUND, "{}", told.body);
    let error: Value = serde_json::from_str(&told.body).expect("an error");
    assert_eq!(error["key"], "error.play.episode_unavailable");
    assert_eq!(history(&seated.state), []);
}

#[tokio::test]
async fn with_the_switch_on_nothing_served_while_a_source_is_down_cannot_be_played_now() {
    let kitsu = kitsu().await;
    let holding = Holding {
        sites: [vec![1, 2], vec![1]],
        listing: vec![1],
    };
    let seated = seated(&kitsu, true, &holding);
    let [first, _] = by_number();
    let now = crate::sources::facts::now();
    health::record(
        &seated.state.cache_pool,
        first,
        Outcome::Failed(Failure::AtOnce),
        now,
    );
    let app = test_router(Arc::clone(&seated.state));
    let asked = with(&json!({ "episode": "2" })).to_string();
    let told = told(send(&app, "POST", "/api/play", Some(&asked)).await).await;
    assert_eq!(
        told.status,
        StatusCode::SERVICE_UNAVAILABLE,
        "{}",
        told.body
    );
    let error: Value = serde_json::from_str(&told.body).expect("an error");
    assert_eq!(error["key"], "error.play.not_playable_now");
    // The down source was not asked.
    assert!(seated.sites[0].asked().is_empty());
}

#[tokio::test]
async fn with_the_switch_on_two_plays_of_a_show_with_no_cover_read_its_kitsu_entry_once() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    for episode in ["1", "2"] {
        let asked = with(&json!({ "episode": episode })).to_string();
        let told = told(send(&app, "POST", "/api/play", Some(&asked)).await).await;
        assert_eq!(told.status, StatusCode::OK, "{}", told.body);
    }
    // The entry, and its mappings, each read once: the second play
    // reads what the first kept.
    let reads: Vec<String> = kitsu
        .received_requests()
        .await
        .expect("requests")
        .iter()
        .filter(|r| r.url.path() == "/anime/1")
        .map(|r| r.url.to_string())
        .collect();
    let mut once = reads.clone();
    once.sort();
    once.dedup();
    assert_eq!(once.len(), reads.len(), "{reads:#?}");
    assert!(!reads.is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn with_the_switch_on_the_external_player_opens_the_served_stream_and_records_the_watch() {
    use std::os::unix::fs::PermissionsExt;
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let dir = tempfile::tempdir().expect("dir");
    let argv = dir.path().join("argv");
    let player = dir.path().join("player");
    std::fs::write(
        &player,
        format!(
            "#!/bin/sh\n{}\n",
            crate::stub_file::publish(&argv, "printf '%s\\n' \"$@\"")
        ),
    )
    .expect("a player");
    std::fs::set_permissions(&player, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    let config = crate::config::Config {
        external_player: player.display().to_string(),
        ..crate::config::Config::default()
    };
    crate::config::write_config(&seated.state.config_path, &config).expect("settings");
    let app = test_router(Arc::clone(&seated.state));

    let opened = send(&app, "POST", "/api/play/external", Some(PLAY)).await;
    assert_eq!(opened.status(), StatusCode::ACCEPTED);
    let handed = handed(&argv).await;
    assert!(
        handed.contains("https://cdn.invalid/1/1/master.m3u8"),
        "{handed}"
    );
    let rows_now = history(&seated.state);
    assert_eq!(rows_now.len(), 1, "{rows_now:?}");
    assert_eq!(rows_now[0].id, "kitsu:1");
    assert!(rows_now[0].watched_at.is_some());
}

/// What the player was handed, once it has written it.
#[cfg(unix)]
pub(crate) async fn handed(argv: &std::path::Path) -> String {
    for _ in 0..250 {
        if let Ok(s) = std::fs::read_to_string(argv) {
            if !s.is_empty() {
                return s;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("the player was never started");
}

/// A history 0.19.x wrote, as it writes it: a walked provider's key,
/// its own title, the marker, the moment, and the Kitsu id.
fn released_history(state: &AppState) -> String {
    let line = format!(
        "1\t{}:show-1-7\tShow One (TV)\tep:own\t1792400000000\tkitsu:1\n",
        registry::legacy_walk()[0].label()
    );
    std::fs::write(&state.history_path, &line).expect("history");
    line
}

async fn resumed(app: &Router) -> Value {
    let told = told(send(app, "GET", "/api/history/by-kitsu/1", None).await).await;
    assert_eq!(told.status, StatusCode::OK, "{}", told.body);
    serde_json::from_str(&told.body).expect("an answer")
}

#[tokio::test]
async fn with_the_switch_on_a_row_a_released_version_wrote_keeps_working_beside_the_entrys_own() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let line = released_history(&seated.state);
    let app = test_router(Arc::clone(&seated.state));
    assert_eq!(resumed(&app).await["ep_no"], "1");

    let asked = with(&json!({ "episode": "2" })).to_string();
    let told = told(send(&app, "POST", "/api/play", Some(&asked)).await).await;
    assert_eq!(told.status, StatusCode::OK, "{}", told.body);
    let marked = send(&app, "POST", "/api/play/mark-watched", Some(&asked)).await;
    assert_eq!(marked.status(), StatusCode::NO_CONTENT);

    // The released row is where it was, as it was; the later watch is
    // the entry's own row, and the show resumes from it.
    let file = std::fs::read_to_string(&seated.state.history_path).expect("history");
    assert!(file.starts_with(&line), "{file}");
    let ids: Vec<String> = history(&seated.state).into_iter().map(|r| r.id).collect();
    assert_eq!(ids.len(), 2, "{ids:?}");
    assert_eq!(ids[1], "kitsu:1");
    let resume = resumed(&app).await;
    assert_eq!(resume["id"], "kitsu:1");
    assert_eq!(resume["ep_no"], "2");
}

#[cfg(unix)]
#[tokio::test]
async fn with_the_switch_on_syncplay_opens_the_served_stream_and_records_the_watch() {
    use std::os::unix::fs::PermissionsExt;
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let dir = tempfile::tempdir().expect("dir");
    let argv = dir.path().join("argv");
    let binary = dir.path().join("syncplay");
    std::fs::write(
        &binary,
        format!(
            "#!/bin/sh\n{}\n",
            crate::stub_file::publish(&argv, "printf '%s\\n' \"$@\"")
        ),
    )
    .expect("a syncplay");
    std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    let config = crate::config::Config {
        syncplay_binary: binary.display().to_string(),
        ..crate::config::Config::default()
    };
    crate::config::write_config(&seated.state.config_path, &config).expect("settings");
    let app = test_router(Arc::clone(&seated.state));

    let opened = send(&app, "POST", "/api/play/syncplay", Some(PLAY)).await;
    assert_eq!(opened.status(), StatusCode::ACCEPTED);
    let handed = handed(&argv).await;
    assert!(
        handed.contains("https://cdn.invalid/1/1/master.m3u8"),
        "{handed}"
    );
    let rows_now = history(&seated.state);
    assert_eq!(rows_now.len(), 1, "{rows_now:?}");
    assert_eq!(rows_now[0].id, "kitsu:1");
    assert!(rows_now[0].watched_at.is_some());
}

#[tokio::test]
async fn with_the_switch_on_a_player_that_does_not_start_records_no_watch() {
    // Every platform: the episode resolves through the plan, the
    // player named in the settings is not there, and the hand-off
    // fails with nothing recorded, as the released one does.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let dir = tempfile::tempdir().expect("dir");
    let missing = dir.path().join("no-such-player");
    let config = crate::config::Config {
        external_player: missing.display().to_string(),
        syncplay_binary: missing.display().to_string(),
        ..crate::config::Config::default()
    };
    crate::config::write_config(&seated.state.config_path, &config).expect("settings");
    let app = test_router(Arc::clone(&seated.state));

    for route in ["/api/play/external", "/api/play/syncplay"] {
        let opened = send(&app, "POST", route, Some(PLAY)).await;
        assert!(
            opened.status().is_client_error() || opened.status().is_server_error(),
            "{route}: {}",
            opened.status()
        );
    }
    assert_eq!(history(&seated.state), []);
}

#[tokio::test(start_paused = true)]
async fn with_the_switch_on_a_slow_catalogue_read_still_tells_the_page_it_is_working() {
    // Kitsu does not answer: the catalogue's read takes its whole ten
    // seconds before any source is asked. The page has shown nothing
    // for five of them, and is told the play is still working before
    // the play ends.
    let kitsu = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(200).set_delay(std::time::Duration::from_secs(600)))
        .mount(&kitsu)
        .await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    let uri = format!("/api/play/stream?{}", query_of(&with(&json!({}))));
    let told = told(send(&app, "GET", &uri, None).await).await;
    assert_eq!(told.status, StatusCode::OK);
    let still = told.body.find(r#""kind":"still_working""#);
    let ended = told
        .body
        .find("event: done")
        .or_else(|| told.body.find("event: error"));
    assert!(ended.is_some(), "{}", told.body);
    assert!(still.is_some() && still < ended, "{}", told.body);
    // The viewer is never told which site is asked.
    let progress: Vec<&str> = told
        .body
        .split("\n\n")
        .filter(|event| event.starts_with("event: progress"))
        .collect();
    for id in ORDER {
        assert!(
            progress.iter().all(|event| !event.contains(id.label())),
            "{progress:?}"
        );
    }
}

#[tokio::test]
async fn with_the_switch_off_the_released_play_names_its_search_as_before() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, false, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    let uri = format!("/api/play/stream?{}", query_of(&with(&json!({}))));
    let told = told(send(&app, "GET", &uri, None).await).await;
    assert_eq!(told.status, StatusCode::OK);
    let searching = format!(
        r#"{{"kind":"searching","provider":"{}"}}"#,
        registry::legacy_walk()[0].label()
    );
    assert!(told.body.contains(&searching), "{}", told.body);
    assert!(!told.body.contains("still_working"), "{}", told.body);
}

#[tokio::test]
async fn with_the_switch_on_a_download_that_fails_ends_its_stream_with_one_error() {
    // The route reads this machine's PATH, so what fails first depends
    // on it: no download tool, or no source holding the episode (held
    // below the route, with a tool staged). Either way the stream ends
    // with one error event and nothing is filed.
    let kitsu = kitsu().await;
    let nothing = Holding {
        sites: [Vec::new(), Vec::new()],
        listing: Vec::new(),
    };
    let seated = seated(&kitsu, true, &nothing);
    let app = test_router(Arc::clone(&seated.state));
    let dest = tempfile::tempdir().expect("dest");
    let download = with(&json!({ "download_dir": dest.path().to_string_lossy() }));
    let uri = format!("/api/download/stream?{}", query_of(&download));
    let told = told(send(&app, "GET", &uri, None).await).await;
    assert_eq!(told.status, StatusCode::OK);
    assert_eq!(
        told.body.matches("event: error").count(),
        1,
        "{}",
        told.body
    );
    assert!(!told.body.contains("event: done"), "{}", told.body);
    assert_eq!(std::fs::read_dir(dest.path()).expect("dest").count(), 0);
    assert_eq!(history(&seated.state), []);
}

#[tokio::test]
async fn with_the_switch_on_a_play_with_no_source_seated_cannot_be_played_now() {
    // Built by hand: every source the plan could ask is left out, which
    // a shipped build never does. The answer is the 503 any source that
    // cannot be asked gives.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let show = crate::offer::run::fake::show();
    let ask = crate::offer::run::fake::ask("1");
    let refused = crate::offer::play::played_since(
        &seated.state.cache_pool,
        show,
        &[],
        (
            &ask,
            crate::offer::plan::Copies::FallBack,
            crate::sources::RequestClass::ViewerPlay,
        ),
        crate::offer::run::Since::now(),
        &mut |_| {},
    )
    .await;
    let error = refused.expect_err("nothing seated");
    assert!(
        matches!(error, crate::error::AniError::NotPlayableNow),
        "{error:?}"
    );
    let response = axum::response::IntoResponse::into_response(error);
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
}

/// Gintama's first file as a source keeps it: episodes 1 and 2, 2
/// beginning at 24:00.
const ONE_TWO: crate::sources::joins::Join = crate::sources::joins::Join {
    first: 1,
    last: 2,
    secs: 2_868,
    split: 1_440,
};

fn scope_of(id: SourceId) -> crate::sources::facts::ShowScope<'static> {
    crate::sources::facts::ShowScope::new(id, "1", crate::sources::Audio::Sub)
}

/// Continue resuming a place in episode 2 inside the file of 1 it
/// expects, `place=2` beside the play of 1.
async fn placed(seated: &Seated) -> Told {
    let app = test_router(Arc::clone(&seated.state));
    let uri = format!(
        "/api/play/stream?{}",
        query_of(&with(&json!({ "place": "2" })))
    );
    told(send(&app, "GET", &uri, None).await).await
}

#[tokio::test]
async fn a_place_in_the_next_episode_is_played_there_when_the_file_served_holds_the_first_alone() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    // The source that serves 1 holds it alone; another keeps 1 and 2
    // as one file, which is why Continue opened 1.
    crate::sources::joins::note_alone(&seated.state.cache_pool, &scope_of(ORDER[0]), 1);
    crate::sources::joins::record(&seated.state.cache_pool, &scope_of(ORDER[1]), ONE_TWO);
    let told = placed(&seated).await;
    assert!(told.body.contains(r#""episode":"2""#), "{}", told.body);
    assert!(!told.body.contains("covers_split"), "{}", told.body);
    let rows = history(&seated.state);
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(rows[0].ep_no, "2");
}

#[tokio::test]
async fn a_place_in_the_next_episode_opens_the_joined_file_served_saying_where_that_one_begins() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    crate::sources::joins::record(&seated.state.cache_pool, &scope_of(ORDER[0]), ONE_TWO);
    let told = placed(&seated).await;
    assert!(told.body.contains(r#""episode":"1""#), "{}", told.body);
    assert!(told.body.contains(r#""covers_to":2"#), "{}", told.body);
    assert!(
        told.body.contains(r#""covers_split":1440"#),
        "{}",
        told.body
    );
    assert_eq!(history(&seated.state)[0].ep_no, "1");
}

#[tokio::test]
async fn a_place_in_the_next_episode_opens_a_file_its_play_cannot_say_of_as_asked() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let told = placed(&seated).await;
    assert!(told.body.contains(r#""episode":"1""#), "{}", told.body);
    assert!(!told.body.contains("covers_to"), "{}", told.body);
    assert_eq!(history(&seated.state)[0].ep_no, "1");
}

#[tokio::test]
async fn a_place_in_the_next_episode_played_in_another_copys_file_plays_the_next_episode() {
    // The listing source lists the show twice; its uncensored copy
    // lists 1 and 2 apart. The numbered copy keeps 1 and 2 as one file,
    // which is why Continue opened 1, but the play is served the
    // uncensored copy's 1, which nothing kept says reaches 2.
    const UNCENSORED: &str = "https://cdn.invalid/uncensored/master.m3u8";
    let card = |slug: &str, title: &str| crate::scraper::provider::BrowseHit {
        slug: slug.into(),
        title: title.into(),
        kind: None,
        jname: None,
    };
    let kitsu = kitsu().await;
    let holding = Holding {
        sites: [Vec::new(), Vec::new()],
        listing: vec![1, 2],
    };
    let seated = seated_with(&kitsu, true, &holding, "Show 1", |table| {
        table
            .no_hits()
            .search_default(vec![
                card("show-1-7", "Show 1"),
                card("show-1-uncensored-8", "Show 1 (Uncensored)"),
            ])
            .listing(8, crate::scraper::table_provider::listing_of(8, 2))
            .year(7, Some(1998))
            .year(8, Some(1998))
            .stream(8001, "sub", UNCENSORED)
            .mode(8001, "sub", true)
            .stream(8002, "sub", UNCENSORED)
            .mode(8002, "sub", true)
    });
    for id in ORDER.iter().copied() {
        crate::sources::joins::record(&seated.state.cache_pool, &scope_of(id), ONE_TWO);
    }
    let app = test_router(Arc::clone(&seated.state));
    let uri = format!(
        "/api/play/stream?{}",
        query_of(&with(&json!({ "place": "2", "version": "uncensored" })))
    );
    let told = told(send(&app, "GET", &uri, None).await).await;
    assert!(told.body.contains(r#""episode":"2""#), "{}", told.body);
    assert!(
        told.body.contains(r#""version":"uncensored""#),
        "{}",
        told.body
    );
    assert!(!told.body.contains("covers_to"), "{}", told.body);
    assert_eq!(history(&seated.state)[0].ep_no, "2");
}

/// The site [`seated`] stands in for `id`.
fn site_of(seated: &Seated, id: SourceId) -> &StoodIn {
    let at = by_number()
        .iter()
        .position(|of| *of == id)
        .expect("a source asked by number");
    &seated.sites[at]
}

#[tokio::test]
async fn a_history_cleared_while_the_first_episode_resolves_takes_the_later_one_played_instead() {
    // The play of 2 for a file of 1 alone is the same play: a history
    // cleared while it was out keeps no row of it.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    crate::sources::joins::note_alone(&seated.state.cache_pool, &scope_of(ORDER[0]), 1);
    crate::sources::joins::record(&seated.state.cache_pool, &scope_of(ORDER[1]), ONE_TWO);
    site_of(&seated, ORDER[0]).clearing_history(&seated.state);
    let told = placed(&seated).await;
    assert!(told.body.contains(r#""episode":"2""#), "{}", told.body);
    assert_eq!(history(&seated.state), Vec::new());
}

#[tokio::test]
async fn a_place_in_the_next_episode_no_source_has_plays_the_file_served_as_asked() {
    let kitsu = kitsu().await;
    let holding = Holding {
        sites: [vec![1], vec![1]],
        listing: vec![1],
    };
    let seated = seated(&kitsu, true, &holding);
    crate::sources::joins::note_alone(&seated.state.cache_pool, &scope_of(ORDER[0]), 1);
    let told = placed(&seated).await;
    assert!(told.body.contains(r#""episode":"1""#), "{}", told.body);
    assert_eq!(history(&seated.state)[0].ep_no, "1");
}

#[tokio::test]
async fn a_place_in_the_next_episode_whose_sources_fail_now_fails_the_play_as_any_failing_play() {
    // The later episode may be there: its sources failing is not that
    // nothing has it, and playing the first instead would lose the place.
    let kitsu = kitsu().await;
    let holding = Holding {
        sites: [vec![1, 2], vec![1, 2]],
        listing: vec![1],
    };
    let seated = seated(&kitsu, true, &holding);
    crate::sources::joins::note_alone(&seated.state.cache_pool, &scope_of(ORDER[0]), 1);
    for site in &seated.sites {
        site.failing_at(2);
    }
    let told = placed(&seated).await;
    assert!(told.body.contains("event: error"), "{}", told.body);
    assert!(!told.body.contains(r#""episode":"1""#), "{}", told.body);
    assert_eq!(history(&seated.state), Vec::new());
}

#[cfg(unix)]
#[tokio::test]
async fn with_the_switch_on_a_handoffs_watch_the_history_refused_is_handed_back_to_try_again() {
    // The program is open, so the handoff cannot fail: it answers the
    // watch's token, and the renderer sends it back until the history
    // takes it.
    use std::os::unix::fs::PermissionsExt;
    for route in ["/api/play/external", "/api/play/syncplay"] {
        let kitsu = kitsu().await;
        let seated = seated(&kitsu, true, &Holding::everything());
        let dir = tempfile::tempdir().expect("dir");
        let argv = dir.path().join("argv");
        let program = dir.path().join("program");
        std::fs::write(
            &program,
            format!(
                "#!/bin/sh\n{}\n",
                crate::stub_file::publish(&argv, "printf '%s\\n' \"$@\"")
            ),
        )
        .expect("a program");
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        let config = crate::config::Config {
            external_player: program.display().to_string(),
            syncplay_binary: program.display().to_string(),
            ..crate::config::Config::default()
        };
        crate::config::write_config(&seated.state.config_path, &config).expect("settings");
        let app = test_router(Arc::clone(&seated.state));
        // Every write of the history refused: a folder at the name its
        // new copy is written under.
        let refused = seated.state.history_path.with_file_name("history.new");
        std::fs::create_dir_all(refused.join("inside")).expect("the folder");

        let opened = told(send(&app, "POST", route, Some(PLAY)).await).await;
        assert_eq!(
            opened.status,
            StatusCode::ACCEPTED,
            "{route}: {}",
            opened.body
        );
        handed(&argv).await;
        let answer: Value = serde_json::from_str(&opened.body).expect("an answer");
        let token = answer["unsaved_watch"]
            .as_str()
            .unwrap_or_else(|| panic!("{route}: the watch handed back: {answer}"))
            .to_owned();
        let uri = format!("/api/play/unsaved-watch/{token}");

        let again = told(send(&app, "POST", &uri, None).await).await;
        assert_eq!(again.status, StatusCode::INTERNAL_SERVER_ERROR, "{route}");
        assert!(
            again.body.contains("error.io.generic"),
            "{route}: {}",
            again.body
        );
        assert_eq!(history(&seated.state), [], "{route}");

        std::fs::remove_dir_all(&refused).expect("writes allowed");
        let saved = send(&app, "POST", &uri, None).await;
        assert_eq!(saved.status(), StatusCode::NO_CONTENT, "{route}");
        let rows_now = history(&seated.state);
        assert_eq!(rows_now.len(), 1, "{route}: {rows_now:?}");
        assert_eq!(rows_now[0].id, "kitsu:1");
        assert!(rows_now[0].watched_at.is_some());

        // Recorded, sent again (a try whose answer was lost), it
        // answers saved.
        let again = send(&app, "POST", &uri, None).await;
        assert_eq!(again.status(), StatusCode::NO_CONTENT, "{route}");

        // A handoff whose watch the history took hands nothing back.
        std::fs::remove_file(&argv).expect("argv cleared");
        let opened = told(send(&app, "POST", route, Some(PLAY)).await).await;
        assert_eq!(
            opened.status,
            StatusCode::ACCEPTED,
            "{route}: {}",
            opened.body
        );
        handed(&argv).await;
        assert_eq!(opened.body, "{}", "{route}");
    }
}

#[tokio::test]
async fn a_watch_token_this_backend_does_not_keep_is_not_on_record() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    let told = told(send(&app, "POST", "/api/play/unsaved-watch/0-1", None).await).await;
    assert_eq!(told.status, StatusCode::NOT_FOUND);
    assert!(
        told.body.contains("error.play.not_on_record"),
        "{}",
        told.body
    );
}

#[path = "play_routes_switched_test.rs"]
mod switched;

#[path = "play_routes_remembered_test.rs"]
mod remembered;
