//! The unsaved watches a history keeps for the renderer to send back.

use super::*;

fn unsaved(ep: &str) -> Unsaved {
    Unsaved {
        watch: Watch {
            show_id: "kitsu:1".into(),
            title: "Show 1".into(),
            ep_no: ep.into(),
        },
        kitsu_id: None,
        card: None,
        asked: crate::history::guard::WatchAsked {
            begun: crate::history::guard::epoch(std::path::Path::new("/nowhere")),
            at_ms: 0,
        },
    }
}

#[test]
fn a_kept_watch_is_found_by_its_token_and_only_in_its_history() {
    let dir = tempfile::tempdir().expect("dir");
    let (a, b) = (dir.path().join("a"), dir.path().join("b"));
    let token = keep(&a, unsaved("3"));
    assert_eq!(find(&a, &token).map(|u| u.watch.ep_no), Some("3".into()));
    assert!(find(&b, &token).is_none());
    forget(&a, &token);
    assert!(find(&a, &token).is_none());
}

#[test]
fn tokens_are_never_reused_and_name_this_process() {
    let dir = tempfile::tempdir().expect("dir");
    let path = dir.path().join("h");
    let first = keep(&path, unsaved("1"));
    forget(&path, &first);
    let second = keep(&path, unsaved("2"));
    assert_ne!(first, second);
    assert!(first.starts_with(&format!("{}-", process())), "{first}");
}

#[test]
fn past_its_share_a_history_lets_its_oldest_watch_go() {
    let dir = tempfile::tempdir().expect("dir");
    let path = dir.path().join("h");
    let oldest = keep(&path, unsaved("0"));
    let mut latest = String::new();
    for ep in 1..=KEPT {
        latest = keep(&path, unsaved(&ep.to_string()));
    }
    assert!(find(&path, &oldest).is_none());
    assert!(find(&path, &latest).is_some());
}
