//! The cache-hit handoff projects a cached row onto launch
//! arguments the same way a fresh resolve does, and a cached row is
//! live only when its tracks read as tracks.

use super::{cached_launch_args, try_serve_cached};
use crate::commands::play::tests::{cached_walked, state_with_proxy_origin, track};
use crate::commands::play_resolution_cache::CachedResolution;
use crate::proxy::MediaKind;
use crate::scraper::provider::SubtitleTrack;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// A player that takes one subtitle file takes the first listed, so
/// the cached row's default track leads here as it does on a fresh
/// resolve.
#[test]
fn cached_launch_args_lead_with_the_providers_default_track() {
    let track = |lang: &str, default: bool| SubtitleTrack {
        lang: lang.into(),
        label: lang.into(),
        default,
        url: format!("https://cdn.example/x/subs/{lang}.vtt"),
    };
    let cached = CachedResolution {
        upstream_url: "https://cdn.example/x/master.m3u8".into(),
        referer: String::new(),
        media_kind: MediaKind::Hls,
        show_id: "show-1".into(),
        show_title: "Show".into(),
        resolved_slot: Some(1),
        subtitles: vec![track("ar", false), track("en", true), track("es", false)],
        kitsu_id: None,
        versions: Vec::new(),
        version: None,
        played: None,
        former_episode: None,
        episode_unverified: false,
        id_checked: false,
    };
    let args: crate::commands::play::PlayArgs = serde_json::from_value(
        serde_json::json!({ "title": "Show", "episode": "1", "mode": "sub" }),
    )
    .expect("args");
    let cfg = crate::config::Config::default();
    let launch = cached_launch_args(cached, &args, &cfg);
    assert_eq!(
        launch.subtitle_urls,
        vec![
            "https://cdn.example/x/subs/en.vtt".to_string(),
            "https://cdn.example/x/subs/ar.vtt".to_string(),
            "https://cdn.example/x/subs/es.vtt".to_string(),
        ]
    );
    assert_eq!(launch.stream_url, "https://cdn.example/x/master.m3u8");
    assert_eq!(launch.referer, None, "an empty cached referer is none");
}

// ── a cached track is read the way the relay reads it ──────────────

/// A stream that pings, a track that answers as the given GET does.
async fn row_with_track(server: &MockServer, track_response: ResponseTemplate) -> CachedResolution {
    Mock::given(method("HEAD"))
        .and(path("/video.mp4"))
        .respond_with(ResponseTemplate::new(200))
        .mount(server)
        .await;
    Mock::given(method("HEAD"))
        .and(path("/subs/en.vtt"))
        .respond_with(ResponseTemplate::new(200))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/subs/en.vtt"))
        .respond_with(track_response)
        .mount(server)
        .await;
    let mut cached = cached_walked(
        format!("{}/video.mp4", server.uri()),
        String::new(),
        MediaKind::Mp4,
    );
    cached.subtitles = vec![track("en", true, &format!("{}/subs/en.vtt", server.uri()))];
    cached
}

/// A CDN can answer a HEAD with 200 and a GET with a challenge page,
/// and the relay refuses the page as not a track — so a row proved
/// live by HEAD alone replayed without subtitles, on every replay,
/// for the rest of its life, since a track that fails to load never
/// reaches the player's recovery path. A track is live only when a
/// GET with the row's referer answers as a track.
#[tokio::test]
async fn a_cached_track_whose_get_is_not_a_track_is_a_dead_row() {
    let server = MockServer::start().await;
    let cached = row_with_track(
        &server,
        ResponseTemplate::new(200).set_body_string("<html><title>Just a moment</title></html>"),
    )
    .await;
    let state = state_with_proxy_origin();
    assert!(
        try_serve_cached(&state, &cached, Default::default())
            .await
            .is_none(),
        "a track that does not read as a track is a dead row"
    );
    let gets: Vec<String> = server
        .received_requests()
        .await
        .expect("recorded")
        .iter()
        .filter(|r| r.method == "GET")
        .map(|r| r.url.path().to_string())
        .collect();
    assert_eq!(gets, vec!["/subs/en.vtt".to_string()], "the track was read");
}

/// The control: a track that answers a GET as a track keeps the row
/// live, behind a byte-order mark as the relay allows.
#[tokio::test]
async fn a_cached_track_whose_get_is_a_track_keeps_the_row_live() {
    let server = MockServer::start().await;
    let cached = row_with_track(
        &server,
        ResponseTemplate::new(200)
            .set_body_bytes(b"\xEF\xBB\xBFWEBVTT\n\n00:00.000 --> 00:01.000\nhi\n".to_vec()),
    )
    .await;
    let state = state_with_proxy_origin();
    assert!(
        try_serve_cached(&state, &cached, Default::default())
            .await
            .is_some(),
        "a track that reads as a track is live"
    );
}

/// A cached row's liveness check pings the stream and reads each
/// track, and the host counts those requests: each takes a token from
/// its budget.
#[tokio::test]
async fn a_cached_rows_check_is_spent_from_the_hosts_budget() {
    let server = MockServer::start().await;
    let cached = row_with_track(
        &server,
        ResponseTemplate::new(200).set_body_bytes(b"WEBVTT\n\n".to_vec()),
    )
    .await;
    let mut state = state_with_proxy_origin();
    // The two tokens are taken a moment apart, and the app's refill
    // would top the second up by that moment: a budget that does not
    // refill counts the requests alone.
    state.host_budget = crate::proxy::host_budget::HostBudget::fresh_without_refill();
    assert!(try_serve_cached(&state, &cached, Default::default())
        .await
        .is_some());
    let host = crate::proxy::host_budget::host_key(&url::Url::parse(&server.uri()).expect("url"));
    let burst = f64::from(crate::proxy::host_budget::SEGMENT_BURST);
    let left = state.host_budget.on_hand(&host).expect("spent");
    assert!(
        (left - (burst - 2.0)).abs() < 1e-3,
        "the stream's ping and the track's read: {left}"
    );
}

/// The liveness check's requests take their tokens where they land: a ping
/// the stream's host redirects to an edge is a request to each, so
/// the edge — the host the player will fetch from — is charged too.
#[tokio::test]
async fn a_cached_rows_check_is_spent_at_every_host_a_redirect_reaches() {
    let origin = MockServer::start().await;
    let edge = MockServer::start().await;
    Mock::given(method("HEAD"))
        .and(path("/video.mp4"))
        .respond_with(
            ResponseTemplate::new(302)
                .insert_header("location", format!("{}/video.mp4", edge.uri()).as_str()),
        )
        .mount(&origin)
        .await;
    Mock::given(method("HEAD"))
        .and(path("/video.mp4"))
        .respond_with(ResponseTemplate::new(200))
        .mount(&edge)
        .await;
    let cached = cached_walked(
        format!("{}/video.mp4", origin.uri()),
        String::new(),
        MediaKind::Mp4,
    );
    let mut state = state_with_proxy_origin();
    // The app's own client for stream traffic, which follows no
    // redirect on its own.
    state.proxy_http = crate::proxy::upstream::build_client().expect("client");
    assert!(try_serve_cached(&state, &cached, Default::default())
        .await
        .is_some());
    let burst = f64::from(crate::proxy::host_budget::SEGMENT_BURST);
    for server in [&origin, &edge] {
        let host =
            crate::proxy::host_budget::host_key(&url::Url::parse(&server.uri()).expect("url"));
        let left = state.host_budget.on_hand(&host).unwrap_or(burst);
        assert!((left - (burst - 1.0)).abs() < 0.01, "{host}: {left}");
    }
}

/// The check follows a redirect itself, on the app's client for stream
/// traffic, carrying the row's referer to every hop — an edge that
/// wants it answers only with it — and gives up on a chain that never
/// lands, past the transport's hop cap, as a dead row.
#[tokio::test]
async fn a_cached_rows_check_carries_its_referer_to_every_hop_and_gives_up_on_a_loop() {
    let origin = MockServer::start().await;
    let edge = MockServer::start().await;
    Mock::given(method("HEAD"))
        .and(path("/video.mp4"))
        .respond_with(
            ResponseTemplate::new(302)
                .insert_header("location", format!("{}/video.mp4", edge.uri()).as_str()),
        )
        .mount(&origin)
        .await;
    Mock::given(method("HEAD"))
        .and(path("/video.mp4"))
        .and(wiremock::matchers::header(
            "referer",
            "https://site.example/",
        ))
        .respond_with(ResponseTemplate::new(200))
        .mount(&edge)
        .await;
    Mock::given(method("HEAD"))
        .and(path("/loop.mp4"))
        .respond_with(
            ResponseTemplate::new(302)
                .insert_header("location", format!("{}/loop.mp4", origin.uri()).as_str()),
        )
        .mount(&origin)
        .await;
    let mut state = state_with_proxy_origin();
    state.proxy_http = crate::proxy::upstream::build_client().expect("client");
    let landed = cached_walked(
        format!("{}/video.mp4", origin.uri()),
        "https://site.example/".into(),
        MediaKind::Mp4,
    );
    assert!(
        try_serve_cached(&state, &landed, Default::default())
            .await
            .is_some(),
        "the referer reached the edge"
    );
    let looping = cached_walked(
        format!("{}/loop.mp4", origin.uri()),
        String::new(),
        MediaKind::Mp4,
    );
    assert!(
        try_serve_cached(&state, &looping, Default::default())
            .await
            .is_none(),
        "a loop is a dead row"
    );
}

/// The liveness check is the player's startup, and the host counts its
/// requests like any other: each waits for its host's token, so with
/// the host's tokens spent the check sends nothing before its deadline
/// — the row reads as not live and a fresh resolve takes its place.
#[tokio::test]
async fn a_cached_rows_check_waits_for_its_hosts_tokens() {
    let server = MockServer::start().await;
    Mock::given(method("HEAD"))
        .and(path("/video.mp4"))
        .respond_with(ResponseTemplate::new(200))
        .expect(0)
        .mount(&server)
        .await;
    let cached = cached_walked(
        format!("{}/video.mp4", server.uri()),
        String::new(),
        MediaKind::Mp4,
    );
    let mut state = state_with_proxy_origin();
    // The app's refill would hand the check a token once the burst's
    // first take is a refill interval old, however long the scheduler
    // held the test before the deadline: a budget that does not refill
    // keeps the burst spent.
    state.host_budget = crate::proxy::host_budget::HostBudget::fresh_without_refill();
    let host = crate::proxy::host_budget::host_key(&url::Url::parse(&server.uri()).expect("url"));
    for _ in 0..crate::proxy::host_budget::SEGMENT_BURST {
        state.host_budget.admit(&host).await;
    }
    let live = super::cached_row_is_live_within(
        &state,
        &cached,
        std::time::Duration::from_millis(300),
        Default::default(),
    )
    .await;
    assert!(!live, "nothing reached the host before the deadline");
}

/// A row with a stream and `tracks` subtitle tracks, all on `server`
/// and all live.
async fn row_with_tracks(server: &MockServer, tracks: usize) -> CachedResolution {
    Mock::given(method("HEAD"))
        .and(path("/video.mp4"))
        .respond_with(ResponseTemplate::new(200))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(wiremock::matchers::path_regex(r"^/subs/\d+\.vtt$"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"WEBVTT\n\n".to_vec()))
        .mount(server)
        .await;
    let mut cached = cached_walked(
        format!("{}/video.mp4", server.uri()),
        String::new(),
        MediaKind::Mp4,
    );
    cached.subtitles = (0..tracks)
        .map(|i| {
            track(
                &format!("l{i}"),
                i == 0,
                &format!("{}/subs/{i}.vtt", server.uri()),
            )
        })
        .collect();
    cached
}

/// A row's check never queues ahead of an episode already playing from
/// the host: with the host's tokens spent and a whole row's probes
/// waiting, the playing player's next segment is served at the next
/// token, not after the row.
#[tokio::test]
async fn a_cached_rows_check_never_queues_ahead_of_a_playing_players_segment() {
    let server = MockServer::start().await;
    let cached = row_with_tracks(&server, 4).await;
    let state = std::sync::Arc::new(state_with_proxy_origin());
    let host = crate::proxy::host_budget::host_key(&url::Url::parse(&server.uri()).expect("url"));
    for _ in 0..crate::proxy::host_budget::SEGMENT_BURST {
        state.host_budget.admit(&host).await;
    }
    let checking = {
        let state = std::sync::Arc::clone(&state);
        tokio::spawn(async move {
            super::cached_row_is_live_within(
                &state,
                &cached,
                std::time::Duration::from_secs(10),
                Default::default(),
            )
            .await
        })
    };
    // A probe of the row's is waiting at the host before the player
    // asks. Until then a player's segment served at the next token
    // proves nothing about whether it would queue behind the row.
    crate::held::until("the row's probes waiting at the host", || {
        state.host_budget.probe_waiting(&host)
    })
    .await;
    let start = std::time::Instant::now();
    state.host_budget.admit(&host).await;
    let waited = start.elapsed();
    checking.abort();
    assert!(
        waited < crate::proxy::host_budget::SEGMENT_REFILL + std::time::Duration::from_millis(700),
        "the playing player's segment waited {waited:?} behind the check"
    );
}

/// A row's check is not starved by downloads: beside background traffic
/// asking without pause, its probes are served ahead of it, within the
/// check's deadline.
#[tokio::test]
async fn a_cached_rows_check_is_served_beside_background_downloads() {
    let server = MockServer::start().await;
    let cached = row_with_tracks(&server, 1).await;
    let state = state_with_proxy_origin();
    let host = crate::proxy::host_budget::host_key(&url::Url::parse(&server.uri()).expect("url"));
    for _ in 0..crate::proxy::host_budget::SEGMENT_BURST {
        state.host_budget.admit(&host).await;
    }
    let budget = std::sync::Arc::clone(&state.host_budget);
    let download_host = host.clone();
    let download = tokio::spawn(async move {
        loop {
            budget.admit_background(&download_host).await;
        }
    });
    // The downloads are waiting at the host before the check starts.
    // Until then a check served ahead of them proves nothing about
    // whether it would be.
    crate::held::until("the downloads waiting at the host", || {
        state.host_budget.background_waiting(&host)
    })
    .await;
    // Its two tokens come at a refill and two; room for a slow runner.
    let live = super::cached_row_is_live_within(
        &state,
        &cached,
        std::time::Duration::from_secs(8),
        Default::default(),
    )
    .await;
    download.abort();
    assert!(live, "served ahead of the downloads within the deadline");
}

mod webvtt_prefix_props {
    use crate::commands::play_cache_tracks::webvtt_prefix;
    use crate::proxy::is_webvtt;
    use proptest::prelude::*;

    /// Bodies whose first bytes are close to the signature — a
    /// byte-order mark or not, then a prefix of `WEBVTT` or something
    /// else — followed by anything.
    fn body() -> impl Strategy<Value = Vec<u8>> {
        (
            proptest::option::of(Just(b"\xEF\xBB\xBF".to_vec())),
            prop_oneof![
                (0..=6usize).prop_map(|n| b"WEBVTT"[..n].to_vec()),
                proptest::collection::vec(any::<u8>(), 0..8),
            ],
            proptest::collection::vec(any::<u8>(), 0..16),
        )
            .prop_map(|(bom, head, rest)| {
                let mut b = bom.unwrap_or_default();
                b.extend(head);
                b.extend(rest);
                b
            })
    }

    proptest! {
        /// Reading a body from its first byte, the prefix verdict
        /// never contradicts the whole body's, and once the whole
        /// body is in hand it is never undecided unless the body is
        /// itself too short to be anything.
        #[test]
        fn a_decided_prefix_agrees_with_the_whole_body(body in body()) {
            let whole = is_webvtt(&body);
            for n in 0..=body.len() {
                if let Some(verdict) = webvtt_prefix(&body[..n]) {
                    prop_assert_eq!(verdict, whole, "prefix of {} bytes of {:?}", n, body);
                }
            }
            if body.len() >= 9 {
                prop_assert_eq!(webvtt_prefix(&body), Some(whole));
            }
        }
    }
}

fn state_in(td: &tempfile::TempDir) -> crate::app::AppState {
    use crate::meta::kitsu::KitsuClient;
    use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
    crate::app::AppState {
        secret: AppSecret::random(),
        sessions: SessionTable::new(),
        proxy_http: reqwest::Client::new(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: reqwest::Client::new(),
        proxy_origin: ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: td.path().join("history"),
        providers: // The rows this file seeds are hianime's, and so is the walk;
        // a resolve that falls through finds it unreachable.
        crate::provider_set::ProviderSet::listing(vec![crate::scraper::provider::ProviderId::Hianime])
            .with_stub(std::sync::Arc::new(
                crate::scraper::table_provider::TableProvider::unreachable()
                    .answering_as(crate::scraper::provider::ProviderId::Hianime),
            )),
        image_cache_dir: td.path().join("images"),
        cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
        kitsu: KitsuClient::with_base(reqwest::Client::new(), "http://127.0.0.1:1"),
        config_path: td.path().join("config.toml"),
        state_dir: td.path().join("state"),
        internal_secret: crate::account::InternalSecret::random(),
        mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    }
}

/// A replay records the episode played — the app's own number — and
/// not the slot the cached row carries: a slot read back through the
/// numbering sidecar named another episode once a later resolve moved
/// its one stamp. A row from before the slot field records the same.
#[test]
fn a_cached_watch_records_the_episode_played() {
    let row = |slot: Option<u32>| CachedResolution {
        upstream_url: "https://cdn.example/x/master.m3u8".into(),
        referer: String::new(),
        media_kind: MediaKind::Hls,
        show_id: "show-1".into(),
        show_title: "Show".into(),
        resolved_slot: slot,
        subtitles: Vec::new(),
        kitsu_id: None,
        versions: Vec::new(),
        version: None,
        played: None,
        former_episode: None,
        episode_unverified: false,
        id_checked: false,
    };
    let stamped = super::cached_watch(&row(Some(5)), "4");
    assert_eq!(
        stamped.ep_no, "4",
        "the episode played, not the cached slot"
    );
    assert_eq!(stamped.show_id, "show-1");
    assert_eq!(stamped.title, "Show");
    let legacy = super::cached_watch(&row(None), "4");
    assert_eq!(legacy.ep_no, "4", "a row without a slot records it too");
}

/// A cached row records the episode its resolve matched, and a replay
/// records that: a request that found a stitched recap by a tag an
/// earlier version gave it ("24.5", the row "12.5" now) replays as
/// "12.5". A row from before the field records the request.
#[test]
fn a_cached_watch_records_the_episode_the_resolve_matched() {
    let row = |played: Option<&str>| CachedResolution {
        upstream_url: "https://cdn.example/x/master.m3u8".into(),
        referer: String::new(),
        media_kind: MediaKind::Hls,
        show_id: "show-1".into(),
        show_title: "Show".into(),
        resolved_slot: Some(13),
        subtitles: Vec::new(),
        kitsu_id: None,
        played: played.map(str::to_owned),
        former_episode: None,
        versions: Vec::new(),
        version: None,
        episode_unverified: false,
        id_checked: false,
    };
    assert_eq!(
        super::cached_watch(&row(Some("12.5")), "24.5").ep_no,
        "12.5"
    );
    assert_eq!(super::cached_watch(&row(None), "24.5").ep_no, "24.5");
}

/// The handoff's cache hit stands on the same row the embedded
/// player's does, and refreshes it the same way: the provider the
/// cached show key names is remembered again after the launch.
#[tokio::test]
async fn a_cached_handoff_refreshes_the_providers_positive_row() {
    let mock = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::method("HEAD"))
        .respond_with(wiremock::ResponseTemplate::new(200))
        .mount(&mock)
        .await;
    let td = tempfile::tempdir().expect("td");
    let state = state_in(&td);
    let args: crate::commands::play::PlayArgs = serde_json::from_value(
        serde_json::json!({ "title": "Show", "episode": "1", "mode": "sub", "kitsu_id": "12" }),
    )
    .expect("args");
    let key = crate::commands::play_resolution_cache::cache_key(
        &args.title,
        &args.mode,
        &args.episode,
        args.year,
        args.episode_count,
        args.subtype.as_deref(),
    );
    crate::commands::play_resolution_cache::put(
        &state.cache_pool,
        &key,
        &CachedResolution {
            upstream_url: format!("{}/cached/master.m3u8", mock.uri()),
            referer: String::new(),
            media_kind: MediaKind::Hls,
            show_id: "hianime:show-1".into(),
            show_title: "Show".into(),
            resolved_slot: Some(1),
            subtitles: Vec::new(),
            kitsu_id: None,
            versions: Vec::new(),
            version: None,
            played: None,
            former_episode: None,
            episode_unverified: false,
            id_checked: false,
        },
    );
    let cfg = crate::config::Config {
        cache_resolutions: true,
        ..Default::default()
    };
    let launched = super::try_launch_args_from_cache(&state, &args, &cfg).await;
    assert!(launched.is_some(), "the row is live and is served");
    assert_eq!(
        crate::commands::availability::cached_provider(&state, "12", "sub"),
        Some(crate::scraper::provider::ProviderId::Hianime)
    );
}

// ── the replay's stamp is ordered against a concurrent refresh ─────

/// A cache-bypassing availability refresh that lands while the
/// replay's liveness check is in flight: on the stream's HEAD it
/// bumps the row's refresh generation and writes its exact verdict,
/// the way a refresh does, then answers 200 so the check passes.
struct RefreshDuringCheck {
    state: crate::app::AppState,
}

impl wiremock::Respond for RefreshDuringCheck {
    fn respond(&self, _req: &wiremock::Request) -> wiremock::ResponseTemplate {
        let key = crate::commands::availability::cache_key("12", "sub");
        self.state.availability_refreshes.bump(&key);
        crate::commands::availability::write_cache_full(
            &self.state,
            "12",
            "sub",
            None,
            &refresh_verdict(),
        );
        wiremock::ResponseTemplate::new(200)
    }
}

/// The refresh's verdict: the primary carries the show, with an
/// exact count the probe paid for.
fn refresh_verdict() -> crate::commands::availability::AvailabilityResponse {
    crate::commands::availability::AvailabilityResponse {
        available: true,
        episode_count: Some(24),
        extra_episodes: Vec::new(),
        episode_count_approximate: false,
        gate_refused: false,
        unsettled: None,
        provider: Some(crate::scraper::provider::ProviderId::Hianime),
        versions: Vec::new(),
        id_checked: false,
    }
}

/// A live cached row for `12` whose stream is served by `mock`.
fn seed_cached_row(
    state: &crate::app::AppState,
    args: &crate::commands::play::PlayArgs,
    mock: &wiremock::MockServer,
) {
    let key = crate::commands::play_resolution_cache::cache_key(
        &args.title,
        &args.mode,
        &args.episode,
        args.year,
        args.episode_count,
        args.subtype.as_deref(),
    );
    crate::commands::play_resolution_cache::put(
        &state.cache_pool,
        &key,
        &CachedResolution {
            upstream_url: format!("{}/cached/master.m3u8", mock.uri()),
            referer: String::new(),
            media_kind: MediaKind::Hls,
            show_id: "hianime:show-1".into(),
            show_title: "Show".into(),
            resolved_slot: Some(1),
            subtitles: Vec::new(),
            kitsu_id: None,
            versions: Vec::new(),
            version: None,
            played: None,
            former_episode: None,
            episode_unverified: false,
            id_checked: false,
        },
    );
}

fn refresh_verdict_stands(state: &crate::app::AppState, what: &str) {
    assert_eq!(
        crate::commands::availability::cached_provider(state, "12", "sub"),
        Some(crate::scraper::provider::ProviderId::Hianime),
        "{what}: the refresh's provider stands"
    );
    let cached = crate::commands::availability::batch_cached(
        state,
        &crate::commands::availability::AvailabilityBatchArgs {
            kitsu_ids: vec!["12".into()],
            mode: "sub".into(),
        },
    );
    assert_eq!(
        cached.playable_episode_counts.get("12"),
        Some(&24),
        "{what}: the refresh's exact count stands"
    );
}

/// The replay's stamp holds an answer from before its liveness check
/// went out, like a fresh resolve's: a refresh that lands while the
/// check is in flight owns the row, and the replay's count-less
/// positive does not overwrite the exact verdict it just wrote.
#[tokio::test]
async fn a_handoff_replay_does_not_overwrite_a_refresh_that_landed_during_its_check() {
    let mock = wiremock::MockServer::start().await;
    let td = tempfile::tempdir().expect("td");
    let state = state_in(&td);
    wiremock::Mock::given(wiremock::matchers::method("HEAD"))
        .respond_with(RefreshDuringCheck {
            state: state.clone(),
        })
        .mount(&mock)
        .await;
    let args: crate::commands::play::PlayArgs = serde_json::from_value(
        serde_json::json!({ "title": "Show", "episode": "1", "mode": "sub", "kitsu_id": "12" }),
    )
    .expect("args");
    seed_cached_row(&state, &args, &mock);
    let cfg = crate::config::Config {
        cache_resolutions: true,
        ..Default::default()
    };
    let launched = super::try_launch_args_from_cache(&state, &args, &cfg).await;
    assert!(launched.is_some(), "the row is live and is served");
    refresh_verdict_stands(&state, "handoff replay");
}

/// The embedded player's replay is ordered the same way.
#[tokio::test]
async fn an_embedded_replay_does_not_overwrite_a_refresh_that_landed_during_its_check() {
    let mock = wiremock::MockServer::start().await;
    let td = tempfile::tempdir().expect("td");
    let mut state = state_in(&td);
    let cfg = td.path().join("config.toml");
    std::fs::write(&cfg, "cache_resolutions = true\n").expect("config write");
    state.config_path = cfg;
    wiremock::Mock::given(wiremock::matchers::method("HEAD"))
        .respond_with(RefreshDuringCheck {
            state: state.clone(),
        })
        .mount(&mock)
        .await;
    let args: crate::commands::play::PlayArgs = serde_json::from_value(
        serde_json::json!({ "title": "Show", "episode": "1", "mode": "sub", "kitsu_id": "12" }),
    )
    .expect("args");
    seed_cached_row(&state, &args, &mock);
    let resp = crate::commands::play::play_with_progress(&state, &args, |_| {})
        .await
        .expect("served from the cache");
    assert!(resp.cache_hit, "the row is live and is served");
    refresh_verdict_stands(&state, "embedded replay");
}

/// Without a refresh in flight the replay refreshes the row it stands
/// on as before: nothing else wrote it, so the replay's answer is
/// current.
#[tokio::test]
async fn a_replay_with_no_refresh_in_flight_still_refreshes_the_row() {
    let mock = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::method("HEAD"))
        .respond_with(wiremock::ResponseTemplate::new(200))
        .mount(&mock)
        .await;
    let td = tempfile::tempdir().expect("td");
    let state = state_in(&td);
    let args: crate::commands::play::PlayArgs = serde_json::from_value(
        serde_json::json!({ "title": "Show", "episode": "1", "mode": "sub", "kitsu_id": "12" }),
    )
    .expect("args");
    seed_cached_row(&state, &args, &mock);
    let cfg = crate::config::Config {
        cache_resolutions: true,
        ..Default::default()
    };
    assert!(super::try_launch_args_from_cache(&state, &args, &cfg)
        .await
        .is_some());
    assert_eq!(
        crate::commands::availability::cached_provider(&state, "12", "sub"),
        Some(crate::scraper::provider::ProviderId::Hianime),
        "the replay remembers the provider the cached show key names"
    );
}

mod row_provider_props {
    use super::super::cached_row_provider;
    use crate::commands::play_resolution_cache::CachedResolution;
    use crate::proxy::MediaKind;
    use crate::scraper::provider::{ProviderId, ShowKey};
    use proptest::prelude::*;

    fn row(show_id: &str) -> CachedResolution {
        CachedResolution {
            upstream_url: "https://cdn.example/x/master.m3u8".into(),
            referer: String::new(),
            media_kind: MediaKind::Hls,
            show_id: show_id.into(),
            show_title: "Show".into(),
            resolved_slot: None,
            subtitles: Vec::new(),
            kitsu_id: None,
            versions: Vec::new(),
            version: None,
            played: None,
            former_episode: None,
            episode_unverified: false,
            id_checked: false,
        }
    }

    proptest! {
        /// A row's provider is the one its show key names — the
        /// qualified prefix — and a bare key, anidb.app's or a row's
        /// from before the field, names none.
        #[test]
        fn the_rows_provider_is_the_one_its_show_key_names(
            prefix in proptest::option::of(Just("hianime:")),
            slug in "[a-z0-9-]{1,20}",
        ) {
            let id = format!("{}{slug}", prefix.unwrap_or(""));
            prop_assert_eq!(cached_row_provider(&row(&id)), ShowKey::parse(&id).provider);
            prop_assert_eq!(
                cached_row_provider(&row(&id)),
                prefix.map(|_| ProviderId::Hianime)
            );
            prop_assert_eq!(cached_row_provider(&row("")), None);
        }
    }
}

// ── a row only a walked provider's resolve may replay ──────────────

/// A row the resolution cache holds from `show_id`'s provider, its
/// stream on a CDN that redirects every URL to another site, which
/// answers — as anidb.app now sends everything it served to an
/// unrelated site. The liveness check follows the redirect and reads
/// the other site's answer as the stream's.
async fn row_redirecting_elsewhere(
    state: &crate::app::AppState,
    args: &crate::commands::play::PlayArgs,
    show_id: &str,
) -> (wiremock::MockServer, wiremock::MockServer) {
    let elsewhere = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("HEAD"))
        .respond_with(ResponseTemplate::new(200))
        .mount(&elsewhere)
        .await;
    let mock = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("HEAD"))
        .respond_with(
            ResponseTemplate::new(302).insert_header("Location", format!("{}/", elsewhere.uri())),
        )
        .mount(&mock)
        .await;
    let key = crate::commands::play_resolution_cache::cache_key(
        &args.title,
        &args.mode,
        &args.episode,
        args.year,
        args.episode_count,
        args.subtype.as_deref(),
    );
    crate::commands::play_resolution_cache::put(
        &state.cache_pool,
        &key,
        &CachedResolution {
            upstream_url: format!("{}/cached/master.m3u8", mock.uri()),
            referer: String::new(),
            media_kind: MediaKind::Hls,
            show_id: show_id.into(),
            show_title: "Show".into(),
            resolved_slot: Some(1),
            subtitles: Vec::new(),
            kitsu_id: None,
            versions: Vec::new(),
            version: None,
            played: None,
            former_episode: None,
            episode_unverified: false,
            id_checked: false,
        },
    );
    (mock, elsewhere)
}

fn cached_args() -> crate::commands::play::PlayArgs {
    serde_json::from_value(serde_json::json!({ "title": "Show", "episode": "1", "mode": "sub" }))
        .expect("args")
}

fn row_of(
    state: &crate::app::AppState,
    args: &crate::commands::play::PlayArgs,
) -> Option<CachedResolution> {
    let key = crate::commands::play_resolution_cache::cache_key(
        &args.title,
        &args.mode,
        &args.episode,
        args.year,
        args.episode_count,
        args.subtype.as_deref(),
    );
    crate::commands::play_resolution_cache::get(&state.cache_pool, &key).expect("cache read")
}

/// anidb.app's rows keep the bare slug every row from its days holds;
/// a row from before the field holds no key at all. Neither names the
/// provider the state walks, and neither is replayed — though each
/// row's CDN answers, with a redirect the liveness check reads as
/// alive. The handoff path evicts the row, as for any row it cannot
/// serve.
#[tokio::test]
async fn a_cached_row_no_walked_provider_resolved_is_not_replayed() {
    for show_id in ["the-show-77", ""] {
        let td = tempfile::tempdir().expect("td");
        let state = state_in(&td);
        let args = cached_args();
        let _cdn = row_redirecting_elsewhere(&state, &args, show_id).await;
        let cached = row_of(&state, &args).expect("seeded");
        assert!(
            try_serve_cached(&state, &cached, Default::default())
                .await
                .is_none(),
            "{show_id:?}: the embedded player is not handed the row"
        );
        let cfg = crate::config::Config {
            cache_resolutions: true,
            ..Default::default()
        };
        assert!(
            super::try_launch_args_from_cache(&state, &args, &cfg)
                .await
                .is_none(),
            "{show_id:?}: no handoff launches from it"
        );
        assert!(
            row_of(&state, &args).is_none(),
            "{show_id:?}: and the row is evicted for the fresh resolve to replace"
        );
    }
}

/// The same row from the walked provider is served: what the rule
/// turns on is whose row it is, not the redirect.
#[tokio::test]
async fn the_walked_providers_row_still_replays() {
    let td = tempfile::tempdir().expect("td");
    let state = state_in(&td);
    let args = cached_args();
    let _cdn = row_redirecting_elsewhere(&state, &args, "hianime:the-show-77").await;
    let cached = row_of(&state, &args).expect("seeded");
    assert!(try_serve_cached(&state, &cached, Default::default())
        .await
        .is_some());
}

// ── the replay's stamp names the version that served ───────────────

fn two_versions() -> Vec<crate::commands::play_native_versions::VersionInfo> {
    use crate::commands::play_native_versions::{VersionInfo, VersionKind};
    vec![
        VersionInfo {
            kind: VersionKind::Standard,
            show_key: "hianime:show-1".into(),
            has_mode: None,
        },
        VersionInfo {
            kind: VersionKind::Uncensored,
            show_key: "hianime:show-2".into(),
            has_mode: None,
        },
    ]
}

/// A live cached dub row served by the uncensored version of two.
fn seed_versioned_row(
    state: &crate::app::AppState,
    args: &crate::commands::play::PlayArgs,
    mock: &wiremock::MockServer,
) {
    let key = args.resolution_key();
    crate::commands::play_resolution_cache::put(
        &state.cache_pool,
        &key,
        &CachedResolution {
            upstream_url: format!("{}/cached/master.m3u8", mock.uri()),
            referer: String::new(),
            media_kind: MediaKind::Hls,
            show_id: "hianime:show-2".into(),
            show_title: "Show (Uncensored)".into(),
            resolved_slot: Some(1),
            subtitles: Vec::new(),
            kitsu_id: None,
            versions: two_versions(),
            version: Some(crate::commands::play_native_versions::VersionKind::Uncensored),
            played: None,
            former_episode: None,
            episode_unverified: false,
            id_checked: false,
        },
    );
}

fn dub_args() -> crate::commands::play::PlayArgs {
    serde_json::from_value(
        serde_json::json!({ "title": "Show", "episode": "1", "mode": "dub", "kitsu_id": "12" }),
    )
    .expect("args")
}

/// What the replay's stamp says of each version's dub.
fn dub_modes(
    state: &crate::app::AppState,
) -> Vec<(
    crate::commands::play_native_versions::VersionKind,
    Option<bool>,
)> {
    let body = crate::cache::meta_cache_get(
        &state.cache_pool,
        &crate::commands::availability::cache_key("12", "dub"),
    )
    .expect("read")
    .expect("the replay stamps a row");
    let row: crate::commands::availability::AvailabilityResponse =
        serde_json::from_str(&body).expect("row");
    row.versions.iter().map(|v| (v.kind, v.has_mode)).collect()
}

fn served_carries_the_mode(state: &crate::app::AppState, what: &str) {
    use crate::commands::play_native_versions::VersionKind;
    assert_eq!(
        dub_modes(state),
        vec![
            (VersionKind::Standard, None),
            (VersionKind::Uncensored, Some(true)),
        ],
        "{what}: the version the replay served carries the mode it served"
    );
}

/// A handoff replay stamping a row that has expired names the version
/// its cached resolution served as carrying the mode, as a fresh
/// play's stamp does.
#[tokio::test]
async fn a_handoff_replays_stamp_marks_the_version_it_served() {
    let mock = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::method("HEAD"))
        .respond_with(wiremock::ResponseTemplate::new(200))
        .mount(&mock)
        .await;
    let td = tempfile::tempdir().expect("td");
    let state = state_in(&td);
    let args = dub_args();
    seed_versioned_row(&state, &args, &mock);
    let cfg = crate::config::Config {
        cache_resolutions: true,
        ..Default::default()
    };
    assert!(super::try_launch_args_from_cache(&state, &args, &cfg)
        .await
        .is_some());
    served_carries_the_mode(&state, "handoff replay");
}

/// The embedded player's replay stamps the same way.
#[tokio::test]
async fn an_embedded_replays_stamp_marks_the_version_it_served() {
    let mock = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::method("HEAD"))
        .respond_with(wiremock::ResponseTemplate::new(200))
        .mount(&mock)
        .await;
    let td = tempfile::tempdir().expect("td");
    let mut state = state_in(&td);
    let cfg = td.path().join("config.toml");
    std::fs::write(&cfg, "cache_resolutions = true\n").expect("config write");
    state.config_path = cfg;
    let args = dub_args();
    seed_versioned_row(&state, &args, &mock);
    let resp = crate::commands::play::play_with_progress(&state, &args, |_| {})
        .await
        .expect("served from the cache");
    assert!(resp.cache_hit);
    served_carries_the_mode(&state, "embedded replay");
}

// ── a replay over a standing row merges the served version's mode ──

/// A standing positive dub row for `12`: an exact count, the hianime
/// provider, the plain copy known not to carry dub and the uncensored
/// copy's dub unknown.
fn seed_standing_row(state: &crate::app::AppState) -> crate::cache::db::MetaCacheRow {
    use crate::commands::play_native_versions::VersionKind;
    let mut versions = two_versions();
    versions[0].has_mode = Some(false);
    assert_eq!(versions[1].kind, VersionKind::Uncensored);
    crate::commands::availability::write_cache_full(
        state,
        "12",
        "dub",
        None,
        &crate::commands::availability::AvailabilityResponse {
            versions,
            ..refresh_verdict()
        },
    );
    crate::cache::meta_cache_row(
        &state.cache_pool,
        &crate::commands::availability::cache_key("12", "dub"),
    )
    .expect("read")
    .expect("the row stands")
}

fn standing_row_gained_the_served_mode(
    state: &crate::app::AppState,
    before: &crate::cache::db::MetaCacheRow,
    what: &str,
) {
    use crate::commands::play_native_versions::VersionKind;
    let after = crate::cache::meta_cache_row(
        &state.cache_pool,
        &crate::commands::availability::cache_key("12", "dub"),
    )
    .expect("read")
    .expect("the row stands");
    assert_eq!(
        (after.fetched_at, after.ttl_seconds),
        (before.fetched_at, before.ttl_seconds),
        "{what}: the row keeps its window"
    );
    let was: crate::commands::availability::AvailabilityResponse =
        serde_json::from_str(&before.body).expect("row");
    let now: crate::commands::availability::AvailabilityResponse =
        serde_json::from_str(&after.body).expect("row");
    assert_eq!(
        dub_modes(state),
        vec![
            (VersionKind::Standard, Some(false)),
            (VersionKind::Uncensored, Some(true)),
        ],
        "{what}: the served version gains its mode; the other keeps its own"
    );
    let strip = |r: crate::commands::availability::AvailabilityResponse| {
        crate::commands::availability::AvailabilityResponse {
            versions: Vec::new(),
            ..r
        }
    };
    assert_eq!(
        serde_json::to_value(strip(now)).expect("json"),
        serde_json::to_value(strip(was)).expect("json"),
        "{what}: every other field stands"
    );
}

#[tokio::test]
async fn a_handoff_replay_over_a_standing_row_merges_the_served_versions_mode() {
    let mock = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::method("HEAD"))
        .respond_with(wiremock::ResponseTemplate::new(200))
        .mount(&mock)
        .await;
    let td = tempfile::tempdir().expect("td");
    let state = state_in(&td);
    let args = dub_args();
    seed_versioned_row(&state, &args, &mock);
    let before = seed_standing_row(&state);
    let cfg = crate::config::Config {
        cache_resolutions: true,
        ..Default::default()
    };
    assert!(super::try_launch_args_from_cache(&state, &args, &cfg)
        .await
        .is_some());
    standing_row_gained_the_served_mode(&state, &before, "handoff replay");
}

#[tokio::test]
async fn an_embedded_replay_over_a_standing_row_merges_the_served_versions_mode() {
    let mock = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::method("HEAD"))
        .respond_with(wiremock::ResponseTemplate::new(200))
        .mount(&mock)
        .await;
    let td = tempfile::tempdir().expect("td");
    let mut state = state_in(&td);
    let cfg = td.path().join("config.toml");
    std::fs::write(&cfg, "cache_resolutions = true\n").expect("config write");
    state.config_path = cfg;
    let args = dub_args();
    seed_versioned_row(&state, &args, &mock);
    let before = seed_standing_row(&state);
    let resp = crate::commands::play::play_with_progress(&state, &args, |_| {})
        .await
        .expect("served from the cache");
    assert!(resp.cache_hit);
    standing_row_gained_the_served_mode(&state, &before, "embedded replay");
}

#[tokio::test]
async fn a_replay_never_takes_back_a_mode_the_standing_row_knows() {
    // The served version already known to carry the mode: the replay
    // leaves the row byte for byte.
    let mock = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::method("HEAD"))
        .respond_with(wiremock::ResponseTemplate::new(200))
        .mount(&mock)
        .await;
    let td = tempfile::tempdir().expect("td");
    let state = state_in(&td);
    let args = dub_args();
    seed_versioned_row(&state, &args, &mock);
    let mut versions = two_versions();
    versions[0].has_mode = Some(true);
    versions[1].has_mode = Some(true);
    crate::commands::availability::write_cache_full(
        &state,
        "12",
        "dub",
        None,
        &crate::commands::availability::AvailabilityResponse {
            versions,
            ..refresh_verdict()
        },
    );
    let key = crate::commands::availability::cache_key("12", "dub");
    let before = crate::cache::meta_cache_row(&state.cache_pool, &key)
        .expect("read")
        .expect("row");
    let cfg = crate::config::Config {
        cache_resolutions: true,
        ..Default::default()
    };
    assert!(super::try_launch_args_from_cache(&state, &args, &cfg)
        .await
        .is_some());
    let after = crate::cache::meta_cache_row(&state.cache_pool, &key)
        .expect("read")
        .expect("row");
    assert_eq!(after, before);
}

/// A replay's check reads the stream and the few tracks the user most
/// likely wants, not every track the row lists: a listing carries up to
/// the cap, every read waits for a token at the host, and one track of
/// dozens failing would evict a row whose stream and wanted tracks are
/// fine. The tracks of one listing sit on one host, signed or not
/// together, so the ones read stand for the rest.
#[tokio::test]
async fn a_cached_rows_check_reads_only_the_most_wanted_tracks() {
    let server = MockServer::start().await;
    Mock::given(method("HEAD"))
        .and(path("/video.mp4"))
        .respond_with(ResponseTemplate::new(200))
        .mount(&server)
        .await;
    // The default and the next three answer; the rest are gone.
    Mock::given(method("GET"))
        .and(wiremock::matchers::path_regex(r"^/subs/[0-3]\.vtt$"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"WEBVTT\n\n".to_vec()))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(wiremock::matchers::path_regex(r"^/subs/\d+\.vtt$"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;
    let mut cached = cached_walked(
        format!("{}/video.mp4", server.uri()),
        String::new(),
        MediaKind::Mp4,
    );
    cached.subtitles = (0..12)
        .map(|i| {
            track(
                &format!("l{i}"),
                i == 0,
                &format!("{}/subs/{i}.vtt", server.uri()),
            )
        })
        .collect();
    let state = state_with_proxy_origin();
    let live = super::cached_row_is_live_within(
        &state,
        &cached,
        std::time::Duration::from_secs(8),
        Default::default(),
    )
    .await;
    let reads = server
        .received_requests()
        .await
        .unwrap_or_default()
        .into_iter()
        .filter(|r| r.method.as_str() == "GET")
        .count();
    assert!(live, "the stream and the wanted tracks answer");
    assert!(
        reads <= 4,
        "{reads} track reads; the default and the three next most wanted"
    );
}

/// The tracks read are the user's: a dead track in the user's
/// language, however late the listing puts it, makes the row not live.
#[tokio::test]
async fn a_cached_rows_check_reads_the_users_language() {
    let server = MockServer::start().await;
    Mock::given(method("HEAD"))
        .and(path("/video.mp4"))
        .respond_with(ResponseTemplate::new(200))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/subs/11.vtt"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(wiremock::matchers::path_regex(r"^/subs/\d+\.vtt$"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"WEBVTT\n\n".to_vec()))
        .mount(&server)
        .await;
    let mut cached = cached_walked(
        format!("{}/video.mp4", server.uri()),
        String::new(),
        MediaKind::Mp4,
    );
    cached.subtitles = (0..12)
        .map(|i| {
            let lang = if i == 11 {
                "pt-BR".to_string()
            } else {
                format!("l{i}")
            };
            track(&lang, i == 0, &format!("{}/subs/{i}.vtt", server.uri()))
        })
        .collect();
    let td = tempfile::tempdir().expect("td");
    let mut state = state_with_proxy_origin();
    state.config_path = td.path().join("config.toml");
    std::fs::write(&state.config_path, "locale = \"pt-BR\"\n").expect("config");
    let live = super::cached_row_is_live_within(
        &state,
        &cached,
        std::time::Duration::from_secs(8),
        Default::default(),
    )
    .await;
    assert!(!live, "the user's track is gone, so the row is not served");
}

/// The tracks a replay's check reads follow the same order as the
/// start: the show's remembered language first, however late the
/// listing puts it, so a dead track in it makes the row not live.
#[tokio::test]
async fn a_cached_rows_check_reads_the_shows_remembered_language() {
    let server = MockServer::start().await;
    Mock::given(method("HEAD"))
        .and(path("/video.mp4"))
        .respond_with(ResponseTemplate::new(200))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/subs/11.vtt"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(wiremock::matchers::path_regex(r"^/subs/\d+\.vtt$"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"WEBVTT\n\n".to_vec()))
        .mount(&server)
        .await;
    let mut cached = cached_walked(
        format!("{}/video.mp4", server.uri()),
        String::new(),
        MediaKind::Mp4,
    );
    cached.subtitles = (0..12)
        .map(|i| {
            // Every other track is in a known language too, so only the
            // remembered one can lift the last track into the check.
            const OTHERS: [&str; 11] = [
                "ar", "de", "fr", "it", "ja", "ko", "nl", "pl", "ru", "sv", "tr",
            ];
            let lang = if i == 11 { "es-419" } else { OTHERS[i] };
            track(lang, i == 0, &format!("{}/subs/{i}.vtt", server.uri()))
        })
        .collect();
    let state = state_with_proxy_origin();
    let live = super::cached_row_is_live_within(
        &state,
        &cached,
        std::time::Duration::from_secs(8),
        super::Viewer {
            remembered: Some("es-419"),
            ..Default::default()
        },
    )
    .await;
    assert!(!live, "the show's track is gone, so the row is not served");
}

/// A row as long as the track cap may hold a cut listing, and the row
/// does not say what the cut kept the tracks for: the show's
/// remembered language, or the locale, of the play that wrote it. A
/// later play remembering another language could be handed a listing
/// that dropped it, so such a row is not replayed — the play resolves
/// afresh and its own cut keeps its own choice. A row under the cap
/// holds the whole listing, and is.
#[tokio::test]
async fn a_row_as_long_as_the_track_cap_is_not_replayed() {
    use crate::proxy::upstream::SUBTITLE_TRACK_CAP;
    let server = MockServer::start().await;
    let state = state_with_proxy_origin();
    let whole = row_with_tracks(&server, SUBTITLE_TRACK_CAP - 1).await;
    assert!(
        try_serve_cached(
            &state,
            &whole,
            super::Viewer {
                remembered: Some("vi"),
                locale: Some("en")
            }
        )
        .await
        .is_some(),
        "a row under the cap holds the whole listing and is replayed"
    );
    let at_cap = row_with_tracks(&server, SUBTITLE_TRACK_CAP).await;
    assert!(
        try_serve_cached(
            &state,
            &at_cap,
            super::Viewer {
                remembered: Some("vi"),
                locale: Some("en")
            }
        )
        .await
        .is_none(),
        "a row at the cap may have been cut for another choice"
    );
}

// ── a row from before the id check is not replayed once it applies ──

/// [`state_in`] walking the direct route ahead of hianime, its flag on.
fn routed_state_in(td: &tempfile::TempDir) -> crate::app::AppState {
    use crate::scraper::provider::ProviderId;
    let store = crate::flags::FlagStore::pending(crate::flags::DECLARED);
    let doc = crate::flags::resolve::parse_document(br#"{"flags":{"direct_route_first":true}}"#);
    store.settle(doc.as_ref(), crate::flags::store::Origin::File);
    crate::app::AppState {
        providers: crate::provider_set::ProviderSet::listing(vec![
            ProviderId::Megaplay,
            ProviderId::Hianime,
        ]),
        flags: store,
        ..state_in(td)
    }
}

/// hianime's live row for `args`, written by a walk that checked its
/// pick by the show's MyAnimeList id (`id_checked`) or did not.
fn seed_hianime_row(
    state: &crate::app::AppState,
    args: &crate::commands::play::PlayArgs,
    mock: &wiremock::MockServer,
    id_checked: bool,
) -> CachedResolution {
    seed_cached_row(state, args, mock);
    let key = args.resolution_key();
    let mut row = crate::commands::play_resolution_cache::get(&state.cache_pool, &key)
        .expect("read")
        .expect("seeded");
    row.id_checked = id_checked;
    crate::commands::play_resolution_cache::put(&state.cache_pool, &key, &row);
    row
}

#[tokio::test]
async fn a_row_resolved_with_the_flag_off_is_not_replayed_once_it_is_on() {
    // hianime's pick was not checked by the show's MyAnimeList id when
    // the row was written; a fresh pick now would be. Neither replay
    // serves it.
    let mock = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::method("HEAD"))
        .respond_with(ResponseTemplate::new(200))
        .mount(&mock)
        .await;
    let td = tempfile::tempdir().expect("td");
    let state = routed_state_in(&td);
    let args: crate::commands::play::PlayArgs = serde_json::from_value(
        serde_json::json!({ "title": "Show", "episode": "1", "mode": "sub", "kitsu_id": "12" }),
    )
    .expect("args");
    let cfg = crate::config::Config {
        cache_resolutions: true,
        ..Default::default()
    };
    let unchecked = seed_hianime_row(&state, &args, &mock, false);
    assert!(try_serve_cached(&state, &unchecked, Default::default())
        .await
        .is_none());
    assert!(super::try_launch_args_from_cache(&state, &args, &cfg)
        .await
        .is_none());
    // A row whose walk checked the pick is replayed.
    let checked = seed_hianime_row(&state, &args, &mock, true);
    assert!(try_serve_cached(&state, &checked, Default::default())
        .await
        .is_some());
    assert!(super::try_launch_args_from_cache(&state, &args, &cfg)
        .await
        .is_some());
}

#[test]
fn a_row_is_id_checked_exactly_when_its_walk_knew_the_shows_id() {
    use crate::direct_route::Route;
    // The flag on and the id known: hianime's client checked its pick.
    let checked = Route {
        on: true,
        mal: Some(1),
        ..Route::default()
    };
    assert!(super::id_checked(&checked));
    // The flag on but no id read — none known, a read that failed, a
    // placement cut short, no Kitsu entry: the pick was genre-screened.
    let unchecked = Route {
        on: true,
        ..Route::default()
    };
    assert!(!super::id_checked(&unchecked));
    // The flag off: nothing was checked.
    assert!(!super::id_checked(&Route::default()));
}

#[tokio::test]
async fn a_row_checked_by_id_is_not_replayed_once_the_flag_is_off() {
    // With the flag on, hianime's pick was accepted by its MyAnimeList
    // id, the genre screen standing down — a listing it files under
    // Hentai included. With the flag off the screen decides again, and
    // a replay would skip it.
    let mock = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::method("HEAD"))
        .respond_with(ResponseTemplate::new(200))
        .mount(&mock)
        .await;
    let td = tempfile::tempdir().expect("td");
    let state = state_in(&td);
    let args: crate::commands::play::PlayArgs = serde_json::from_value(
        serde_json::json!({ "title": "Show", "episode": "1", "mode": "sub", "kitsu_id": "12" }),
    )
    .expect("args");
    let cfg = crate::config::Config {
        cache_resolutions: true,
        ..Default::default()
    };
    let checked = seed_hianime_row(&state, &args, &mock, true);
    assert!(try_serve_cached(&state, &checked, Default::default())
        .await
        .is_none());
    assert!(super::try_launch_args_from_cache(&state, &args, &cfg)
        .await
        .is_none());
    // A row the genre screen let through is replayed, as before.
    let screened = seed_hianime_row(&state, &args, &mock, false);
    assert!(try_serve_cached(&state, &screened, Default::default())
        .await
        .is_some());
}

#[tokio::test]
async fn a_replays_availability_stamp_takes_the_mark_of_the_row_it_replayed() {
    // Case A-11 of `.handoff/dr/cases.md`: with no positive row standing,
    // the replay writes one, marked as the cached resolution is.
    let td = tempfile::tempdir().expect("td");
    let state = routed_state_in(&td);
    for (kitsu_id, id_checked) in [("31", true), ("32", false)] {
        let args: crate::commands::play::PlayArgs = serde_json::from_value(serde_json::json!({
            "title": "Show", "episode": "1", "mode": "sub", "kitsu_id": kitsu_id
        }))
        .expect("args");
        let cached = CachedResolution {
            upstream_url: "https://cdn.example/x/master.m3u8".into(),
            referer: String::new(),
            media_kind: MediaKind::Hls,
            show_id: "hianime:show-1".into(),
            show_title: "Show".into(),
            resolved_slot: Some(1),
            subtitles: Vec::new(),
            kitsu_id: None,
            versions: Vec::new(),
            version: None,
            played: None,
            former_episode: None,
            episode_unverified: false,
            id_checked,
        };
        let at_start = super::row_before_check(&state, &args).await;
        super::stamp_availability_on_cache_hit(&state, &args, &cached, &at_start).await;
        let key = crate::commands::availability::cache_key(kitsu_id, "sub");
        let body = crate::cache::meta_cache_get(&state.cache_pool, &key)
            .expect("read")
            .expect("row written");
        let row: serde_json::Value = serde_json::from_str(&body).expect("json");
        assert_eq!(row["available"], true);
        assert_eq!(
            row.get("id_checked").and_then(serde_json::Value::as_bool),
            id_checked.then_some(true),
            "{kitsu_id}"
        );
    }
}
