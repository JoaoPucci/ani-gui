//! The proxy charges every fetch it makes on the player's behalf —
//! segments, playlists, subtitle tracks — to the host's budget: a burst
//! passes at once, the request after it waits a refill, and each
//! proxy's budget is its own. Mounted by `#[path]` beside the other
//! proxy tests.

use std::time::Duration;

use super::*;
use tower::ServiceExt as _;
use wiremock::matchers::{method, path as wm_path};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// A proxy over `master` with the budget given, on the client the app
/// builds — the one the hop of a redirect is visible to.
fn proxy_with(
    master: &str,
    host_budget: std::sync::Arc<host_budget::HostBudget>,
) -> (Router, SessionId, AppSecret) {
    let secret = AppSecret::from_bytes([7u8; 32]);
    let sessions = SessionTable::new();
    let session = StreamSession::new_with_kind(
        url::Url::parse(master).expect("master url"),
        MediaKind::Hls,
        "https://embed.example/".to_string(),
    );
    let id = session.id;
    sessions.insert(session);
    let state = ProxyState {
        sessions,
        secret: secret.clone(),
        client: upstream::build_client().expect("client builds"),
        origin: ProxyOrigin::new("127.0.0.1", 1),
        host_budget,
    };
    (build_router(state), id, secret)
}

fn proxy_on(master: &str) -> (Router, SessionId, AppSecret) {
    proxy_with(master, host_budget::HostBudget::fresh())
}

fn on_hand(budget: &host_budget::HostBudget, server: &MockServer) -> Option<f64> {
    let url = url::Url::parse(&server.uri()).expect("server url");
    budget.on_hand(&host_budget::host_key(&url))
}

async fn get(router: Router, uri: &str) -> StatusCode {
    router
        .oneshot(
            axum::http::Request::builder()
                .uri(uri)
                .body(axum::body::Body::empty())
                .expect("request"),
        )
        .await
        .expect("router responds")
        .status()
}

#[tokio::test]
async fn the_request_after_the_burst_waits_a_refill() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/seg.ts"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"payload".to_vec()))
        .mount(&server)
        .await;
    let (router, id, secret) = proxy_on("https://cdn.example/master.m3u8");
    let seg = format!("{}/seg.ts", server.uri());
    let token = sign_segment(&secret, id, &seg);
    let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(seg.as_bytes());
    let uri = format!("/s/{}/seg?u={encoded}&t={token}", id.as_string());
    // The budget's clock is held still through the burst. On the real
    // clock a runner slow enough to take a refill over twenty requests
    // to a local server failed the burst's bound, and the bucket
    // refilled meanwhile, so the next request could find a token
    // rightly matured and the last bound passed with nothing having
    // waited. Held, the burst is served at one instant whatever its
    // requests cost in real time; a request in it that waited for a
    // token would wait until the hold gave up, and the burst would
    // show the time that took.
    let frozen = crate::held::freeze();
    let start = tokio::time::Instant::now();
    for _ in 0..host_budget::SEGMENT_BURST {
        assert_eq!(get(router.clone(), &uri).await, StatusCode::OK);
    }
    let burst_done = tokio::time::Instant::now();
    assert_eq!(
        burst_done - start,
        Duration::ZERO,
        "the burst is served without waiting"
    );
    frozen.thaw().await;
    // The bucket was spent at `start`, so the token the next request
    // needs matures a refill after it, on a clock that runs again from
    // there: a slow runner only adds to the wait, never takes from it.
    assert_eq!(get(router.clone(), &uri).await, StatusCode::OK);
    let after = tokio::time::Instant::now();
    assert!(
        after - start >= host_budget::SEGMENT_REFILL,
        "the request after the burst waited a refill: {:?}",
        after - start
    );
}

#[tokio::test]
async fn a_playlist_fetch_spends_the_budget_too() {
    // The host counts every request, and playlists come from it like
    // segments do: a master fetched past the burst waits a refill.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/master.m3u8"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string("#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4,\nseg.ts\n"),
        )
        .mount(&server)
        .await;
    let (router, id, _secret) = proxy_on(&format!("{}/master.m3u8", server.uri()));
    let uri = format!("/s/{}/master.m3u8", id.as_string());
    // Held still through the burst, as in the test above.
    let frozen = crate::held::freeze();
    let start = tokio::time::Instant::now();
    for _ in 0..host_budget::SEGMENT_BURST {
        assert_eq!(get(router.clone(), &uri).await, StatusCode::OK);
    }
    let burst_done = tokio::time::Instant::now();
    assert_eq!(
        burst_done - start,
        Duration::ZERO,
        "the burst is served without waiting"
    );
    frozen.thaw().await;
    assert_eq!(get(router.clone(), &uri).await, StatusCode::OK);
    assert!(
        tokio::time::Instant::now() - start >= host_budget::SEGMENT_REFILL,
        "the playlist fetch past the burst waited a refill"
    );
}

#[tokio::test]
async fn a_subtitle_track_fetch_spends_the_budget_too() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/en.vtt"))
        .respond_with(ResponseTemplate::new(200).set_body_string("WEBVTT\n\n"))
        .mount(&server)
        .await;
    let sessions = SessionTable::new();
    let mut session = StreamSession::new_with_kind(
        url::Url::parse("https://cdn.example/master.m3u8").expect("master url"),
        MediaKind::Hls,
        "https://embed.example/".to_string(),
    );
    session.subtitles = vec![crate::scraper::provider::SubtitleTrack {
        lang: "en".into(),
        label: "English".into(),
        default: true,
        url: format!("{}/en.vtt", server.uri()),
    }];
    let id = session.id;
    sessions.insert(session);
    let router = build_router(ProxyState {
        sessions,
        secret: AppSecret::from_bytes([7u8; 32]),
        client: reqwest::Client::new(),
        origin: ProxyOrigin::new("127.0.0.1", 1),
        host_budget: host_budget::HostBudget::fresh(),
    });
    // A track is background traffic: it takes the burst down to the
    // player's reserve and no further, and the track after that waits
    // a refill.
    let uri = format!("/s/{}/sub/0.vtt", id.as_string());
    // Held still through the burst, as in the test above.
    let frozen = crate::held::freeze();
    let start = tokio::time::Instant::now();
    for _ in 0..(host_budget::SEGMENT_BURST - host_budget::BACKGROUND_RESERVE) {
        assert_eq!(get(router.clone(), &uri).await, StatusCode::OK);
    }
    let burst_done = tokio::time::Instant::now();
    assert_eq!(
        burst_done - start,
        Duration::ZERO,
        "the burst above the reserve is served without waiting"
    );
    frozen.thaw().await;
    assert_eq!(get(router.clone(), &uri).await, StatusCode::OK);
    assert!(
        tokio::time::Instant::now() - start >= host_budget::SEGMENT_REFILL,
        "the track fetch that would take the reserve waited a refill"
    );
}

#[tokio::test]
async fn a_media_playlist_fetch_through_the_segment_route_spends_the_budget_too() {
    // A media playlist reaches the host through the segment route's
    // manifest branch; it is charged like the segments that follow it.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/index.m3u8"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string("#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4,\nseg.ts\n#EXT-X-ENDLIST\n"),
        )
        .mount(&server)
        .await;
    let (router, id, secret) = proxy_on("https://cdn.example/master.m3u8");
    let playlist = format!("{}/index.m3u8", server.uri());
    let token = sign_segment(&secret, id, &playlist);
    let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(playlist.as_bytes());
    let uri = format!("/s/{}/seg?u={encoded}&t={token}", id.as_string());
    // Held still through the burst, as in the test above.
    let frozen = crate::held::freeze();
    let start = tokio::time::Instant::now();
    for _ in 0..host_budget::SEGMENT_BURST {
        assert_eq!(get(router.clone(), &uri).await, StatusCode::OK);
    }
    let burst_done = tokio::time::Instant::now();
    assert_eq!(
        burst_done - start,
        Duration::ZERO,
        "the burst is served without waiting"
    );
    frozen.thaw().await;
    assert_eq!(get(router.clone(), &uri).await, StatusCode::OK);
    assert!(
        tokio::time::Instant::now() - start >= host_budget::SEGMENT_REFILL,
        "the media playlist fetch past the burst waited a refill"
    );
}

#[tokio::test]
async fn each_proxy_owns_its_budget() {
    // The tests' mock servers are pooled and their ports recycled, so
    // a budget global to the process would hand the next router a
    // bucket the previous one spent. A budget belongs to the state it
    // was built with — the app's, in production, and each test's
    // here: a second proxy built with its own against the same host
    // starts with a full burst.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/seg.ts"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"payload".to_vec()))
        .mount(&server)
        .await;
    let seg = format!("{}/seg.ts", server.uri());
    let (first, id_a, secret_a) = proxy_on("https://cdn.example/master.m3u8");
    let uri_a = format!(
        "/s/{}/seg?u={}&t={}",
        id_a.as_string(),
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(seg.as_bytes()),
        sign_segment(&secret_a, id_a, &seg)
    );
    for _ in 0..host_budget::SEGMENT_BURST {
        assert_eq!(get(first.clone(), &uri_a).await, StatusCode::OK);
    }
    let (second, id_b, secret_b) = proxy_on("https://cdn.example/master.m3u8");
    let uri_b = format!(
        "/s/{}/seg?u={}&t={}",
        id_b.as_string(),
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(seg.as_bytes()),
        sign_segment(&secret_b, id_b, &seg)
    );
    // Held still through the second burst, as in the tests above: a
    // request in it that waited for a token would show as time gone.
    let frozen = crate::held::freeze();
    let start = tokio::time::Instant::now();
    for _ in 0..host_budget::SEGMENT_BURST {
        assert_eq!(get(second.clone(), &uri_b).await, StatusCode::OK);
    }
    assert_eq!(
        tokio::time::Instant::now() - start,
        Duration::ZERO,
        "the second proxy's burst is its own"
    );
    frozen.thaw().await;
}

#[tokio::test]
async fn a_redirect_hop_is_charged_to_the_host_it_lands_on() {
    // The master the session stored redirects to another server.
    // Each hop is a request the host that answers it counts: the
    // server that redirected spent a token, and so did the one that
    // served the manifest — where a transport following the redirect
    // on its own charged the first and left the second unpaced.
    let origin = MockServer::start().await;
    let target = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/master.m3u8"))
        .respond_with(
            ResponseTemplate::new(302)
                .insert_header("location", format!("{}/real.m3u8", target.uri()).as_str()),
        )
        .mount(&origin)
        .await;
    Mock::given(method("GET"))
        .and(wm_path("/real.m3u8"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string("#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4,\nseg.ts\n"),
        )
        .mount(&target)
        .await;
    let budget = host_budget::HostBudget::fresh();
    let (router, id, _secret) =
        proxy_with(&format!("{}/master.m3u8", origin.uri()), budget.clone());
    let uri = format!("/s/{}/master.m3u8", id.as_string());
    assert_eq!(get(router, &uri).await, StatusCode::OK);
    let one_spent = Some(f64::from(host_budget::SEGMENT_BURST - 1));
    assert_eq!(
        on_hand(&budget, &origin),
        one_spent,
        "the server that redirected answered a request"
    );
    assert_eq!(
        on_hand(&budget, &target),
        one_spent,
        "the server the redirect landed on answered one too"
    );
}

#[tokio::test]
async fn a_subtitle_track_the_player_loads_waits_behind_its_media() {
    // The player loads every attached track through the proxy beside
    // its segments. A track is not what keeps playback going: asked
    // first, with the budget spent, it still reaches the host after a
    // media request that arrived later has had its token.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/en.vtt"))
        .respond_with(ResponseTemplate::new(200).set_body_string("WEBVTT\n\n"))
        .mount(&server)
        .await;
    let url = url::Url::parse(&format!("{}/en.vtt", server.uri())).expect("url");
    let key = host_budget::host_key(&url);
    let budget = host_budget::HostBudget::new(1, Duration::from_millis(500));
    // The budget's clock stands still from the spend until the track
    // is seen waiting. On the real clock the token matures half a
    // second after the spend, and a runner that takes that long to
    // build the client, or between two looks at the budget, finds the
    // track served with nothing having waited: the state this test
    // waits for never comes. Paused, the token cannot mature before
    // the track asks, so the track waits, and the media request sees
    // it there. The media request gives the clock back before it joins
    // the line, with nothing between the two that lets the track run:
    // from there the order is the budget's, on the real clock.
    tokio::time::pause();
    budget.admit(&key).await;
    let client = upstream::build_client().expect("client builds");
    let track = async {
        let body = upstream::fetch_subtitle(&client, &budget, &url, "").await;
        (body.is_ok(), tokio::time::Instant::now())
    };
    // Asked first: the track is waiting at the budget before the media
    // request arrives. Until then a media request taken first proves
    // nothing about which waits for which.
    let media = async {
        crate::held::until("the track waiting at the budget", || {
            budget.background_waiting(&key)
        })
        .await;
        tokio::time::resume();
        budget.admit(&key).await;
        tokio::time::Instant::now()
    };
    let ((served, track_done), media_admitted) = tokio::join!(track, media);
    assert!(served, "the track was served");
    assert!(
        media_admitted < track_done,
        "the media request, arriving later, was admitted before the track was fetched"
    );
}

/// A session the app opens for its own download, not for the player.
fn background_proxy(
    master: &str,
    budget: std::sync::Arc<host_budget::HostBudget>,
) -> (Router, SessionTable, SessionId, AppSecret) {
    background_proxy_of(master, MediaKind::Hls, budget)
}

fn background_proxy_of(
    master: &str,
    kind: MediaKind,
    budget: std::sync::Arc<host_budget::HostBudget>,
) -> (Router, SessionTable, SessionId, AppSecret) {
    let secret = AppSecret::from_bytes([7u8; 32]);
    let sessions = SessionTable::new();
    let session = StreamSession::background(
        url::Url::parse(master).expect("master url"),
        kind,
        String::new(),
        Duration::from_secs(60),
    );
    let id = session.id;
    sessions.insert(session);
    let router = build_router(ProxyState {
        sessions: sessions.clone(),
        secret: secret.clone(),
        client: upstream::build_client().expect("client builds"),
        origin: ProxyOrigin::new("127.0.0.1", 1),
        host_budget: budget,
    });
    (router, sessions, id, secret)
}

#[tokio::test]
async fn a_downloads_fetches_through_the_proxy_are_not_playback() {
    // The download fetches through the proxy while an episode plays;
    // its playlists and segments are not the player's, and marking
    // playback live on them would keep the download paced — by its
    // own requests — long after the player stopped.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/master.m3u8"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string("#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4,\nseg.ts\n"),
        )
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(wm_path("/seg.ts"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"payload".to_vec()))
        .mount(&server)
        .await;
    let (router, sessions, id, secret) = background_proxy(
        &format!("{}/master.m3u8", server.uri()),
        host_budget::HostBudget::fresh(),
    );
    assert_eq!(
        get(
            router.clone(),
            &format!("/s/{}/master.m3u8", id.as_string())
        )
        .await,
        StatusCode::OK
    );
    let seg = format!("{}/seg.ts", server.uri());
    let token = sign_segment(&secret, id, &seg);
    let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(seg.as_bytes());
    assert_eq!(
        get(
            router,
            &format!("/s/{}/seg?u={encoded}&t={token}", id.as_string())
        )
        .await,
        StatusCode::OK
    );
    assert!(
        !sessions.playback_live(Duration::from_secs(30)),
        "the download's own fetches did not mark playback live"
    );
}

#[tokio::test]
async fn a_downloads_segment_through_the_proxy_waits_behind_the_player() {
    // The download's requests are background traffic at the budget: a
    // segment it asked for first, with the budget spent, reaches the
    // host after a player's request that arrived later.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/seg.ts"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"payload".to_vec()))
        .mount(&server)
        .await;
    let seg = format!("{}/seg.ts", server.uri());
    let key = host_budget::host_key(&url::Url::parse(&seg).expect("url"));
    let budget = std::sync::Arc::new(host_budget::HostBudget::new(1, Duration::from_millis(500)));
    // The budget's clock stands still from the spend until the segment
    // is seen waiting. On the real clock the token matures half a
    // second after the spend, and a runner that takes that long to set
    // up the proxy, or between two looks at the budget, finds the
    // segment served with nothing having waited: the state this test
    // waits for never comes. Paused, the token cannot mature before the
    // segment asks, so the segment waits, and the player sees it
    // there. The player gives the clock back before it joins the line,
    // with nothing between the two that lets the segment run: from
    // there the order is the budget's, on the real clock.
    tokio::time::pause();
    budget.admit(&key).await;
    let (router, _sessions, id, secret) = background_proxy(
        "https://cdn.example/master.m3u8",
        std::sync::Arc::clone(&budget),
    );
    let token = sign_segment(&secret, id, &seg);
    let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(seg.as_bytes());
    let uri = format!("/s/{}/seg?u={encoded}&t={token}", id.as_string());
    let download = async {
        let status = get(router, &uri).await;
        (status, tokio::time::Instant::now())
    };
    // Asked first: the download's segment is waiting at the budget
    // before the player's request arrives. Until then a player's
    // request taken first proves nothing about which waits for which.
    let player = async {
        crate::held::until("the download's segment waiting at the budget", || {
            budget.background_waiting(&key)
        })
        .await;
        tokio::time::resume();
        budget.admit(&key).await;
        tokio::time::Instant::now()
    };
    let ((status, download_done), player_admitted) = tokio::join!(download, player);
    assert_eq!(status, StatusCode::OK);
    assert!(
        player_admitted < download_done,
        "the player's request, arriving later, was admitted before the download's segment"
    );
}

#[test]
fn a_downloads_session_lives_as_long_as_it_is_given() {
    // A download fetching through the proxy can run far longer than a
    // player's session is kept: its session lives for the time the
    // download is given.
    let long = Duration::from_secs(24 * 60 * 60);
    let session = StreamSession::background(
        url::Url::parse("https://cdn.example/master.m3u8").expect("url"),
        MediaKind::Hls,
        String::new(),
        long,
    );
    let left = session
        .expires_at
        .duration_since(std::time::SystemTime::now())
        .expect("in the future");
    assert!(left > long - Duration::from_secs(5), "{left:?}");
    assert!(session.background);
}

/// The response's status once its whole body has been read — the
/// streaming routes note media chunk by chunk as the body is read.
async fn get_drained(router: Router, uri: &str) -> StatusCode {
    let resp = router
        .oneshot(
            axum::http::Request::builder()
                .uri(uri)
                .body(axum::body::Body::empty())
                .expect("request"),
        )
        .await
        .expect("router responds");
    let status = resp.status();
    axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .expect("body read");
    status
}

/// The segment route's URI for `upstream` carrying `marks` — the
/// query pairs the rewrite writes after the token — signed with them,
/// as the rewrite signs what it writes.
fn marked_uri(secret: &AppSecret, id: SessionId, upstream: &str, marks: &str) -> String {
    let token = sign_marked(secret, id, upstream, marks);
    let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(upstream.as_bytes());
    format!("/s/{}/seg?u={encoded}&t={token}&{marks}", id.as_string())
}

fn seg_uri(secret: &AppSecret, id: SessionId, upstream: &str) -> String {
    let token = sign_segment(secret, id, upstream);
    let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(upstream.as_bytes());
    format!("/s/{}/seg?u={encoded}&t={token}", id.as_string())
}

#[tokio::test]
async fn a_downloads_media_playlist_and_segment_bodies_are_not_playback() {
    // Every path a download's fetch takes through the segment route —
    // a media playlist, and a segment whose body is read to its end —
    // leaves playback as it was.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/v/index.m3u8"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string("#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4,\nseg.ts\n"),
        )
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(wm_path("/v/seg.ts"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![7u8; 64 * 1024]))
        .mount(&server)
        .await;
    let (router, sessions, id, secret) = background_proxy(
        &format!("{}/master.m3u8", server.uri()),
        host_budget::HostBudget::fresh(),
    );
    let playlist = format!("{}/v/index.m3u8", server.uri());
    assert_eq!(
        get_drained(router.clone(), &seg_uri(&secret, id, &playlist)).await,
        StatusCode::OK
    );
    let seg = format!("{}/v/seg.ts", server.uri());
    assert_eq!(
        get_drained(router, &seg_uri(&secret, id, &seg)).await,
        StatusCode::OK
    );
    assert!(
        !sessions.playback_live(Duration::from_secs(30)),
        "the download's playlist and segment bodies did not mark playback live"
    );
}

#[tokio::test]
async fn a_downloads_mp4_body_is_not_playback() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/episode.mp4"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![7u8; 64 * 1024]))
        .mount(&server)
        .await;
    let (router, sessions, id, _secret) = background_proxy_of(
        &format!("{}/episode.mp4", server.uri()),
        MediaKind::Mp4,
        host_budget::HostBudget::fresh(),
    );
    assert_eq!(
        get_drained(router, &format!("/s/{}/file.mp4", id.as_string())).await,
        StatusCode::OK
    );
    assert!(
        !sessions.playback_live(Duration::from_secs(30)),
        "the download's mp4 body did not mark playback live"
    );
}

#[tokio::test]
async fn a_players_drained_segment_does_mark_playback() {
    // The same drained segment through a player's session marks
    // playback live — the cases above hold because the session is the
    // download's, not because a drained body notes nothing.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/v/seg.ts"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![7u8; 64 * 1024]))
        .mount(&server)
        .await;
    let secret = AppSecret::from_bytes([7u8; 32]);
    let sessions = SessionTable::new();
    let session = StreamSession::new_with_kind(
        url::Url::parse(&format!("{}/master.m3u8", server.uri())).expect("url"),
        MediaKind::Hls,
        String::new(),
    );
    let id = session.id;
    sessions.insert(session);
    let router = build_router(ProxyState {
        sessions: sessions.clone(),
        secret: secret.clone(),
        client: upstream::build_client().expect("client builds"),
        origin: ProxyOrigin::new("127.0.0.1", 1),
        host_budget: host_budget::HostBudget::fresh(),
    });
    let seg = format!("{}/v/seg.ts", server.uri());
    assert_eq!(
        get_drained(router, &seg_uri(&secret, id, &seg)).await,
        StatusCode::OK
    );
    assert!(sessions.playback_live(Duration::from_secs(30)));
}

/// A player's segment fetch tells the budget what the player needs: the
/// rendition it feeds and the playback it buys, from the segment's own
/// proxied URI. A download's segment through the proxy tells it
/// nothing — the download is not what has to keep pace.
#[tokio::test]
async fn a_players_segment_fetch_notes_its_rendition_and_a_downloads_does_not() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/seg.ts"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"payload".to_vec()))
        .mount(&server)
        .await;
    let host = host_budget::host_key(&url::Url::parse(&server.uri()).expect("server url"));
    let seg = format!("{}/seg.ts", server.uri());

    let player_budget = host_budget::HostBudget::fresh();
    let (router, id, secret) = proxy_with("https://cdn.example/master.m3u8", player_budget.clone());
    let uri = marked_uri(&secret, id, &seg, "r=main&d=5000");
    assert_eq!(get_drained(router, &uri).await, StatusCode::OK);
    assert!(
        (player_budget.player_demand(&host) - 0.2).abs() < 1e-9,
        "a five-second segment every five seconds"
    );

    let download_budget = host_budget::HostBudget::fresh();
    let (router, _sessions, id, secret) =
        background_proxy("https://cdn.example/master.m3u8", download_budget.clone());
    let uri = marked_uri(&secret, id, &seg, "r=main&d=5000");
    assert_eq!(get_drained(router, &uri).await, StatusCode::OK);
    assert_eq!(download_budget.player_demand(&host), 0.0);
}

/// A segment the CDN redirects to an edge is a request the edge counts:
/// the player's need is noted at every host a hop of its fetch lands
/// on, so the edge leaves the player its share as well.
#[tokio::test]
async fn a_redirected_segment_notes_the_players_need_at_the_host_it_lands_on() {
    let origin = MockServer::start().await;
    let edge = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/seg.ts"))
        .respond_with(
            ResponseTemplate::new(302)
                .insert_header("location", format!("{}/seg.ts", edge.uri()).as_str()),
        )
        .mount(&origin)
        .await;
    Mock::given(method("GET"))
        .and(wm_path("/seg.ts"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"payload".to_vec()))
        .mount(&edge)
        .await;
    let budget = host_budget::HostBudget::fresh();
    let (router, id, secret) = proxy_with("https://cdn.example/master.m3u8", budget.clone());
    let seg = format!("{}/seg.ts", origin.uri());
    let uri = marked_uri(&secret, id, &seg, "r=main&d=5000");
    assert_eq!(get_drained(router, &uri).await, StatusCode::OK);
    let edge_host = host_budget::host_key(&url::Url::parse(&edge.uri()).expect("edge url"));
    assert!(
        (budget.player_demand(&edge_host) - 0.2).abs() < 1e-9,
        "the edge knows the player's need"
    );
}

/// A rendition playlist the master named as audio comes back with its
/// segments named as audio, whatever its URL: the stream kind travels
/// from the master to every segment.
#[tokio::test]
async fn a_rendition_playlist_names_its_segments_by_the_stream_the_master_gave_it() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/a/en.m3u8"))
        .respond_with(ResponseTemplate::new(200).set_body_string(
            "#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5.0,\nseg.aac\n#EXT-X-ENDLIST\n",
        ))
        .mount(&server)
        .await;
    let (router, id, secret) = proxy_on("https://cdn.example/master.m3u8");
    let playlist = format!("{}/a/en.m3u8", server.uri());
    let uri = marked_uri(&secret, id, &playlist, "k=pl&s=audio");
    let resp = router
        .oneshot(
            axum::http::Request::builder()
                .uri(uri)
                .body(axum::body::Body::empty())
                .expect("request"),
        )
        .await
        .expect("router responds");
    assert_eq!(resp.status(), StatusCode::OK);
    let body = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .expect("body");
    let body = String::from_utf8(body.to_vec()).expect("utf8");
    let segment = body
        .lines()
        .find(|l| l.contains("/seg?u="))
        .expect("a segment");
    assert!(segment.contains("&r=audio&d=5000"), "{segment}");
}

/// A player's request that buys no playback the budget can read — a
/// key, an init segment, a segment whose URI names no kind — still
/// takes a token its turns count, so it counts toward what the player
/// needs. A download's through the proxy counts toward nothing.
#[tokio::test]
async fn a_players_other_request_notes_its_need_and_a_downloads_does_not() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/key.bin"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![1u8; 16]))
        .mount(&server)
        .await;
    let host = host_budget::host_key(&url::Url::parse(&server.uri()).expect("server url"));
    let key = format!("{}/key.bin", server.uri());

    let player_budget = host_budget::HostBudget::fresh();
    let (router, id, secret) = proxy_with("https://cdn.example/master.m3u8", player_budget.clone());
    assert_eq!(
        get_drained(router, &seg_uri(&secret, id, &key)).await,
        StatusCode::OK
    );
    assert!(
        player_budget.player_demand(&host) > 0.0,
        "the key counts toward the player's need"
    );

    let download_budget = host_budget::HostBudget::fresh();
    let (router, _sessions, id, secret) =
        background_proxy("https://cdn.example/master.m3u8", download_budget.clone());
    assert_eq!(
        get_drained(router, &seg_uri(&secret, id, &key)).await,
        StatusCode::OK
    );
    assert_eq!(download_budget.player_demand(&host), 0.0);
}

/// A player's playlist fetch counts toward its need too: a live
/// playlist is fetched again as often as it gains a segment.
#[tokio::test]
async fn a_players_playlist_fetch_notes_its_need() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/v/index.m3u8"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string("#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5.0,\nseg.ts\n"),
        )
        .mount(&server)
        .await;
    let host = host_budget::host_key(&url::Url::parse(&server.uri()).expect("server url"));
    let budget = host_budget::HostBudget::fresh();
    let (router, id, secret) = proxy_with("https://cdn.example/master.m3u8", budget.clone());
    let playlist = format!("{}/v/index.m3u8", server.uri());
    let uri = marked_uri(&secret, id, &playlist, "k=pl&s=main");
    assert_eq!(get_drained(router, &uri).await, StatusCode::OK);
    assert!(budget.player_demand(&host) > 0.0);
}

/// A key the CDN redirects to an edge is noted at the edge, the host
/// that counts the request that took the token.
#[tokio::test]
async fn a_redirected_key_notes_the_players_need_at_the_host_it_lands_on() {
    let origin = MockServer::start().await;
    let edge = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/key.bin"))
        .respond_with(
            ResponseTemplate::new(302)
                .insert_header("location", format!("{}/key.bin", edge.uri()).as_str()),
        )
        .mount(&origin)
        .await;
    Mock::given(method("GET"))
        .and(wm_path("/key.bin"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![1u8; 16]))
        .mount(&edge)
        .await;
    let budget = host_budget::HostBudget::fresh();
    let (router, id, secret) = proxy_with("https://cdn.example/master.m3u8", budget.clone());
    let key = format!("{}/key.bin", origin.uri());
    assert_eq!(
        get_drained(router, &seg_uri(&secret, id, &key)).await,
        StatusCode::OK
    );
    let edge_host = host_budget::host_key(&url::Url::parse(&edge.uri()).expect("edge url"));
    assert!(budget.player_demand(&edge_host) > 0.0, "the edge knows");
}

/// A master's variables reach the media playlists that import them:
/// through the proxy's routes, a variant and its segments built from
/// a variable the master defines come back as the URIs it spells.
#[tokio::test]
async fn a_media_playlist_imports_its_masters_variables_through_the_proxy() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/a/master.m3u8"))
        .respond_with(ResponseTemplate::new(200).set_body_string(format!(
            "#EXTM3U\n#EXT-X-VERSION:11\n#EXT-X-DEFINE:NAME=\"edge\",VALUE=\"{}/e\"\n\
             #EXT-X-STREAM-INF:BANDWIDTH=1\n{{$edge}}/v.m3u8\n",
            server.uri()
        )))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(wm_path("/e/v.m3u8"))
        .respond_with(ResponseTemplate::new(200).set_body_string(
            "#EXTM3U\n#EXT-X-VERSION:11\n#EXT-X-DEFINE:IMPORT=\"edge\"\n\
             #EXT-X-TARGETDURATION:5\n#EXTINF:5.0,\n{$edge}/s0.ts\n#EXT-X-ENDLIST\n",
        ))
        .mount(&server)
        .await;
    let (router, id, _secret) = proxy_on(&format!("{}/a/master.m3u8", server.uri()));
    let read = |router: Router, uri: String| async move {
        let resp = router
            .oneshot(
                axum::http::Request::builder()
                    .uri(uri)
                    .body(axum::body::Body::empty())
                    .expect("request"),
            )
            .await
            .expect("router responds");
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .expect("body");
        String::from_utf8(bytes.to_vec()).expect("utf8")
    };
    let upstream_of = |line: &str| {
        let u = line
            .split("u=")
            .nth(1)
            .expect("proxied")
            .split('&')
            .next()
            .expect("u");
        String::from_utf8(
            base64::engine::general_purpose::URL_SAFE_NO_PAD
                .decode(u)
                .expect("base64"),
        )
        .expect("utf8")
    };
    let master = read(router.clone(), format!("/s/{}/master.m3u8", id.as_string())).await;
    let variant = master
        .lines()
        .find(|l| !l.starts_with('#') && !l.trim().is_empty())
        .expect("a variant");
    assert_eq!(upstream_of(variant), format!("{}/e/v.m3u8", server.uri()));
    let path = &variant[variant.find("/s/").expect("proxy path")..];
    let media = read(router, path.to_string()).await;
    assert!(!media.contains("{$"), "{media}");
    let segment = media
        .lines()
        .find(|l| !l.starts_with('#') && !l.trim().is_empty())
        .expect("a segment");
    assert_eq!(upstream_of(segment), format!("{}/e/s0.ts", server.uri()));
}
