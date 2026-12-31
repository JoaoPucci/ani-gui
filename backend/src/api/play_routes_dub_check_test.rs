//! The dub self-check through the routes: a sampled play's page is told
//! a check runs, asks what it found once its player is served, and its
//! "Look for the dub" plays the plan again; the caught source stays
//! checked past "Clear cache". With the switch off nothing of it runs.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::tests::{kitsu, seated, Holding};
use crate::api::test_router;
use crate::app::AppState;
use crate::offer::mode::decided;
use crate::offer::testing::state_providing;
use crate::provider_set::ProviderSet;
use crate::scraper::table_provider::TableProvider;
use crate::scratch::Scratch;
use crate::sources::by_number::testing::StoodIn;
use crate::sources::dub::install::{self, Record, Watched};
use crate::sources::registry::{self, SourceId, ORDER};
use crate::sources::Audio;

const COPIED_SUB: &str = include_str!("../../../tests/fixtures/hls/dub/copied_sub_dub.m3u8");
const THREE_TRACKS: &str = include_str!("../../../tests/fixtures/hls/dub/three_tracks.m3u8");

/// The two sources asked by number, in their order: the first's dub is
/// trusted, the second's checked.
fn by_number() -> [SourceId; 2] {
    let ids: Vec<SourceId> = ORDER
        .iter()
        .copied()
        .filter(|id| id.descriptor().addressing == crate::sources::Addressing::ByTrackerNumber)
        .collect();
    assert!(ids[0].descriptor().trusts.dub_same_as_sub.is_trusted());
    assert!(!ids[1].descriptor().trusts.dub_same_as_sub.is_trusted());
    [ids[0], ids[1]]
}

fn dub_play(episode: &str) -> String {
    json!({
        "title": "Show 1", "episode": episode, "mode": "dub", "kitsu_id": "1",
        "episode_count": 2, "subtype": "TV", "year": 1998, "locale": ""
    })
    .to_string()
}

async fn send(router: &Router, http: &str, uri: &str, body: Option<String>) -> (StatusCode, Value) {
    let request = Request::builder().method(http).uri(uri);
    let request = match body {
        Some(body) => request
            .header("content-type", "application/json")
            .body(Body::from(body)),
        None => request.body(Body::empty()),
    };
    let response = router
        .clone()
        .oneshot(request.expect("req"))
        .await
        .expect("oneshot");
    let status = response.status();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

/// A stream host serving, under `/sub-as-dub`, each episode of entry 1
/// as one file whatever the audio, silent, nine segments of a 360
/// rendition; and under `/real`, a master declaring its tracks.
async fn streams() -> MockServer {
    let server = MockServer::start().await;
    let mut media = String::from("#EXTM3U\n#EXT-X-TARGETDURATION:10\n");
    for i in 0..9 {
        media.push_str(&format!("#EXTINF:10.000,\nseg_{i:05}.ts\n"));
    }
    media.push_str("#EXT-X-ENDLIST\n");
    let mut packets = Vec::new();
    for _ in 0..6 {
        packets.push(0x47);
        packets.extend(std::iter::repeat_n(5u8, 187));
    }
    for episode in [1, 2] {
        let at = format!("/sub-as-dub/1/{episode}");
        let served = [
            (format!("{at}/master.m3u8"), COPIED_SUB.as_bytes().to_vec()),
            (format!("{at}/360/index.m3u8"), media.as_bytes().to_vec()),
            (
                format!("/real/1/{episode}/master.m3u8"),
                THREE_TRACKS.as_bytes().to_vec(),
            ),
        ];
        for (at, body) in served {
            Mock::given(method("GET"))
                .and(path(at))
                .respond_with(ResponseTemplate::new(200).set_body_bytes(body))
                .mount(&server)
                .await;
        }
        for i in 0..9 {
            Mock::given(method("GET"))
                .and(path(format!("{at}/360/seg_{i:05}.ts")))
                .respond_with(ResponseTemplate::new(200).set_body_bytes(packets.clone()))
                .mount(&server)
                .await;
        }
    }
    server
}

struct Sampled {
    state: Scratch<Arc<AppState>>,
    sites: [Arc<StoodIn>; 2],
}

/// The switch on, Kitsu at `kitsu`; the first source's site serving its
/// sub as its dub, the second's a real dub, the listing source holding
/// nothing; and an install whose record samples the first source's
/// first play.
fn sampled(kitsu: &MockServer, streams: &MockServer) -> Sampled {
    let walk = registry::legacy_walk();
    let table = Arc::new(
        TableProvider::one_show(
            "Show 1",
            ("show-1-7", "Show 1"),
            &Vec::<(u64, u32)>::new(),
            &Vec::<u64>::new(),
            "https://cdn.invalid/show-1/master.m3u8",
        )
        .answering_as(walk[0]),
    );
    let sites = [
        Arc::new(StoodIn::holding(1, [1, 2]).serving_at(&format!("{}/sub-as-dub", streams.uri()))),
        Arc::new(StoodIn::holding(1, [1, 2]).serving_at(&format!("{}/real", streams.uri()))),
    ];
    let mut providers = ProviderSet::listing(walk).with_stub(table);
    for (id, site) in by_number().into_iter().zip(&sites) {
        providers = providers.with_site(id, site.clone());
    }
    let state = state_providing(&kitsu.uri(), decided(true), providers);
    seed_anilist(&state);
    let mut record = Record::default();
    record.sources.insert(
        by_number()[0].label().to_string(),
        Watched {
            offset: Some(0),
            ..Watched::default()
        },
    );
    std::fs::create_dir_all(&state.state_dir).expect("state dir");
    std::fs::write(
        install::path_in(&state.state_dir),
        serde_json::to_vec(&record).expect("record"),
    )
    .expect("seed the record");
    Sampled { state, sites }
}

/// AniList's media for the entry, as read before: nothing else answers
/// for it here, and "Clear cache" empties it.
fn seed_anilist(state: &AppState) {
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("{}1", crate::cache::families::ANILIST_MEDIA_RECORDING_MAL),
        "",
        3600,
    )
    .expect("seed AniList's media for the entry");
}

fn watched(state: &AppState, id: SourceId) -> Watched {
    install::read(&state.state_dir)
        .sources
        .get(id.label())
        .cloned()
        .unwrap_or_default()
}

#[tokio::test]
async fn a_sampled_dub_caught_as_the_sub_is_told_looked_for_again_and_stays_checked_past_clear_cache(
) {
    let (kitsu, streams) = (kitsu().await, streams().await);
    let Sampled { state, sites } = sampled(&kitsu, &streams);
    let [first, second] = by_number();
    let app = test_router(Arc::clone(&state));

    // The play: the first source's silent dub plays at once, and the
    // page is told a check runs.
    let (status, answer) = send(&app, "POST", "/api/play", Some(dub_play("1"))).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer["dub_check"], true, "{answer}");
    assert_eq!(sites[0].resolved(), vec![Audio::Dub], "nothing checked yet");
    let session = answer["session_id"]
        .as_str()
        .expect("a session")
        .to_string();

    // The player is served; the check runs behind it and catches the
    // sub served as the dub.
    state
        .sessions
        .note_media_fetch_of(crate::proxy::SessionId::parse(&session).expect("an id"));
    let (status, told) = send(
        &app,
        "GET",
        &format!("/api/play/dub-check?session={session}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(told, json!({ "state": "caught" }));
    assert_eq!(sites[0].resolved(), vec![Audio::Dub, Audio::Sub]);
    let kept = watched(&state, first);
    assert_eq!((kept.seen, kept.sampled, kept.hits.len()), (1, 1, 1));
    assert_eq!(kept.hits[0].episode, "1");
    assert!(kept.full_check_since.is_some());

    // "Look for the dub": the plan again, the caught file passed over,
    // the next source's real dub played; no check runs for it.
    let (status, again) = send(&app, "POST", "/api/play", Some(dub_play("1"))).await;
    assert_eq!(status, StatusCode::OK, "{again}");
    assert!(again.get("dub_check").is_none(), "{again}");
    assert_eq!(
        sites[0].resolved().len(),
        2,
        "the caught file not asked again"
    );
    assert_eq!(sites[1].resolved(), vec![Audio::Dub]);

    // "Clear cache" leaves the mark: the next episode's silent dub from
    // the first source is compared in the play, passed over, and not
    // counted.
    let (status, _) = send(&app, "DELETE", "/api/cache", None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    seed_anilist(&state);
    let (status, next) = send(&app, "POST", "/api/play", Some(dub_play("2"))).await;
    assert_eq!(status, StatusCode::OK, "{next}");
    assert!(next.get("dub_check").is_none(), "{next}");
    assert_eq!(
        sites[0].resolved()[2..],
        [Audio::Dub, Audio::Sub],
        "compared in the play"
    );
    assert_eq!(sites[1].resolved().len(), 2, "the second source served it");
    assert_eq!(watched(&state, first).seen, 1, "not counted");
    assert_eq!(watched(&state, second), Watched::default());
}

#[tokio::test]
async fn a_sampled_play_nobody_watched_leaves_the_file_to_its_watched_play() {
    // A play whose player never starts, as one a page warms ahead, is
    // not the file's first play counted: the next play of it, the one
    // watched, is.
    let (kitsu, streams) = (kitsu().await, streams().await);
    let Sampled { state, sites } = sampled(&kitsu, &streams);
    let app = test_router(Arc::clone(&state));
    let (status, unwatched) = send(&app, "POST", "/api/play", Some(dub_play("1"))).await;
    assert_eq!(status, StatusCode::OK, "{unwatched}");
    assert_eq!(unwatched["dub_check"], true, "{unwatched}");
    let (status, watched_play) = send(&app, "POST", "/api/play", Some(dub_play("1"))).await;
    assert_eq!(status, StatusCode::OK, "{watched_play}");
    assert_eq!(watched_play["dub_check"], true, "{watched_play}");
    let session = watched_play["session_id"]
        .as_str()
        .expect("a session")
        .to_string();
    state
        .sessions
        .note_media_fetch_of(crate::proxy::SessionId::parse(&session).expect("an id"));
    let (_, told) = send(
        &app,
        "GET",
        &format!("/api/play/dub-check?session={session}"),
        None,
    )
    .await;
    assert_eq!(told, json!({ "state": "caught" }));
    let kept = watched(&state, by_number()[0]);
    assert_eq!((kept.seen, kept.sampled), (1, 1), "the watched play alone");
    assert_eq!(
        sites[0].resolved(),
        vec![Audio::Dub, Audio::Dub, Audio::Sub]
    );
}

#[tokio::test]
async fn a_download_or_hand_off_has_a_caught_sources_silent_dub_compared_and_passed_over() {
    // Downloads, the external player and Syncplay resolve through
    // `offer::play::resolve`: the full-check mark binds them as it
    // binds the player's play.
    let (kitsu, streams) = (kitsu().await, streams().await);
    let Sampled { state, sites } = sampled(&kitsu, &streams);
    let [first, second] = by_number();
    let mut record = install::read(&state.state_dir);
    record
        .sources
        .get_mut(first.label())
        .expect("the first source's entry")
        .full_check_since = Some(1);
    std::fs::write(
        install::path_in(&state.state_dir),
        serde_json::to_vec(&record).expect("record"),
    )
    .expect("mark the first source caught");
    let args: crate::commands::play::PlayArgs =
        serde_json::from_str(&dub_play("1")).expect("play args");
    let request = crate::commands::play_sources::Request::of_play(&args, "1", "");
    let wanted = request.wanted("1", None, crate::offer::plan::Copies::FallBack);
    let on = crate::offer::mode::on_in(&state).await;
    let resolved = crate::offer::play::resolve(&state, on, &wanted, &mut |_| {})
        .await
        .expect("served");
    assert_eq!(
        resolved.played.source, second,
        "the caught file passed over"
    );
    assert_eq!(
        sites[0].resolved(),
        vec![Audio::Dub, Audio::Sub],
        "compared with its sub"
    );
    assert_eq!(watched(&state, first).seen, 0, "nothing counted");
}

#[tokio::test]
async fn the_dub_check_route_has_nothing_to_tell_of_a_session_it_does_not_know() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    let unknown = crate::proxy::SessionId::new().0;
    let (status, told) = send(
        &app,
        "GET",
        &format!("/api/play/dub-check?session={unknown}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(told, json!({ "state": "clean" }));
    let (status, _) = send(&app, "GET", "/api/play/dub-check?session=nope", None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn with_the_switch_off_a_dub_play_counts_nothing_and_tells_no_check() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, false, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    let (_, answer) = send(&app, "POST", "/api/play", Some(dub_play("1"))).await;
    assert!(answer.get("dub_check").is_none(), "{answer}");
    assert!(!install::path_in(&seated.state.state_dir).exists());
}

#[path = "play_routes_fake_dub_test.rs"]
mod fake_dub;
