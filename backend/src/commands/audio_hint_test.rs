//! The hint a tool is given is the rule's answer for the master the
//! upstream serves, and nothing when the read gives it nothing.

use super::*;
use crate::scraper::audio_track::AudioHint;
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// megaplay.buzz's master for a dub episode: Japanese is the default.
const JAPANESE_DEFAULT: &str =
    include_str!("../../../tests/fixtures/hls/dual_audio_japanese_default.m3u8");

async fn hint_for(server: &MockServer, url: &str, mode: &str) -> Option<AudioHint> {
    let _ = server;
    audio_hint(
        &reqwest::Client::new(),
        &HostBudget::fresh(),
        Admission::Player,
        url,
        Some("https://embed.example/"),
        mode,
    )
    .await
}

async fn serving_the_master() -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/ep/master.m3u8"))
        .and(header("referer", "https://embed.example/"))
        .respond_with(ResponseTemplate::new(200).set_body_string(JAPANESE_DEFAULT))
        .mount(&server)
        .await;
    server
}

#[tokio::test]
async fn a_dub_is_told_the_dubs_language() {
    let server = serving_the_master().await;
    let url = format!("{}/ep/master.m3u8", server.uri());
    assert_eq!(
        hint_for(&server, &url, "dub").await,
        Some(AudioHint {
            language: "en".into(),
            others: vec!["ja".into()],
            covers_all: true,
        })
    );
    assert_eq!(
        hint_for(&server, &url, "sub").await.map(|h| h.language),
        Some("ja".into())
    );
}

#[tokio::test]
async fn a_mode_that_asks_for_nothing_reads_nothing() {
    let server = serving_the_master().await;
    let url = format!("{}/ep/master.m3u8", server.uri());
    assert_eq!(hint_for(&server, &url, "raw").await, None);
    assert!(server
        .received_requests()
        .await
        .expect("recorded")
        .is_empty());
}

#[tokio::test]
async fn a_failed_read_is_no_hint() {
    let server = serving_the_master().await;
    let missing = format!("{}/ep/gone.m3u8", server.uri());
    assert_eq!(hint_for(&server, &missing, "dub").await, None);
    assert_eq!(hint_for(&server, "not a url", "dub").await, None);
}

#[tokio::test]
async fn a_read_past_the_deadline_is_no_hint() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/ep/master.m3u8"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string(JAPANESE_DEFAULT)
                .set_delay(AUDIO_HINT_DEADLINE + std::time::Duration::from_secs(2)),
        )
        .mount(&server)
        .await;
    let url = format!("{}/ep/master.m3u8", server.uri());
    let started = std::time::Instant::now();
    assert_eq!(hint_for(&server, &url, "dub").await, None);
    assert!(started.elapsed() < AUDIO_HINT_DEADLINE + std::time::Duration::from_secs(1));
}

/// The read is the master as the built-in player reads it: a
/// language spelled with an `EXT-X-DEFINE` variable is the language
/// the variable names.
#[tokio::test]
async fn the_master_is_read_as_the_player_reads_it() {
    let server = MockServer::start().await;
    let master = "#EXTM3U\n#EXT-X-DEFINE:NAME=\"dub\",VALUE=\"en\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",DEFAULT=YES,URI=\"ja.m3u8\"\n\
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Dub\",LANGUAGE=\"{$dub}\",URI=\"en.m3u8\"\n\
        #EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"a\"\nv.m3u8\n";
    Mock::given(method("GET"))
        .and(path("/ep/master.m3u8"))
        .respond_with(ResponseTemplate::new(200).set_body_string(master))
        .mount(&server)
        .await;
    let url = format!("{}/ep/master.m3u8", server.uri());
    assert_eq!(
        hint_for(&server, &url, "dub").await.map(|h| h.language),
        Some("en".into())
    );
}

/// A stream that is not a playlist — an mp4 an older cached row names —
/// is not read whole: past the cap the read gives up, and so does the
/// hint.
#[tokio::test]
async fn a_body_past_the_cap_is_no_hint() {
    let server = MockServer::start().await;
    let mut big = JAPANESE_DEFAULT.to_string();
    big.push_str(&"#".repeat(AUDIO_HINT_BODY_CAP));
    Mock::given(method("GET"))
        .and(path("/ep/master.m3u8"))
        .respond_with(ResponseTemplate::new(200).set_body_string(big))
        .mount(&server)
        .await;
    let url = format!("{}/ep/master.m3u8", server.uri());
    assert_eq!(hint_for(&server, &url, "dub").await, None);
}
