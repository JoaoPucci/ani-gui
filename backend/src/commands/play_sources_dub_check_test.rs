//! The dub self-check of a play: counted, and checked when the sampler
//! takes it, only once the player has been served the play's own
//! session; run behind the viewer, kept in the install's record, and
//! told to the page by the session.

use std::sync::{Arc, Mutex};

use super::book::Book;
use super::*;
use crate::commands::session::{create_session_with_kind, CreateSessionArgs};
use crate::offer::run::fake::{self, Fake, Log};
use crate::proxy::MediaKind;
use crate::sources::dub::install::{self, Found};
use crate::sources::dub::testing::Files;
use crate::sources::{Audio, EpisodeAsk, Served, Source, SourceId};

const COPIED_SUB: &str = include_str!("../../../tests/fixtures/hls/dub/copied_sub_dub.m3u8");

fn trusted() -> SourceId {
    crate::sources::registry::ORDER[0]
}

/// A sample of the trusted source's episode 1, its file the sub's
/// (`files` serves it), the source logging what it was asked.
fn sample_with(files: Files, log: &Arc<Mutex<Log>>) -> Sample {
    let source = Fake::new(trusted(), fake::serve(None), log).files(Arc::new(files));
    let show = fake::show();
    let spot = source.spot(&show, Audio::Dub, 1);
    Sample {
        source: Arc::new(source),
        show,
        ask: EpisodeAsk {
            audio: Audio::Dub,
            ..fake::ask("1")
        },
        spot,
        served: Served::stood_in(fake::url_of(trusted(), "1"), None, Vec::new()),
        site: crate::sources::SiteAccess::Open,
    }
}

fn caught_sample(log: &Arc<Mutex<Log>>) -> Sample {
    sample_with(Files::default().copied(trusted(), COPIED_SUB), log)
}

fn session_on(state: &AppState) -> CreateSessionResponse {
    create_session_with_kind(
        state,
        &CreateSessionArgs {
            upstream_url: fake::url_of(trusted(), "1"),
            referer: String::new(),
            subtitles: Vec::new(),
            audio: None,
            origin: None,
        },
        MediaKind::Hls,
    )
    .expect("a session")
}

fn id_of(answer: &CreateSessionResponse) -> SessionId {
    SessionId::parse(&answer.session_id).expect("a session id")
}

fn subs_asked(log: &Arc<Mutex<Log>>) -> usize {
    log.lock()
        .expect("the log")
        .asked
        .iter()
        .filter(|(_, ask)| ask.audio == Audio::Sub)
        .count()
}

/// The install's record giving the trusted source `offset`: with 0 the
/// next play counted is sampled, with 1 it is not.
fn install_at(state: &AppState, offset: u64) {
    let mut record = install::Record::default();
    record.sources.insert(
        trusted().label().to_string(),
        install::Watched {
            offset: Some(offset),
            ..install::Watched::default()
        },
    );
    std::fs::create_dir_all(&state.state_dir).expect("state dir");
    std::fs::write(
        install::path_in(&state.state_dir),
        serde_json::to_vec(&record).expect("record"),
    )
    .expect("seed the record");
}

fn watched(state: &AppState) -> install::Watched {
    install::read(&state.state_dir)
        .sources
        .get(trusted().label())
        .cloned()
        .unwrap_or_default()
}

#[tokio::test(start_paused = true)]
async fn a_sampled_play_is_checked_once_its_player_is_served_and_a_caught_dub_is_told() {
    let state = crate::offer::testing::state_switched(crate::offer::testing::NOWHERE, true);
    install_at(&state, 0);
    let log = fake::log();
    let answer = told_sampled(&state, session_on(&state), Some(caught_sample(&log)));
    assert!(answer.dub_check, "the page is told a check runs");
    let session = id_of(&answer);
    assert_eq!(
        told(&state, &session, Duration::ZERO).await,
        DubCheckState::Checking
    );
    // Nothing is asked before the player is served the session's
    // media, however long that takes.
    tokio::time::sleep(START_WAIT / 2).await;
    assert_eq!(subs_asked(&log), 0);
    assert_eq!(
        told(&state, &session, Duration::ZERO).await,
        DubCheckState::Checking
    );
    state.sessions.note_media_fetch_of(session);
    assert_eq!(
        told(&state, &session, ANSWER_WAIT).await,
        DubCheckState::Caught,
        "the sub served as the dub"
    );
    assert_eq!(subs_asked(&log), 1, "the source's sub, once");
    let kept = watched(&state);
    assert_eq!((kept.seen, kept.sampled), (1, 1), "counted once served");
    assert_eq!(kept.hits.len(), 1, "{kept:?}");
    assert_eq!(kept.hits[0].kitsu_id, "7");
    assert_eq!(kept.hits[0].title, "A Show");
    assert_eq!(kept.hits[0].episode, "1");
    assert!(
        install::under_full_check(&state.state_dir, trusted()).is_some(),
        "the source is checked from now on"
    );
    assert_eq!(
        told(&state, &session, Duration::ZERO).await,
        DubCheckState::Caught,
        "told again"
    );
}

#[tokio::test(start_paused = true)]
async fn the_check_waits_past_the_first_media_before_asking_anything() {
    let state = crate::offer::testing::state_switched(crate::offer::testing::NOWHERE, true);
    install_at(&state, 0);
    let log = fake::log();
    let answer = told_sampled(&state, session_on(&state), Some(caught_sample(&log)));
    state.sessions.note_media_fetch_of(id_of(&answer));
    tokio::time::sleep(SETTLE / 2).await;
    assert_eq!(subs_asked(&log), 0, "not while the player starts");
    assert_eq!(
        told(&state, &id_of(&answer), ANSWER_WAIT).await,
        DubCheckState::Caught
    );
}

#[tokio::test(start_paused = true)]
async fn a_check_that_cannot_say_tells_nothing_and_is_counted() {
    let state = crate::offer::testing::state_switched(crate::offer::testing::NOWHERE, true);
    install_at(&state, 0);
    let log = fake::log();
    // The master alone: the segments cannot be read.
    let sample = sample_with(Files::default().master(trusted(), COPIED_SUB), &log);
    let answer = told_sampled(&state, session_on(&state), Some(sample));
    state.sessions.note_media_fetch_of(id_of(&answer));
    assert_eq!(
        told(&state, &id_of(&answer), ANSWER_WAIT).await,
        DubCheckState::Clean
    );
    let kept = watched(&state);
    assert_eq!((kept.unknown, kept.hits.len()), (1, 0));
    assert_eq!(install::under_full_check(&state.state_dir, trusted()), None);
}

#[tokio::test(start_paused = true)]
async fn another_sessions_media_is_not_this_play_starting() {
    let state = crate::offer::testing::state_switched(crate::offer::testing::NOWHERE, true);
    install_at(&state, 0);
    let log = fake::log();
    // The next episode, prepared while the episode before plays.
    let playing = session_on(&state);
    let answer = told_sampled(&state, session_on(&state), Some(caught_sample(&log)));
    for _ in 0..8 {
        state.sessions.note_media_fetch_of(id_of(&playing));
        tokio::time::sleep(SETTLE).await;
    }
    assert_eq!(
        told(&state, &id_of(&answer), Duration::ZERO).await,
        DubCheckState::Checking
    );
    assert_eq!(subs_asked(&log), 0, "nothing asked");
    // Next: the player starts on it.
    state.sessions.note_media_fetch_of(id_of(&answer));
    assert_eq!(
        told(&state, &id_of(&answer), ANSWER_WAIT).await,
        DubCheckState::Caught
    );
}

#[tokio::test(start_paused = true)]
async fn a_session_no_player_starts_on_is_never_checked() {
    let state = crate::offer::testing::state_switched(crate::offer::testing::NOWHERE, true);
    let log = fake::log();
    let answer = told_sampled(&state, session_on(&state), Some(caught_sample(&log)));
    assert_eq!(
        told(&state, &id_of(&answer), START_WAIT + LOOK_AGAIN).await,
        DubCheckState::Clean,
        "nothing to tell"
    );
    assert_eq!(subs_asked(&log), 0, "nothing asked");
    assert!(
        !install::path_in(&state.state_dir).exists(),
        "a play nobody watched moves no count and draws no offset"
    );
}

#[tokio::test(start_paused = true)]
async fn a_session_that_ends_unplayed_drops_its_check() {
    let state = crate::offer::testing::state_switched(crate::offer::testing::NOWHERE, true);
    let log = fake::log();
    let answer = told_sampled(&state, session_on(&state), Some(caught_sample(&log)));
    state.sessions.remove(&id_of(&answer));
    let asked = tokio::time::Instant::now();
    assert_eq!(
        told(&state, &id_of(&answer), START_WAIT).await,
        DubCheckState::Clean
    );
    assert!(asked.elapsed() <= LOOK_AGAIN, "noticed at the next look");
    assert_eq!(subs_asked(&log), 0, "nothing asked");
    assert!(
        !install::path_in(&state.state_dir).exists(),
        "nothing counted"
    );
}

#[tokio::test(start_paused = true)]
async fn a_watched_play_off_its_turn_is_counted_and_tells_nothing() {
    let state = crate::offer::testing::state_switched(crate::offer::testing::NOWHERE, true);
    install_at(&state, 1);
    let log = fake::log();
    let answer = told_sampled(&state, session_on(&state), Some(caught_sample(&log)));
    assert!(answer.dub_check, "a check may run");
    state.sessions.note_media_fetch_of(id_of(&answer));
    assert_eq!(
        told(&state, &id_of(&answer), ANSWER_WAIT).await,
        DubCheckState::Clean
    );
    assert_eq!(subs_asked(&log), 0, "nothing asked");
    let kept = watched(&state);
    assert_eq!((kept.seen, kept.sampled), (1, 0));
}

#[tokio::test(start_paused = true)]
async fn a_file_is_counted_on_its_first_watched_play_alone() {
    // Two plays of one file, both watched: the second is no first play.
    let state = crate::offer::testing::state_switched(crate::offer::testing::NOWHERE, true);
    install_at(&state, 1);
    let log = fake::log();
    for _ in 0..2 {
        let answer = told_sampled(&state, session_on(&state), Some(caught_sample(&log)));
        state.sessions.note_media_fetch_of(id_of(&answer));
        assert_eq!(
            told(&state, &id_of(&answer), ANSWER_WAIT).await,
            DubCheckState::Clean
        );
    }
    assert_eq!(watched(&state).seen, 1, "counted once");
    assert_eq!(subs_asked(&log), 0, "nothing asked");
}

#[tokio::test(start_paused = true)]
async fn a_count_the_record_could_not_keep_leaves_the_file_to_be_counted_again() {
    let state = crate::offer::testing::state_switched(crate::offer::testing::NOWHERE, true);
    install_at(&state, 1);
    // A directory where the record's new copy is written first: the
    // record reads, and cannot be written, on Linux and Windows alike.
    let in_the_way = install::path_in(&state.state_dir).with_extension("json.tmp");
    std::fs::create_dir(&in_the_way).expect("in the way");
    let log = fake::log();
    let answer = told_sampled(&state, session_on(&state), Some(caught_sample(&log)));
    state.sessions.note_media_fetch_of(id_of(&answer));
    assert_eq!(
        told(&state, &id_of(&answer), ANSWER_WAIT).await,
        DubCheckState::Clean
    );
    assert_eq!(watched(&state).seen, 0, "not kept");
    std::fs::remove_dir(&in_the_way).expect("out of the way");
    let answer = told_sampled(&state, session_on(&state), Some(caught_sample(&log)));
    state.sessions.note_media_fetch_of(id_of(&answer));
    assert_eq!(
        told(&state, &id_of(&answer), ANSWER_WAIT).await,
        DubCheckState::Clean
    );
    assert_eq!(watched(&state).seen, 1, "the file counted on its next play");
}

#[tokio::test(start_paused = true)]
async fn a_play_whose_source_was_caught_since_it_was_answered_is_checked_and_not_counted() {
    // The play let its file through on the source's trust; a hit on
    // the source landed before its player started. The file is checked
    // in full, whatever the sampler would say, and the play counts for
    // nothing: the source is under the full check now.
    let state = crate::offer::testing::state_switched(crate::offer::testing::NOWHERE, true);
    install_at(&state, 1);
    let log = fake::log();
    let answer = told_sampled(&state, session_on(&state), Some(caught_sample(&log)));
    let mut record = install::read(&state.state_dir);
    record
        .sources
        .get_mut(trusted().label())
        .expect("the source's entry")
        .full_check_since = Some(5);
    std::fs::write(
        install::path_in(&state.state_dir),
        serde_json::to_vec(&record).expect("record"),
    )
    .expect("caught meanwhile");
    state.sessions.note_media_fetch_of(id_of(&answer));
    assert_eq!(
        told(&state, &id_of(&answer), ANSWER_WAIT).await,
        DubCheckState::Caught
    );
    assert_eq!(subs_asked(&log), 1, "its sub asked to compare");
    let kept = watched(&state);
    assert_eq!((kept.seen, kept.sampled), (0, 0), "not counted");
    assert_eq!(kept.full_check_since, Some(5));
    assert!(kept.hits.is_empty(), "not added to the record");
    assert_eq!(
        crate::sources::dub::kept::read(
            &state.cache_pool,
            &crate::sources::dub::kept::FileKey {
                source: trusted(),
                kitsu_id: "7",
                episode: "1",
                file: &fake::url_of(trusted(), "1"),
            },
        ),
        Some(crate::sources::dub::kept::Kept::SameAsSub),
        "noted on the file"
    );
}

#[tokio::test(start_paused = true)]
async fn a_play_whose_record_stopped_parsing_since_it_was_answered_is_counted_into_the_recheck() {
    // The record set aside by the check's read rechecks the source: the
    // play is counted and checked, and a hit ends the recheck with the
    // source under the full check for good.
    let state = crate::offer::testing::state_switched(crate::offer::testing::NOWHERE, true);
    install_at(&state, 0);
    let log = fake::log();
    let answer = told_sampled(&state, session_on(&state), Some(caught_sample(&log)));
    std::fs::write(install::path_in(&state.state_dir), b"{ not json").expect("broken");
    state.sessions.note_media_fetch_of(id_of(&answer));
    assert_eq!(
        told(&state, &id_of(&answer), ANSWER_WAIT).await,
        DubCheckState::Caught
    );
    let kept = watched(&state);
    assert_eq!((kept.seen, kept.sampled), (1, 1), "counted and checked");
    assert_eq!(kept.rechecking, None, "the hit ends the recheck");
    assert!(kept
        .full_check_since
        .is_some_and(|since| since != install::UNREADABLE_SINCE));
    assert!(install::path_in(&state.state_dir)
        .with_extension("json.bad")
        .exists());
}

#[tokio::test]
async fn a_play_not_sampled_runs_no_check_and_tells_nothing() {
    let state = crate::offer::testing::state_switched(crate::offer::testing::NOWHERE, true);
    let answer = told_sampled(&state, session_on(&state), None);
    assert!(!answer.dub_check);
    assert_eq!(
        told(&state, &id_of(&answer), Duration::ZERO).await,
        DubCheckState::Clean
    );
    assert!(!install::path_in(&state.state_dir).exists());
}

#[tokio::test]
async fn an_unknown_session_has_nothing_to_tell_at_once() {
    let state = crate::offer::testing::state_switched(crate::offer::testing::NOWHERE, true);
    let started = tokio::time::Instant::now();
    assert_eq!(
        told(&state, &SessionId::new(), ANSWER_WAIT).await,
        DubCheckState::Clean
    );
    assert!(started.elapsed() < ANSWER_WAIT, "no wait");
}

#[test]
fn the_oldest_sessions_are_forgotten_past_the_kept_count() {
    let mut book = Book::default();
    let first = SessionId::new();
    let _first_sender = book.open(first);
    let later: Vec<_> = (0..KEPT).map(|_| book.open(SessionId::new())).collect();
    assert!(book.get(&first).is_none(), "forgotten");
    assert_eq!(later.len(), KEPT);
}

#[test]
fn what_a_check_found_is_what_the_page_is_told() {
    let hit = install::Hit::default();
    assert_eq!(state_of(&Found::Hit(hit)), DubCheckState::Caught);
    assert_eq!(state_of(&Found::Clean), DubCheckState::Clean);
    assert_eq!(state_of(&Found::Unknown), DubCheckState::Clean);
}

#[test]
fn what_a_count_came_to_decides_the_check() {
    assert_eq!(after_count(Some(Count::Kept(true))), Next::Sample);
    assert_eq!(after_count(Some(Count::Kept(false))), Next::Tell);
    // Caught between the play's full-check read and its count: the file
    // was let through on a trust no longer held, so it is checked.
    assert_eq!(after_count(Some(Count::UnderFullCheck)), Next::Check);
    assert_eq!(after_count(Some(Count::NotKept)), Next::Tell);
    assert_eq!(after_count(None), Next::Tell, "counted before");
}

#[tokio::test]
async fn a_count_refused_for_a_caught_source_keeps_the_files_mark() {
    // Its file is checked and its verdict noted: a later play of it is
    // no first play, whatever becomes of the record.
    let state = crate::offer::testing::state_switched(crate::offer::testing::NOWHERE, true);
    install_at(&state, 0);
    let mut record = install::read(&state.state_dir);
    record
        .sources
        .get_mut(trusted().label())
        .expect("the source's entry")
        .full_check_since = Some(5);
    std::fs::write(
        install::path_in(&state.state_dir),
        serde_json::to_vec(&record).expect("record"),
    )
    .expect("caught");
    let sample = caught_sample(&fake::log());
    assert_eq!(
        counted_now(&state, &sample).await,
        Some(Count::UnderFullCheck)
    );
    assert!(!sample.first_counted(&state.cache_pool), "still marked");
    assert_eq!(watched(&state).seen, 0);
}
