//! A file served for a dub that holds none, through the routes: a
//! master whose tracks are all Japanese is passed over for the next
//! source's real dub, and the verdicts are kept by file address; on a
//! source whose dub is checked, such tracks are no dub with nothing
//! compared; with every dub fake, the external player and Syncplay are
//! handed nothing and answer why, as the embedded player's play does.

use std::sync::Arc;

use axum::http::StatusCode;
use serde_json::Value;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::{by_number, dub_play, seed_anilist, send, streams};
use crate::api::play_routes::tests::{history, kitsu, no_player};
use crate::api::test_router;
use crate::app::AppState;
use crate::offer::mode::decided;
use crate::offer::testing::state_providing;
use crate::provider_set::ProviderSet;
use crate::scraper::table_provider::TableProvider;
use crate::scratch::Scratch;
use crate::sources::by_number::testing::StoodIn;
use crate::sources::dub::kept::{self, FileKey, Kept};
use crate::sources::health::{self, Failure, Outcome};
use crate::sources::registry::{self, SourceId};
use crate::sources::Audio;

/// A master whose one audio group holds Japanese alone: the original
/// audio, whatever page served it.
const ALL_JAPANESE: &str = "#EXTM3U\n\
    #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",DEFAULT=YES,URI=\"ja.m3u8\"\n\
    #EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,AUDIO=\"a\"\n\
    360/index.m3u8\n";

/// [`streams`], serving under `/ja` each episode of entry 1 as a master
/// whose tracks are all Japanese, for the dub and the sub alike.
async fn with_japanese_alone() -> MockServer {
    let server = streams().await;
    for episode in [1, 2] {
        Mock::given(method("GET"))
            .and(path(format!("/ja/1/{episode}/master.m3u8")))
            .respond_with(ResponseTemplate::new(200).set_body_string(ALL_JAPANESE))
            .mount(&server)
            .await;
    }
    server
}

struct Faked {
    state: Scratch<Arc<AppState>>,
    sites: [Arc<StoodIn>; 2],
}

/// The switch on, Kitsu at `kitsu`; the sources asked by number serving
/// from `streams` under `under`, in their order; the listing source
/// holding nothing; no install record.
fn faked(kitsu: &MockServer, streams: &MockServer, under: [&str; 2]) -> Faked {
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
    let sites = under.map(|at| {
        Arc::new(StoodIn::holding(1, [1, 2]).serving_at(&format!("{}/{at}", streams.uri())))
    });
    let mut providers = ProviderSet::listing(walk).with_stub(table);
    for (id, site) in by_number().into_iter().zip(&sites) {
        providers = providers.with_site(id, site.clone());
    }
    let state = state_providing(&kitsu.uri(), decided(true), providers);
    seed_anilist(&state);
    Faked { state, sites }
}

/// The verdict kept of `id`'s file under `under` for episode 1's dub.
fn verdict(state: &AppState, streams: &MockServer, id: SourceId, under: &str) -> Option<Kept> {
    let file = format!("{}/{under}/1/1/master.m3u8", streams.uri());
    kept::read(
        &state.cache_pool,
        &FileKey {
            source: id,
            kitsu_id: "1",
            episode: "1",
            file: &file,
        },
    )
}

/// How many times `streams` was asked for `at`.
async fn reads_of(streams: &MockServer, at: &str) -> usize {
    streams
        .received_requests()
        .await
        .expect("requests")
        .iter()
        .filter(|request| request.url.path() == at)
        .count()
}

#[tokio::test]
async fn a_dub_whose_tracks_are_all_japanese_is_passed_over_for_the_next_sources_real_one() {
    let (kitsu, streams) = (kitsu().await, with_japanese_alone().await);
    let Faked { state, sites } = faked(&kitsu, &streams, ["ja", "real"]);
    let [first, second] = by_number();
    let app = test_router(Arc::clone(&state));

    let (status, answer) = send(&app, "POST", "/api/play", Some(dub_play("1"))).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    // The first source's tracks say it holds no dub, and as the source
    // whose dub is trusted its sub is never asked to compare: the second
    // source's dub plays.
    assert_eq!(sites[0].resolved(), vec![Audio::Dub], "no sub asked");
    assert_eq!(sites[1].resolved(), vec![Audio::Dub]);
    assert!(answer.get("dub_check").is_none(), "{answer}");
    // The file that plays is kept real by its address; the one passed
    // over keeps no verdict of its own, its source's note says why.
    assert_eq!(verdict(&state, &streams, second, "real"), Some(Kept::Real));
    assert_eq!(verdict(&state, &streams, first, "ja"), None);

    // Played again: the source noted is not asked, and the verdict kept
    // answers for the file without its master being read again.
    let real = "/real/1/1/master.m3u8";
    let read = reads_of(&streams, real).await;
    assert_eq!(read, 1, "the real dub's master read once to judge it");
    let (status, again) = send(&app, "POST", "/api/play", Some(dub_play("1"))).await;
    assert_eq!(status, StatusCode::OK, "{again}");
    assert_eq!(
        sites[0].resolved(),
        vec![Audio::Dub],
        "the noted source asked"
    );
    assert_eq!(sites[1].resolved(), vec![Audio::Dub, Audio::Dub]);
    assert_eq!(reads_of(&streams, real).await, read, "judged again");
}

#[tokio::test]
async fn a_checked_source_whose_tracks_are_all_japanese_is_no_dub_without_a_comparison() {
    // Both sources serve a master whose tracks are all Japanese: the
    // second, whose dub is checked rather than trusted, is no dub by its
    // tracks alone, and its sub is never asked to compare.
    let (kitsu, streams) = (kitsu().await, with_japanese_alone().await);
    let Faked { state, sites } = faked(&kitsu, &streams, ["ja", "ja"]);
    let app = test_router(Arc::clone(&state));

    let (status, answer) = send(&app, "POST", "/api/play", Some(dub_play("1"))).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{answer}");
    assert_eq!(answer["key"], crate::i18n::keys::PLAY_NO_DUB, "{answer}");
    assert_eq!(sites[0].resolved(), vec![Audio::Dub]);
    assert_eq!(
        sites[1].resolved(),
        vec![Audio::Dub],
        "a sub asked to compare"
    );
    assert_eq!(history(&state), []);
}

/// What each hand-off route answers for episode 1's dub.
async fn handed_off(state: &Arc<AppState>) -> Vec<(&'static str, StatusCode, Value)> {
    let app = test_router(Arc::clone(state));
    let mut told = Vec::new();
    for route in ["/api/play/external", "/api/play/syncplay"] {
        let (status, body) = send(&app, "POST", route, Some(dub_play("1"))).await;
        told.push((route, status, body));
    }
    told
}

#[tokio::test]
async fn with_every_dub_fake_a_hand_off_answers_no_dub_and_starts_nothing() {
    // The first source's tracks are all Japanese; the second's dub is
    // its sub at the same address, segment for segment; the listing
    // source holds nothing.
    let (kitsu, streams) = (kitsu().await, with_japanese_alone().await);
    let Faked { state, sites } = faked(&kitsu, &streams, ["ja", "sub-as-dub"]);
    let [_, second] = by_number();
    no_player(&state);

    for (route, status, body) in handed_off(&state).await {
        assert_eq!(status, StatusCode::NOT_FOUND, "{route}: {body}");
        assert_eq!(
            body["key"],
            crate::i18n::keys::PLAY_NO_DUB,
            "{route}: {body}"
        );
    }
    // Each source was asked once, the second compared with its sub: the
    // second hand-off asks neither, their notes saying there is no dub.
    assert_eq!(sites[0].resolved(), vec![Audio::Dub], "no sub asked");
    assert_eq!(sites[1].resolved(), vec![Audio::Dub, Audio::Sub]);
    assert_eq!(
        verdict(&state, &streams, second, "sub-as-dub"),
        Some(Kept::SameAsSub)
    );
    assert_eq!(history(&state), []);
}

#[tokio::test]
async fn with_every_dub_asked_fake_and_a_source_down_a_hand_off_answers_not_now_and_starts_nothing()
{
    // The first source's tracks are all Japanese; the second, which
    // might hold the real dub, is down and cannot be asked.
    let (kitsu, streams) = (kitsu().await, with_japanese_alone().await);
    let Faked { state, sites } = faked(&kitsu, &streams, ["ja", "real"]);
    let [_, second] = by_number();
    health::record(
        &state.cache_pool,
        second,
        Outcome::Failed(Failure::AtOnce),
        crate::sources::facts::now(),
    );
    no_player(&state);

    for (route, status, body) in handed_off(&state).await {
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{route}: {body}");
        assert_eq!(
            body["key"],
            crate::i18n::keys::PLAY_NOT_PLAYABLE_NOW,
            "{route}: {body}"
        );
    }
    assert!(sites[1].asked().is_empty(), "the down source was asked");
    assert_eq!(history(&state), []);
}
