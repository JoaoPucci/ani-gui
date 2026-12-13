//! The routes that serve media note the fetch on the session table,
//! so a download running beside a playing stream can yield to it.
//! Mounted by `#[path]` beside the other proxy tests.

use super::*;
use tower::ServiceExt as _;
use wiremock::matchers::{method, path as wm_path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const WINDOW: std::time::Duration = std::time::Duration::from_secs(30);

/// A proxy holding one HLS session on `master`, with the table the
/// caller can ask afterwards.
fn proxy_on(master: &str) -> (Router, SessionTable, SessionId, AppSecret) {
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
        sessions: sessions.clone(),
        secret: secret.clone(),
        client: reqwest::Client::new(),
        origin: ProxyOrigin::new("127.0.0.1", 1),
        host_budget: host_budget::HostBudget::fresh(),
    };
    (build_router(state), sessions, id, secret)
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
async fn a_segment_fetch_marks_playback_live() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/seg-001.ts"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"payload".to_vec()))
        .mount(&server)
        .await;
    let (router, sessions, id, secret) = proxy_on("https://cdn.example/master.m3u8");
    assert!(!sessions.playback_live(WINDOW), "nothing served yet");
    let seg = format!("{}/seg-001.ts", server.uri());
    let token = sign_segment(&secret, id, &seg);
    let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(seg.as_bytes());
    let status = get(
        router,
        &format!("/s/{}/seg?u={encoded}&t={token}", id.as_string()),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        sessions.playback_live(WINDOW),
        "the player is fetching media"
    );
}

#[tokio::test]
async fn a_master_fetch_marks_playback_live_before_the_upstream_answers() {
    // The master is the first thing a starting player asks for: the
    // download should yield from that moment, not after the first
    // segment has already competed with it — so the note lands when
    // the request is admitted, whatever the upstream then says.
    let (router, sessions, id, _) = proxy_on("http://127.0.0.1:9/master.m3u8");
    let _ = get(router, &format!("/s/{}/master.m3u8", id.as_string())).await;
    assert!(sessions.playback_live(WINDOW));
}

#[tokio::test]
async fn an_unknown_session_marks_nothing() {
    let (router, sessions, _, _) = proxy_on("https://cdn.example/master.m3u8");
    let stray = SessionId::new();
    let status = get(router, &format!("/s/{}/master.m3u8", stray.as_string())).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(!sessions.playback_live(WINDOW));
}

#[tokio::test]
async fn a_subtitle_listing_is_not_media() {
    // Subtitles are fetched once as the player mounts; they say
    // nothing about segments flowing.
    let (router, sessions, id, _) = proxy_on("https://cdn.example/master.m3u8");
    let _ = get(router, &format!("/s/{}/subtitles", id.as_string())).await;
    assert!(!sessions.playback_live(WINDOW));
}

/// A body that streams for longer than the window — one mp4 range
/// request can run for minutes — keeps playback live as its chunks
/// flow, not only at the moment the request was admitted; otherwise a
/// download beside it would be let back to full speed while the bytes
/// were still moving.
#[tokio::test]
async fn a_streaming_body_keeps_playback_live_chunk_by_chunk() {
    use futures_util::StreamExt as _;
    let sessions = SessionTable::new();
    let chunks: Vec<std::result::Result<bytes::Bytes, std::io::Error>> = vec![
        Ok(bytes::Bytes::from_static(b"one")),
        Err(std::io::Error::other("hiccup")),
        Ok(bytes::Bytes::from_static(b"two")),
    ];
    let mut body = Box::pin(noting_media(
        tokio_stream::iter(chunks),
        sessions.clone(),
        true,
    ));
    assert!(!sessions.playback_live(WINDOW), "nothing streamed yet");
    let first = body.next().await.expect("first chunk").expect("ok");
    assert_eq!(first, bytes::Bytes::from_static(b"one"));
    let after_first = std::time::Instant::now();
    assert!(sessions.playback_live_at(after_first, WINDOW));
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    assert!(body
        .next()
        .await
        .expect("the error passes through")
        .is_err());
    assert!(
        !sessions.playback_live_at(
            after_first + std::time::Duration::from_millis(20),
            std::time::Duration::from_millis(1)
        ),
        "an error item is not media served"
    );
    let second = body.next().await.expect("second chunk").expect("ok");
    assert_eq!(second, bytes::Bytes::from_static(b"two"));
    assert!(
        sessions.playback_live_at(
            after_first + std::time::Duration::from_millis(20),
            std::time::Duration::from_millis(1)
        ),
        "the second chunk refreshed the note past the first"
    );
    assert!(
        body.next().await.is_none(),
        "the stream ends as its source does"
    );
}

#[tokio::test]
async fn an_mp4_range_marks_playback_live_and_streams_the_body() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/file.mp4"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![7u8; 4096]))
        .mount(&server)
        .await;
    let secret = AppSecret::from_bytes([7u8; 32]);
    let sessions = SessionTable::new();
    let session = StreamSession::new_with_kind(
        url::Url::parse(&format!("{}/file.mp4", server.uri())).expect("mp4 url"),
        MediaKind::Mp4,
        "https://embed.example/".to_string(),
    );
    let id = session.id;
    sessions.insert(session);
    let router = build_router(ProxyState {
        sessions: sessions.clone(),
        secret,
        client: reqwest::Client::new(),
        origin: ProxyOrigin::new("127.0.0.1", 1),
        host_budget: host_budget::HostBudget::fresh(),
    });
    let resp = router
        .oneshot(
            axum::http::Request::builder()
                .uri(format!("/s/{}/file.mp4", id.as_string()))
                .body(axum::body::Body::empty())
                .expect("request"),
        )
        .await
        .expect("router responds");
    assert_eq!(resp.status(), StatusCode::OK);
    let body = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .expect("body");
    assert_eq!(body.len(), 4096, "the body streams through unchanged");
    assert!(sessions.playback_live(WINDOW));
}

#[tokio::test]
async fn an_hls_sessions_mp4_request_is_refused_without_marking_playback_live() {
    // The route refuses a session whose media is not an mp4 before it
    // fetches anything, and a refusal serves no media.
    let (router, sessions, id, _secret) = proxy_on("https://cdn.example/master.m3u8");
    let status = get(router, &format!("/s/{}/file.mp4", id.as_string())).await;
    assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
    assert!(
        !sessions.playback_live(WINDOW),
        "a refused request is not media served"
    );
}

#[tokio::test]
async fn a_subtitle_track_fetch_is_not_media() {
    // A playing player fetches its subtitle track from the proxy too;
    // a track is text beside the media, and serving one says nothing
    // about whether the media is moving.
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
        sessions: sessions.clone(),
        secret: AppSecret::from_bytes([7u8; 32]),
        client: reqwest::Client::new(),
        origin: ProxyOrigin::new("127.0.0.1", 1),
        host_budget: host_budget::HostBudget::fresh(),
    });
    let status = get(router, &format!("/s/{}/sub/0.vtt", id.as_string())).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        !sessions.playback_live(WINDOW),
        "a subtitle track is not media"
    );
}

#[tokio::test]
async fn an_mp4_sessions_master_request_is_refused_without_marking_playback_live() {
    // The master route refuses a session whose media is an mp4 before
    // it fetches anything; a refusal serves no media, on this route as
    // on the others.
    let secret = AppSecret::from_bytes([7u8; 32]);
    let sessions = SessionTable::new();
    let session = StreamSession::new_with_kind(
        url::Url::parse("https://cdn.example/video.mp4").expect("mp4 url"),
        MediaKind::Mp4,
        "https://embed.example/".to_string(),
    );
    let id = session.id;
    sessions.insert(session);
    let router = build_router(ProxyState {
        sessions: sessions.clone(),
        secret,
        client: reqwest::Client::new(),
        origin: ProxyOrigin::new("127.0.0.1", 1),
        host_budget: host_budget::HostBudget::fresh(),
    });
    let status = get(router, &format!("/s/{}/master.m3u8", id.as_string())).await;
    assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
    assert!(
        !sessions.playback_live(WINDOW),
        "a refused request is not media served"
    );
}

#[tokio::test]
async fn a_segment_request_with_a_bad_token_is_refused_without_marking_playback_live() {
    let (router, sessions, id, _secret) = proxy_on("https://cdn.example/master.m3u8");
    let seg = "https://cdn.example/seg-001.ts";
    let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(seg.as_bytes());
    let status = get(
        router,
        &format!("/s/{}/seg?u={encoded}&t=not-a-signature", id.as_string()),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(
        !sessions.playback_live(WINDOW),
        "a refused request is not media served"
    );
}

/// A route that serves media marks the session it served as one a
/// player started on (`SessionTable::media_served`), and no other: the
/// dub self-check of a play waits on its own session, not on the
/// episode before it still playing.
#[tokio::test]
async fn the_media_routes_mark_their_own_session_served() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/seg-001.ts"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"payload".to_vec()))
        .mount(&server)
        .await;
    let (router, sessions, id, secret) = proxy_on("http://127.0.0.1:9/master.m3u8");
    let other = sessions.insert(StreamSession::new_with_kind(
        url::Url::parse("https://cdn.example/other.m3u8").expect("url"),
        MediaKind::Hls,
        String::new(),
    ));
    assert!(!sessions.media_served(&id), "nothing served yet");
    let _ = get(
        router.clone(),
        &format!("/s/{}/master.m3u8", id.as_string()),
    )
    .await;
    assert!(sessions.media_served(&id), "its master");
    assert!(!sessions.media_served(&other), "not another session");
    let seg = format!("{}/seg-001.ts", server.uri());
    let token = sign_segment(&secret, other, &seg);
    let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(seg.as_bytes());
    let status = get(
        router,
        &format!("/s/{}/seg?u={encoded}&t={token}", other.as_string()),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(sessions.media_served(&other), "its segment");
}

#[tokio::test]
async fn an_mp4_range_marks_its_session_served_and_a_refusal_marks_nothing() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/file.mp4"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![7u8; 64]))
        .mount(&server)
        .await;
    let (router, sessions, hls, _) = proxy_on("https://cdn.example/master.m3u8");
    let mp4 = sessions.insert(StreamSession::new_with_kind(
        url::Url::parse(&format!("{}/file.mp4", server.uri())).expect("mp4 url"),
        MediaKind::Mp4,
        String::new(),
    ));
    let refused = get(router.clone(), &format!("/s/{}/file.mp4", hls.as_string())).await;
    assert_eq!(refused, StatusCode::UNSUPPORTED_MEDIA_TYPE);
    assert!(!sessions.media_served(&hls), "a refusal serves nothing");
    let _ = get(router, &format!("/s/{}/file.mp4", mp4.as_string())).await;
    assert!(sessions.media_served(&mp4));
}
