//! What the log says of a watch mark-watched could not record: a play
//! the backend has no record of, and a history out of reach
//! ([`crate::unreachable_cases`]). Each leaves one warning, under the
//! backend's default log, that the watch is not recorded.
//!
//! The no-record warning names the episode and the mode. The history's
//! warning names the show's key, which for a source keyed by slug
//! spells the show's words (`<source>:jojos-bizarre-adventure-2000-5182`,
//! `scraper::show_key`): the play's own lines already name its title.
//! No line the request logs carries the play's stream address, the
//! token in it, or the app's secret.
//!
//! The renderer's own lines for the same failure are
//! `$lib/history/watch-save`'s.

use std::sync::Arc;

use axum::body::Body;
use axum::http::Request;
use tempfile::TempDir;
use tower::ServiceExt;

use super::tests::{body_string, test_app_state};
use super::*;
use crate::commands::play_resolution_cache::{cache_key, get, put, CachedResolution};
use crate::default_log::lines_of;
use crate::unreachable_cases as cases;

/// The title the play is asked under.
const TITLE: &str = "Quietly Watched Show";

/// The play's stream address, a token in its path.
const STREAM: &str = "https://video.example/tok-4f9a1c7e/720p.mp4";

/// The show's key under the listing source, a slug of its words.
fn show_key() -> String {
    format!(
        "{}:quietly-watched-show-77",
        crate::sources::registry::legacy_walk()[0].label()
    )
}

/// The play mark-watched is asked for: episode 7, in dub.
fn asked() -> String {
    format!(r#"{{"title":"{TITLE}","episode":"7","mode":"dub"}}"#)
}

/// The show's resolution row for `episode`, its stream [`STREAM`].
fn resolve(state: &AppState, episode: &str) {
    put(
        &state.cache_pool,
        &cache_key(TITLE, "dub", episode, None, None, None),
        &CachedResolution {
            upstream_url: STREAM.into(),
            referer: String::new(),
            media_kind: crate::proxy::MediaKind::Mp4,
            show_id: show_key(),
            show_title: TITLE.into(),
            resolved_slot: episode.parse().ok(),
            subtitles: Vec::new(),
            kitsu_id: None,
            versions: Vec::new(),
            version: None,
            played: None,
            former_episode: None,
            episode_unverified: false,
            origin: None,
        },
    );
}

/// The answer to mark-watched for [`asked`], over `state`, and every
/// line the default log kept while it ran, its terminal styling gone.
fn marked(state: AppState) -> ((StatusCode, String), Vec<String>) {
    let mut answer = None;
    let slot = &mut answer;
    let lines = lines_of(|| async move {
        let response = test_router(Arc::new(state))
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/play/mark-watched")
                    .header("content-type", "application/json")
                    .body(Body::from(asked()))
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        *slot = Some((response.status(), body_string(response).await));
    });
    let plain = lines
        .iter()
        .map(|l| crate::spawn::strip_ansi(l.as_bytes()))
        .collect();
    (answer.expect("an answer"), plain)
}

/// The backend's own warnings that carry `message`.
fn warnings<'a>(lines: &'a [String], message: &str) -> Vec<&'a String> {
    lines
        .iter()
        .filter(|l| l.contains("WARN") && l.contains("ani_gui::") && l.contains(message))
        .collect()
}

/// The lines that carry the stream address, its token, or `secret`.
fn leaking(lines: &[String], secret: &str) -> Vec<String> {
    lines
        .iter()
        .filter(|l| {
            [STREAM, "tok-4f9a1c7e", secret]
                .iter()
                .any(|w| l.contains(w))
        })
        .cloned()
        .collect()
}

#[test]
fn a_play_with_no_record_warns_once_naming_its_episode_and_mode() {
    let td = TempDir::new().expect("tempdir");
    let state = test_app_state(&td);
    // Another episode of the show is on record, its stream with it: the
    // play asked for is not.
    resolve(&state, "8");
    assert!(
        get(
            &state.cache_pool,
            &cache_key(TITLE, "dub", "8", None, None, None)
        )
        .expect("read")
        .is_some(),
        "the other episode is on record"
    );
    let secret = state.internal_secret.as_hex().to_owned();
    let ((status, body), lines) = marked(state);
    assert_eq!(status, StatusCode::NOT_FOUND, "{body}");
    assert!(body.contains("error.play.not_on_record"), "{body}");
    let warned = warnings(
        &lines,
        "mark-watched: no record of the play to take the watch from; nothing recorded",
    );
    assert_eq!(warned.len(), 1, "one warning: {lines:#?}");
    assert!(
        warned[0].contains("episode=7") && warned[0].contains("mode=dub"),
        "{}",
        warned[0]
    );
    assert_eq!(leaking(&lines, &secret), Vec::<String>::new());
}

#[test]
fn a_play_recorded_out_of_reach_warns_once_naming_the_shows_key() {
    for case in cases::all("history") {
        let td = TempDir::new().expect("tempdir");
        let mut state = test_app_state(&td);
        state.history_path = case.app.join("history");
        std::fs::write(&state.history_path, "3\tanother-row\tAnother Show\n").expect("a row");
        resolve(&state, "7");
        let secret = state.internal_secret.as_hex().to_owned();
        // A shut folder stops nobody running as root: that way is left
        // out there, as in `history_unreachable_test`.
        if !case.out_of_reach() {
            continue;
        }
        let ((status, body), lines) = marked(state);
        case.back();
        assert_eq!(
            status,
            StatusCode::INTERNAL_SERVER_ERROR,
            "{}: {body}",
            case.name
        );
        assert!(body.contains("error.io.generic"), "{}: {body}", case.name);
        let warned = warnings(&lines, "history write failed; the watch is not recorded");
        assert_eq!(warned.len(), 1, "{}: {lines:#?}", case.name);
        assert!(
            warned[0].contains(&format!("show_id={}", show_key())) && warned[0].contains("error="),
            "{}: {}",
            case.name,
            warned[0]
        );
        assert_eq!(
            leaking(&lines, &secret),
            Vec::<String>::new(),
            "{}",
            case.name
        );
    }
}
