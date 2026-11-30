//! A replayed play opens its session for the audio its mode asks for,
//! as a fresh resolve does, so the proxy serves the player a master
//! that starts there ([`crate::scraper::audio_track`]).

use super::{try_serve_cached, Viewer};
use crate::commands::play::tests::{cached_walked, state_with_proxy_origin};
use crate::proxy::{MediaKind, SessionId};
use crate::scraper::audio_track::Wanted;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

async fn replayed_session_audio(audio: Option<Wanted>) -> Option<Wanted> {
    let server = MockServer::start().await;
    Mock::given(method("HEAD"))
        .and(path("/master.m3u8"))
        .respond_with(ResponseTemplate::new(200))
        .mount(&server)
        .await;
    let cached = cached_walked(
        format!("{}/master.m3u8", server.uri()),
        String::new(),
        MediaKind::Hls,
    );
    let state = state_with_proxy_origin();
    let viewer = Viewer {
        audio,
        ..Viewer::default()
    };
    let resp = try_serve_cached(&state, &cached, viewer)
        .await
        .expect("the row is live");
    let id = SessionId::parse(&resp.session_id).expect("session id");
    state.sessions.get(&id).expect("the session is open").audio
}

#[tokio::test]
async fn a_replayed_dub_play_opens_a_session_for_the_dub() {
    assert_eq!(
        replayed_session_audio(Some(Wanted::Dubbed)).await,
        Some(Wanted::Dubbed)
    );
    assert_eq!(
        replayed_session_audio(Some(Wanted::Original)).await,
        Some(Wanted::Original)
    );
    assert_eq!(replayed_session_audio(None).await, None);
}

#[test]
fn a_play_reads_its_audio_from_its_mode() {
    let args = |mode: &str| -> crate::commands::play::PlayArgs {
        serde_json::from_value(serde_json::json!({ "title": "Show", "episode": "1", "mode": mode }))
            .expect("args")
    };
    assert_eq!(args("dub").viewer().audio, Some(Wanted::Dubbed));
    assert_eq!(args("sub").viewer().audio, Some(Wanted::Original));
}
