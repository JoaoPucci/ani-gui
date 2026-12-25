//! The mode the switch gives, read from a launch's flags.

use super::*;
use crate::flags::resolve::{parse_document, resolve};
use crate::flags::store::{Origin, SETTLE_LIMIT};
use crate::flags::{FlagStore, DECLARED};

/// The declared flags resolved against the flags file `body`.
fn flags_from(body: &[u8]) -> Resolved {
    resolve(DECLARED, parse_document(body).as_ref())
}

/// A state whose launch decided `flags`.
fn state_with(flags: FlagStore) -> crate::scratch::Scratch<std::sync::Arc<AppState>> {
    crate::offer::testing::state(crate::offer::testing::NOWHERE, flags)
}

#[test]
fn the_switch_is_declared_as_a_rollout_named_video_sources() {
    assert_eq!(VIDEO_SOURCES.name, "video_sources");
    assert_eq!(VIDEO_SOURCES.kind, FlagKind::Rollout);
    assert!(
        DECLARED.contains(&VIDEO_SOURCES),
        "the switch is not among the declared flags"
    );
}

#[test]
fn with_no_flags_file_the_mode_is_the_released_path() {
    assert_eq!(mode(&resolve(DECLARED, None)), Mode::Legacy);
}

#[test]
fn a_file_that_says_nothing_of_the_switch_leaves_the_released_path() {
    assert_eq!(mode(&flags_from(br#"{"flags":{}}"#)), Mode::Legacy);
    assert_eq!(
        mode(&flags_from(br#"{"flags":{"hero_airing_first":true}}"#)),
        Mode::Legacy
    );
}

#[test]
fn a_file_that_turns_the_switch_off_leaves_the_released_path() {
    assert_eq!(
        mode(&flags_from(br#"{"flags":{"video_sources":false}}"#)),
        Mode::Legacy
    );
}

#[test]
fn a_file_that_turns_the_switch_on_gives_the_video_sources() {
    let on = mode(&flags_from(br#"{"flags":{"video_sources":true}}"#));
    assert!(matches!(on, Mode::Sources(_)), "{on:?}");
}

#[test]
fn a_value_that_is_not_true_never_turns_the_switch_on() {
    for raw in [r#""true""#, "1", "null", "[true]", r#"{"on":true}"#] {
        let body = format!(r#"{{"flags":{{"video_sources":{raw}}}}}"#);
        assert_eq!(mode(&flags_from(body.as_bytes())), Mode::Legacy, "{raw}");
    }
}

#[tokio::test]
async fn a_launch_decided_with_the_switch_off_runs_the_released_path() {
    let state = state_with(decided(false));
    assert_eq!(of(&state).await, Mode::Legacy);
}

#[tokio::test]
async fn a_launch_at_its_defaults_runs_the_released_path() {
    let state = state_with(FlagStore::fixed(DECLARED));
    assert_eq!(of(&state).await, Mode::Legacy);
}

#[tokio::test]
async fn a_launch_decided_with_the_switch_on_runs_the_video_sources() {
    let state = state_with(decided(true));
    assert!(matches!(of(&state).await, Mode::Sources(_)));
    // The test helper every other module's tests take their proof
    // from answers the same thing.
    let _proof: SourcesOn = on_in(&state).await;
}

#[tokio::test]
async fn a_launch_not_decided_yet_is_waited_on_and_then_read() {
    // The mode is one per launch: a request that arrives before the
    // flags are decided does not run the released path and leave the
    // next one to run the sources.
    let flags = FlagStore::pending(DECLARED);
    let state = state_with(flags.clone());
    let asking = tokio::spawn({
        let state = std::sync::Arc::clone(&state);
        async move { of(&state).await }
    });
    tokio::task::yield_now().await;
    assert!(
        !asking.is_finished(),
        "the mode was read before the launch decided its flags"
    );
    let doc = parse_document(br#"{"flags":{"video_sources":true}}"#);
    assert!(flags.settle(doc.as_ref(), Origin::File));
    assert!(matches!(asking.await.expect("joined"), Mode::Sources(_)));
}

#[tokio::test(start_paused = true)]
async fn a_launch_that_never_decides_runs_the_released_path_and_stays_there() {
    let flags = FlagStore::pending(DECLARED);
    let state = state_with(flags.clone());
    let started = tokio::time::Instant::now();
    assert_eq!(of(&state).await, Mode::Legacy);
    assert_eq!(started.elapsed(), SETTLE_LIMIT);
    // A file arriving after that changes nothing for this launch.
    let late = parse_document(br#"{"flags":{"video_sources":true}}"#);
    assert!(!flags.settle(late.as_ref(), Origin::File));
    assert_eq!(of(&state).await, Mode::Legacy);
}
