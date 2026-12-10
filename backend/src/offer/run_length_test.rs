//! The length check of the file a play is served (section 4.5 steps 1
//! to 6), with Kitsu's length at 24 minutes.

use std::sync::{Arc, Mutex};

use super::fake::{ask, asked, log, pool, serve, show, Answer, Fake, Log, PLAY};
use super::*;
use crate::sources::counts::{self, LengthCounts};
use crate::sources::notes;
use crate::sources::registry::ORDER;
use crate::sources::SourceError;

const NEAR: f64 = 24.6 * 60.0;
/// Gintama 1's file, on both sites.
const GINTAMA: f64 = 47.8 * 60.0;
/// Calamity 1, as one of the two sites served it.
const CALAMITY: f64 = 85.0 * 60.0;

fn spot_of(id: SourceId) -> notes::Spot {
    notes::Spot {
        source: id,
        kitsu_id: "7".into(),
        audio: crate::sources::Audio::Sub,
        at: String::new(),
        episode: 1,
    }
}

fn seats(log: &Arc<Mutex<Log>>, answers: [Answer; 3]) -> Vec<Seat> {
    ORDER
        .iter()
        .zip(answers)
        .map(|(id, answer)| Fake::new(*id, answer, log).seat())
        .collect()
}

async fn play_on(pool: &SqlitePool, seats: &[Seat], show: &ShowQuery) -> Played {
    let ask = ask("1");
    let asked = Asked {
        show,
        ask: &ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    run(pool, seats, &asked, &mut |_| {}).await.expect("served")
}

async fn play(pool: &SqlitePool, seats: &[Seat]) -> Played {
    play_on(pool, seats, &show()).await
}

fn measured(log: &Arc<Mutex<Log>>) -> Vec<SourceId> {
    log.lock().expect("the log").measured.clone()
}

fn bad(pool: &SqlitePool, id: SourceId) -> bool {
    notes::read(pool, &spot_of(id)).bad(crate::sources::facts::now())
}

#[tokio::test]
async fn with_no_kitsu_length_the_first_file_plays_unchecked() {
    let (pool, log) = (pool(), log());
    let show = ShowQuery {
        episodes: Vec::new(),
        ..show()
    };
    let seats = seats(
        &log,
        [serve(Some(CALAMITY)), serve(Some(NEAR)), serve(None)],
    );
    let played = play_on(&pool, &seats, &show).await;
    assert_eq!(played.source, ORDER[0]);
    assert!(measured(&log).is_empty(), "nothing is measured");
    assert_eq!(counts::kept(&pool, ORDER[0]).no_kitsu_length, 1);
}

#[tokio::test]
async fn a_file_near_kitsus_length_plays_and_nobody_else_is_asked() {
    let (pool, log) = (pool(), log());
    let seats = seats(&log, [serve(Some(NEAR)), serve(Some(NEAR)), serve(None)]);
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[0]);
    assert_eq!(asked(&log), vec![ORDER[0]]);
    assert_eq!(counts::kept(&pool, ORDER[0]).near, 1);
    assert_eq!(
        notes::read(&pool, &spot_of(ORDER[0])).length_secs,
        Some(1_476)
    );
}

#[tokio::test]
async fn a_file_near_kitsus_length_is_played_as_holding_its_episode_alone() {
    let (pool, log) = (pool(), log());
    let seats = seats(&log, [serve(Some(NEAR)), serve(None), serve(None)]);
    assert!(play(&pool, &seats).await.alone);
}

#[tokio::test]
async fn a_far_file_or_one_never_checked_is_not_said_to_hold_its_episode_alone() {
    let (pool, log) = (pool(), log());
    let far = seats(
        &log,
        [
            serve(Some(GINTAMA)),
            serve(Some(GINTAMA + 1.0)),
            serve(None),
        ],
    );
    assert!(!play(&pool, &far).await.alone);
    let (unread, log) = (super::fake::pool(), super::fake::log());
    let show = ShowQuery {
        episodes: Vec::new(),
        ..show()
    };
    let unchecked = seats(&log, [serve(Some(NEAR)), serve(None), serve(None)]);
    assert!(!play_on(&unread, &unchecked, &show).await.alone);
}

#[tokio::test]
async fn a_length_noted_before_is_not_measured_again() {
    let (pool, log) = (pool(), log());
    notes::note_length(&pool, &spot_of(ORDER[0]), NEAR);
    let seats = seats(&log, [serve(Some(CALAMITY)), serve(None), serve(None)]);
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[0]);
    assert!(measured(&log).is_empty());
}

#[tokio::test]
async fn a_far_file_the_next_source_matches_is_the_real_episode() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [
            serve(Some(GINTAMA)),
            serve(Some(GINTAMA + 1.0)),
            serve(None),
        ],
    );
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[0]);
    assert_eq!(asked(&log), vec![ORDER[0], ORDER[1]]);
    assert!(!bad(&pool, ORDER[0]));
    assert_eq!(counts::kept(&pool, ORDER[0]).far_confirmed, 1);
}

#[tokio::test]
async fn a_far_file_loses_to_a_near_one_and_is_noted_as_the_wrong_file() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [serve(Some(CALAMITY)), serve(Some(NEAR)), serve(None)],
    );
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[1]);
    assert!(bad(&pool, ORDER[0]));
    assert!(!bad(&pool, ORDER[1]));
    assert_eq!(counts::kept(&pool, ORDER[0]).far_lost, 1);
    // Measured near Kitsu's length, the file that won holds its episode
    // alone, as the first one would have.
    assert!(played.alone);
}

#[tokio::test]
async fn the_wrong_file_is_not_asked_for_again() {
    let (pool, log) = (pool(), log());
    let seats_now = seats(
        &log,
        [serve(Some(CALAMITY)), serve(Some(NEAR)), serve(None)],
    );
    play(&pool, &seats_now).await;
    let again = super::fake::log();
    let seats_later = seats(
        &again,
        [serve(Some(CALAMITY)), serve(Some(NEAR)), serve(None)],
    );
    let played = play(&pool, &seats_later).await;
    assert_eq!(played.source, ORDER[1]);
    assert_eq!(asked(&again), vec![ORDER[1]]);
}

#[tokio::test]
async fn two_far_files_that_differ_send_the_check_on_down_the_list() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [
            serve(Some(CALAMITY)),
            serve(Some(GINTAMA)),
            serve(Some(NEAR)),
        ],
    );
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[2]);
    assert!(bad(&pool, ORDER[0]));
}

#[tokio::test]
async fn a_far_file_with_nobody_left_plays_unnoted_and_is_counted() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [
            serve(Some(CALAMITY)),
            Answer::Fail(SourceError::NoSuchEpisode),
            Answer::Fail(SourceError::NoSuchEpisode),
        ],
    );
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[0]);
    assert!(!bad(&pool, ORDER[0]));
    assert_eq!(
        counts::kept(&pool, ORDER[0]),
        LengthCounts {
            far_alone: 1,
            ..LengthCounts::default()
        }
    );
}

#[tokio::test]
async fn the_next_sources_noted_length_answers_without_asking_it() {
    let (pool, log) = (pool(), log());
    notes::note_length(&pool, &spot_of(ORDER[1]), GINTAMA);
    let seats = seats(
        &log,
        [serve(Some(GINTAMA)), serve(Some(GINTAMA)), serve(None)],
    );
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[0]);
    assert_eq!(asked(&log), vec![ORDER[0]]);
}

#[tokio::test]
async fn a_next_source_noted_far_and_different_is_passed_over() {
    let (pool, log) = (pool(), log());
    notes::note_length(&pool, &spot_of(ORDER[1]), GINTAMA);
    let seats = seats(
        &log,
        [
            serve(Some(CALAMITY)),
            serve(Some(GINTAMA)),
            serve(Some(NEAR)),
        ],
    );
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[2]);
    assert_eq!(asked(&log), vec![ORDER[0], ORDER[2]]);
}

#[tokio::test]
async fn a_file_that_cannot_be_measured_gives_way_to_a_near_one_unnoted() {
    let (pool, log) = (pool(), log());
    let seats = seats(&log, [serve(None), serve(Some(NEAR)), serve(None)]);
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[1]);
    assert!(
        !bad(&pool, ORDER[0]),
        "a file not measured is not known wrong"
    );
}

#[tokio::test]
async fn a_file_that_cannot_be_measured_with_nobody_near_plays() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [
            serve(None),
            Answer::Fail(SourceError::NoSuchEpisode),
            serve(None),
        ],
    );
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[0]);
}

#[tokio::test]
async fn a_named_copy_is_not_checked_against_the_numbered_episodes_length() {
    let (pool, log) = (pool(), log());
    // The source names the copy it served: a file it names no copy
    // for is the numbered one.
    let seats = vec![Fake::new(
        ORDER[2],
        Answer::InCopy("uncensored", Box::new(serve(Some(CALAMITY)))),
        &log,
    )
    .seat()];
    let named = EpisodeAsk {
        version: Some("uncensored".into()),
        ..ask("1")
    };
    let show = show();
    let asked = Asked {
        show: &show,
        ask: &named,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    let played = run(&pool, &seats, &asked, &mut |_| {})
        .await
        .expect("served");
    assert_eq!(played.which, Which::AsAsked);
    assert!(measured(&log).is_empty());
}
