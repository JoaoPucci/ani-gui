//! A dub play's walk on an install whose self-check keeps a record
//! (section 5.4): which plays it counts, which it samples, and a source
//! it caught judged as checked.

use std::path::Path;
use std::sync::{Arc, Mutex};

use super::fake::{log, pool, show, Answer, Fake, Log, PLAY};
use super::*;
use crate::sources::dub::install::{self, Record, Watched};
use crate::sources::dub::testing::Files;
use crate::sources::dub::StreamFiles;
use crate::sources::{Audio, EpisodeAsk};

const COPIED_SUB: &str = include_str!("../../../tests/fixtures/hls/dub/copied_sub_dub.m3u8");
const THREE_TRACKS: &str = include_str!("../../../tests/fixtures/hls/dub/three_tracks.m3u8");

/// The first source in the registry's order, whose dub is trusted; the
/// one after it is checked.
fn trusted() -> SourceId {
    crate::sources::registry::ORDER[0]
}
fn checked() -> SourceId {
    crate::sources::registry::ORDER[1]
}

fn seats(log: &Arc<Mutex<Log>>, files: Files, answers: [Answer; 3]) -> Vec<Seat> {
    let files = Arc::new(files) as Arc<dyn StreamFiles>;
    crate::sources::registry::ORDER
        .iter()
        .zip(answers)
        .map(|(id, answer)| Fake::new(*id, answer, log).files(Arc::clone(&files)).seat())
        .collect()
}

fn serves() -> Answer {
    super::fake::serve(None)
}

fn none() -> Answer {
    Answer::Fail(SourceError::NoSuchEpisode)
}

fn dub_ask() -> EpisodeAsk {
    EpisodeAsk {
        audio: Audio::Dub,
        ..super::fake::ask("1")
    }
}

async fn play(
    pool: &SqlitePool,
    seats: &[Seat],
    ask: &EpisodeAsk,
    install: &Path,
) -> Result<(Played, Option<crate::sources::dub::Sample>), Unserved> {
    let show = show();
    let asked = Asked {
        show: &show,
        ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    run_sampling(pool, seats, &asked, Since::now(), &mut |_| {}, install).await
}

/// An install whose record gives `id` the offset `offset` and, when
/// `caught`, a hit that put it under the full check.
fn install_with(dir: &Path, id: SourceId, offset: u64, caught: bool) {
    let mut record = Record::default();
    record.sources.insert(
        id.label().to_string(),
        Watched {
            offset: Some(offset),
            full_check_since: caught.then_some(1),
            ..Watched::default()
        },
    );
    std::fs::write(
        install::path_in(dir),
        serde_json::to_vec(&record).expect("record"),
    )
    .expect("seed the record");
}

fn watched(dir: &Path, id: SourceId) -> Watched {
    install::read(dir)
        .sources
        .get(id.label())
        .cloned()
        .unwrap_or_default()
}

fn audios(log: &Arc<Mutex<Log>>) -> Vec<(SourceId, Audio)> {
    log.lock()
        .expect("the log")
        .asked
        .iter()
        .map(|(id, ask)| (*id, ask.audio))
        .collect()
}

#[tokio::test]
async fn a_first_silent_dub_from_a_trusted_source_is_handed_back_and_counts_nothing_yet() {
    // Counted only once a player is served its session
    // (`commands::play_sources_dub_check`): a play warmed or prepared
    // ahead that nobody watches moves no count.
    let (pool, log, dir) = (pool(), log(), tempfile::tempdir().expect("dir"));
    let seats = seats(
        &log,
        Files::default().copied(trusted(), COPIED_SUB),
        [serves(), none(), none()],
    );
    let (played, sample) = play(&pool, &seats, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert_eq!(played.source, trusted());
    let sample = sample.expect("a first unchecked play");
    assert_eq!(sample.source.descriptor().id, trusted());
    assert_eq!(sample.served, played.served);
    assert_eq!(sample.ask.audio, Audio::Dub);
    assert_eq!(sample.ask.episode, "1");
    assert_eq!(sample.show.kitsu_id, "7");
    assert!(sample.spot.is_some(), "where the source keeps its notes");
    assert!(
        audios(&log).iter().all(|(_, audio)| *audio == Audio::Dub),
        "nothing checked during the play"
    );
    assert!(
        !install::path_in(dir.path()).exists(),
        "nothing counted, nothing drawn"
    );
}

#[tokio::test]
async fn a_file_played_unchecked_is_handed_back_until_a_watched_play_counts_it() {
    // A play warmed or prepared ahead keeps the file unchecked without
    // anyone watching it: the next play of the file, the one watched,
    // is still its first counted.
    let (pool, log, dir) = (pool(), log(), tempfile::tempdir().expect("dir"));
    install_with(dir.path(), trusted(), 19, false);
    let seats = seats(
        &log,
        Files::default().copied(trusted(), COPIED_SUB),
        [serves(), none(), none()],
    );
    let (_, sample) = play(&pool, &seats, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert!(sample.is_some());
    // Kept unchecked by the first play, which nobody watched.
    let (_, sample) = play(&pool, &seats, &dub_ask(), dir.path())
        .await
        .expect("served");
    let sample = sample.expect("not counted yet: handed back again");
    assert!(sample.first_counted(&pool), "its watched play counts it");
    assert!(!sample.first_counted(&pool), "once");
    let (_, sample) = play(&pool, &seats, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert!(sample.is_none(), "counted: never handed back again");
    assert_eq!(
        watched(dir.path(), trusted()),
        Watched {
            offset: Some(19),
            ..Watched::default()
        }
    );
}

#[tokio::test]
async fn a_sub_play_a_declared_dub_and_a_checked_sources_dub_are_never_handed_back() {
    let dir = tempfile::tempdir().expect("dir");
    install_with(dir.path(), trusted(), 0, false);
    // A sub play.
    let (pool, log) = (super::fake::pool(), super::fake::log());
    let seats_sub = seats(
        &log,
        Files::default().copied(trusted(), COPIED_SUB),
        [serves(), none(), none()],
    );
    let (_, sample) = play(&pool, &seats_sub, &super::fake::ask("1"), dir.path())
        .await
        .expect("served");
    assert!(sample.is_none());
    // A dub declaring its tracks.
    let (pool, log) = (super::fake::pool(), super::fake::log());
    let declared = seats(
        &log,
        Files::default().master(trusted(), THREE_TRACKS),
        [serves(), none(), none()],
    );
    let (_, sample) = play(&pool, &declared, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert!(sample.is_none());
    // A checked source's silent dub, real by its layout: the trusted
    // source has nothing.
    let (pool, log) = (super::fake::pool(), super::fake::log());
    let real = seats(
        &log,
        Files::default().master(checked(), COPIED_SUB),
        [none(), serves(), none()],
    );
    let (played, sample) = play(&pool, &real, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert_eq!(played.source, checked());
    assert!(sample.is_none());
    assert_eq!(watched(dir.path(), trusted()).seen, 0);
    assert_eq!(watched(dir.path(), checked()).seen, 0);
}

#[tokio::test]
async fn a_first_unchecked_file_the_length_check_passes_over_is_not_handed_back() {
    // The trusted source's silent dub is far from Kitsu's length; the
    // checked source's, declaring its tracks, is near it and plays.
    let (pool, log, dir) = (pool(), log(), tempfile::tempdir().expect("dir"));
    install_with(dir.path(), trusted(), 0, false);
    let far = super::fake::serve(Some(85.0 * 60.0));
    let near = super::fake::serve(Some(24.5 * 60.0));
    let seats = seats(
        &log,
        Files::default()
            .copied(trusted(), COPIED_SUB)
            .master(checked(), THREE_TRACKS),
        [far, near, none()],
    );
    let (played, sample) = play(&pool, &seats, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert_eq!(played.source, checked());
    assert!(sample.is_none());
    assert_eq!(watched(dir.path(), trusted()).seen, 0);
}

#[tokio::test]
async fn a_trusted_source_the_self_check_caught_has_its_silent_dubs_checked_in_the_play() {
    let (pool, log, dir) = (pool(), log(), tempfile::tempdir().expect("dir"));
    install_with(dir.path(), trusted(), 0, true);
    let seats = seats(
        &log,
        Files::default()
            .copied(trusted(), COPIED_SUB)
            .master(checked(), THREE_TRACKS),
        [serves(), serves(), none()],
    );
    let (played, sample) = play(&pool, &seats, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert_eq!(
        played.source,
        checked(),
        "the caught source's fake passed over"
    );
    assert!(sample.is_none());
    assert!(
        audios(&log).contains(&(trusted(), Audio::Sub)),
        "its sub asked to compare"
    );
    assert_eq!(watched(dir.path(), trusted()).seen, 0, "nothing counted");
}

#[tokio::test]
async fn a_download_or_hand_off_has_a_caught_sources_silent_dubs_checked() {
    // Read from the same record as the player's play, sampling nothing.
    let (pool, log, dir) = (pool(), log(), tempfile::tempdir().expect("dir"));
    install_with(dir.path(), trusted(), 0, true);
    let seats = seats(
        &log,
        Files::default()
            .copied(trusted(), COPIED_SUB)
            .master(checked(), THREE_TRACKS),
        [serves(), serves(), none()],
    );
    let show = show();
    let ask = dub_ask();
    let asked = Asked {
        show: &show,
        ask: &ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    let played = run_reading(&pool, &seats, &asked, Since::now(), &mut |_| {}, dir.path())
        .await
        .expect("served");
    assert_eq!(played.source, checked(), "the caught source passed over");
    assert!(
        audios(&log).contains(&(trusted(), Audio::Sub)),
        "its sub asked to compare"
    );
    assert_eq!(watched(dir.path(), trusted()).seen, 0, "nothing counted");
}

#[tokio::test]
async fn a_download_or_hand_off_counts_nothing_and_hands_nothing_back() {
    let (pool, log, dir) = (pool(), log(), tempfile::tempdir().expect("dir"));
    install_with(dir.path(), trusted(), 0, false);
    let seats = seats(
        &log,
        Files::default().copied(trusted(), COPIED_SUB),
        [serves(), none(), none()],
    );
    let show = show();
    let ask = dub_ask();
    let asked = Asked {
        show: &show,
        ask: &ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    let played = run_reading(&pool, &seats, &asked, Since::now(), &mut |_| {}, dir.path())
        .await
        .expect("served");
    assert_eq!(played.source, trusted(), "trusted, as declared");
    assert_eq!(watched(dir.path(), trusted()).seen, 0, "nothing counted");
    // The player's play of the same file is still its first.
    let (_, sample) = play(&pool, &seats, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert!(sample.is_some());
}

#[tokio::test]
async fn a_play_with_no_install_counts_nothing_and_writes_no_record() {
    // A download and a hand-off resolve with no record: what the
    // sources answer is unchanged, and no record is written.
    let (pool, log, dir) = (pool(), log(), tempfile::tempdir().expect("dir"));
    let seats = seats(
        &log,
        Files::default().copied(trusted(), COPIED_SUB),
        [serves(), none(), none()],
    );
    let show = show();
    let ask = dub_ask();
    let asked = Asked {
        show: &show,
        ask: &ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    let played = run(&pool, &seats, &asked, &mut |_| {})
        .await
        .expect("served");
    assert_eq!(played.source, trusted());
    assert!(!install::path_in(dir.path()).exists());
}
