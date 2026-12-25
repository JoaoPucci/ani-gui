//! The routes over a watch history that is there and cannot be reached
//! ([`crate::unreachable_cases`]): a play recorded then, a removal, a
//! clear and the reads. None of them may take it for a history with
//! nothing in it.

use std::sync::Arc;

use axum::body::Body;
use axum::http::Request;
use tempfile::TempDir;
use tower::ServiceExt;

use super::tests::{body_string, test_app_state};
use super::*;
use crate::commands::play_resolution_cache::{cache_key, put, CachedResolution};
use crate::unreachable_cases::{self as cases, Case};

/// A key of the listing source's, for the show `slug` there: the
/// source is named by the registry, not here.
fn key(slug: &str) -> String {
    format!(
        "{}:{slug}",
        crate::sources::registry::legacy_walk()[0].label()
    )
}

/// The two rows the history holds.
fn kept() -> String {
    format!(
        "3\t{}\tAnother Show\n7\t{}\tThird Show\n",
        key("another-show-12"),
        key("third-show-9")
    )
}

/// The show a play records.
fn played() -> String {
    key("the-show-77")
}

/// A profile whose history is `case`'s, two rows in it, with a play of
/// The Show resolved and a mapping kept for a row.
fn state_of(td: &TempDir, case: &Case) -> AppState {
    let mut state = test_app_state(td);
    state.history_path = case.app.join("history");
    std::fs::write(&state.history_path, kept()).expect("the rows");
    crate::commands::kitsu::allmanga_kitsu_put(&state, &key("another-show-12"), "12")
        .expect("a mapping");
    put(
        &state.cache_pool,
        &cache_key("The Show", "sub", "4", None, None, None),
        &CachedResolution {
            upstream_url: "https://video.example/720p.mp4".into(),
            referer: String::new(),
            media_kind: crate::proxy::MediaKind::Mp4,
            show_id: played(),
            show_title: "The Show".into(),
            resolved_slot: Some(4),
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
    state
}

async fn ask(state: AppState, method: &str, uri: &str, body: &str) -> (StatusCode, String) {
    let response = test_router(Arc::new(state))
        .oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .header("content-type", "application/json")
                .body(Body::from(body.to_owned()))
                .expect("req"),
        )
        .await
        .expect("oneshot");
    (response.status(), body_string(response).await)
}

/// The request, asked while the history is out of reach; the answer,
/// once every row is found where it was with the history back.
async fn asked_out_of_reach(
    case: &Case,
    method: &str,
    uri: &str,
    body: &str,
) -> Option<(StatusCode, String)> {
    let td = TempDir::new().expect("tempdir");
    let state = state_of(&td, case);
    let (path, pool) = (state.history_path.clone(), state.cache_pool.clone());
    if !case.out_of_reach() {
        return None;
    }
    let answer = ask(state, method, uri, body).await;
    assert!(case.still_linked(), "{}: the link was replaced", case.name);
    case.back();
    assert_eq!(
        std::fs::read_to_string(&path).expect("the history"),
        kept(),
        "{}: the rows",
        case.name
    );
    let mut state = test_app_state(&td);
    state.cache_pool = pool;
    assert_eq!(
        crate::commands::kitsu::allmanga_kitsu_get(&state, &key("another-show-12"))
            .expect("read")
            .as_deref(),
        Some("12"),
        "{}: what the rows left beside them",
        case.name
    );
    Some(answer)
}

#[tokio::test]
async fn a_play_recorded_out_of_reach_leaves_the_history_as_it_is() {
    for case in cases::all("history") {
        let Some((status, body)) = asked_out_of_reach(
            &case,
            "POST",
            "/api/play/mark-watched",
            r#"{"title":"The Show","episode":"4","mode":"sub"}"#,
        )
        .await
        else {
            continue;
        };
        // Nothing was recorded, and the renderer is told so: playback
        // goes on, and the page can try again and say so.
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{}", case.name);
        assert!(body.contains("error.io.generic"), "{}: {body}", case.name);
    }
}

#[tokio::test]
async fn a_removal_or_a_clear_out_of_reach_fails_and_removes_nothing() {
    let one = format!("/api/history/{}", key("another-show-12"));
    for uri in ["/api/history", one.as_str()] {
        for case in cases::all("history") {
            let Some((status, body)) = asked_out_of_reach(&case, "DELETE", uri, "").await else {
                continue;
            };
            assert_eq!(
                status,
                StatusCode::INTERNAL_SERVER_ERROR,
                "{uri}: {}",
                case.name
            );
            assert!(body.contains("error.io.generic"), "{uri}: {body}");
        }
    }
}

#[tokio::test]
async fn the_reads_say_the_history_could_not_be_read() {
    let number = format!("/api/history/{}/number", key("another-show-12"));
    for uri in [
        "/api/history",
        "/api/history/by-kitsu/12",
        number.as_str(),
        "/api/watched-at",
    ] {
        for case in cases::all("history") {
            let Some((status, body)) = asked_out_of_reach(&case, "GET", uri, "").await else {
                continue;
            };
            assert_eq!(
                status,
                StatusCode::INTERNAL_SERVER_ERROR,
                "{uri}: {}",
                case.name
            );
            assert!(body.contains("error.io.generic"), "{uri}: {body}");
        }
    }
}

/// A watch recorded once the history is back goes in beside the rows.
#[tokio::test]
async fn a_play_recorded_once_it_is_back_joins_the_rows() {
    for case in cases::all("history") {
        let td = TempDir::new().expect("tempdir");
        let state = state_of(&td, &case);
        let path = state.history_path.clone();
        if !case.out_of_reach() {
            continue;
        }
        case.back();
        let (status, _) = ask(
            state,
            "POST",
            "/api/play/mark-watched",
            r#"{"title":"The Show","episode":"4","mode":"sub"}"#,
        )
        .await;
        assert_eq!(status, StatusCode::NO_CONTENT, "{}", case.name);
        let ids: Vec<String> = crate::history::read_all(&path)
            .expect("rows")
            .into_iter()
            .map(|r| r.id)
            .collect();
        assert_eq!(
            ids,
            [key("another-show-12"), key("third-show-9"), played()],
            "{}",
            case.name
        );
    }
}

/// The drive the history is on goes away while a card's session plays:
/// what the line records is not known, so the play is treated as one
/// over another show's line — it records nothing, and the renderer sends
/// no tracker for it. A play from a show's own page asks no line.
#[test]
fn a_card_play_with_the_history_out_of_reach_records_nothing_over_the_line() {
    let play = |card: Option<&str>| -> play_inner::PlayArgs {
        serde_json::from_value(serde_json::json!({
            "title": "Black Clover", "episode": "4", "mode": "sub",
            "kitsu_id": "13209", "card_row": card,
        }))
        .expect("args")
    };
    let line = key("black-clover-949");
    let line = line.as_str();
    for case in cases::all("history") {
        let td = TempDir::new().expect("tempdir");
        let mut state = test_app_state(&td);
        state.history_path = case.app.join("history");
        std::fs::write(
            &state.history_path,
            format!("3\t{line}\tBlack Clover\tkitsu:13209\n"),
        )
        .expect("the line");
        let kept = |args| crate::commands::guess_guard::line_kept(&state, &args, line);
        assert!(!kept(play(Some(line))), "in reach, the line's own show");
        if !case.out_of_reach() {
            continue;
        }
        assert!(kept(play(Some(line))), "{}", case.name);
        assert!(!kept(play(None)), "{}", case.name);
    }
}

/// A clear whose history write fails keeps what the rows left in the
/// cache: the clear is reported failed, so nothing of it may be done.
/// The write is refused by a folder at the sidecar's name, on every
/// system, and, where folders carry permissions, by a state folder the
/// app may not write: a drive's mount point with the drive away, which
/// reads as a profile with no history yet.
#[tokio::test]
async fn a_clear_whose_write_fails_keeps_the_cache() {
    let td = TempDir::new().expect("tempdir");
    let refused = ("a folder at the sidecar's name", td.path().join("refused"));
    std::fs::create_dir_all(refused.1.join("history.new").join("inside")).expect("the folder");
    let shut = (
        "a state folder the app may not write",
        td.path().join("mount"),
    );
    // Windows folders carry no such permission.
    let cases = std::iter::once(refused).chain(cfg!(unix).then_some(shut));
    for (name, dir) in cases {
        let mut state = test_app_state(&td);
        std::fs::create_dir_all(&dir).expect("the state folder");
        state.history_path = dir.join("history");
        if name.starts_with("a folder") {
            std::fs::write(&state.history_path, kept()).expect("the rows");
        }
        crate::commands::kitsu::allmanga_kitsu_put(&state, &key("another-show-12"), "12")
            .expect("a mapping");
        #[cfg(unix)]
        if !name.starts_with("a folder") {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).expect("shut");
            if std::fs::write(dir.join("probe"), "").is_ok() {
                // A user every folder lets in (root): nothing to see.
                continue;
            }
        }
        let kept = state.clone();
        let (status, body) = ask(state, "DELETE", "/api/history", "").await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{name}: {body}");
        assert_eq!(
            crate::commands::kitsu::allmanga_kitsu_get(&kept, &key("another-show-12"))
                .expect("the cache"),
            Some("12".to_string()),
            "{name}"
        );
    }
}
