//! The executor's walk down a plan: who is asked, what is noted, what
//! a play that is served nothing says, the budgets, and the watchdog.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::fake::{ask, asked, log, pool, serve, show, url_of, Answer, Fake, PLAY};
use super::*;
use crate::sources::notes;
use crate::sources::registry::ORDER;
use crate::sources::{health, Addressing, SourceError};

fn asked_of<'a>(show: &'a ShowQuery, ask: &'a EpisodeAsk) -> Asked<'a> {
    Asked {
        show,
        ask,
        cx: PLAY,
        copies: Copies::FallBack,
    }
}

fn by_number(i: usize) -> SourceId {
    let id = ORDER[i];
    assert_eq!(id.descriptor().addressing, Addressing::ByTrackerNumber);
    id
}

fn listing() -> SourceId {
    let id = ORDER[2];
    assert_eq!(id.descriptor().addressing, Addressing::ByOwnListing);
    id
}

fn spot_of(id: SourceId, episode: u32) -> notes::Spot {
    notes::Spot {
        source: id,
        kitsu_id: "7".into(),
        audio: crate::sources::Audio::Sub,
        at: String::new(),
        episode,
    }
}

async fn play(pool: &SqlitePool, seats: &[Seat], ask: &EpisodeAsk) -> Result<Played, Unserved> {
    let show = show();
    run(pool, seats, &asked_of(&show, ask), &mut |_| {}).await
}

fn three(log: &Arc<Mutex<super::fake::Log>>, answers: [Answer; 3]) -> Vec<Seat> {
    let [a, b, c] = answers;
    vec![
        Fake::new(by_number(0), a, log).seat(),
        Fake::new(by_number(1), b, log).seat(),
        Fake::new(listing(), c, log).seat(),
    ]
}

#[tokio::test]
async fn the_first_source_that_serves_plays_and_nobody_after_it_is_asked() {
    let (pool, log) = (pool(), log());
    let seats = three(
        &log,
        [serve(Some(1_440.0)), serve(Some(1_440.0)), serve(None)],
    );
    let played = play(&pool, &seats, &ask("3")).await.expect("served");
    assert_eq!(played.source, by_number(0));
    assert_eq!(played.which, Which::AsAsked);
    assert_eq!(played.served.stream.url, url_of(by_number(0), "3"));
    assert_eq!(asked(&log), vec![by_number(0)]);
}

#[tokio::test]
async fn not_there_is_noted_and_the_plan_moves_on() {
    let (pool, log) = (pool(), log());
    let seats = three(
        &log,
        [
            Answer::Fail(SourceError::NoSuchEpisode),
            serve(Some(1_440.0)),
            serve(None),
        ],
    );
    let played = play(&pool, &seats, &ask("3")).await.expect("served");
    assert_eq!(played.source, by_number(1));
    let noted = notes::read(&pool, &spot_of(by_number(0), 3));
    assert!(noted.not_there(crate::sources::facts::now()));
}

#[tokio::test]
async fn a_noted_not_there_is_not_asked_again_within_the_hour() {
    let (pool, log) = (pool(), log());
    notes::note_not_there_spot(
        &pool,
        &spot_of(by_number(0), 3),
        crate::sources::facts::now(),
    );
    let seats = three(
        &log,
        [serve(Some(1_440.0)), serve(Some(1_440.0)), serve(None)],
    );
    let played = play(&pool, &seats, &ask("3")).await.expect("served");
    assert_eq!(played.source, by_number(1));
    assert_eq!(asked(&log), vec![by_number(1)]);
}

#[tokio::test]
async fn a_noted_not_there_is_asked_again_for_a_show_not_known_to_have_finished() {
    // On air, a premiere Kitsu still calls upcoming, and a status not
    // known: an episode a site lists before its stream works is asked
    // for again on the next play.
    for status in [Some("current"), Some("upcoming"), None] {
        let (pool, log) = (pool(), log());
        notes::note_not_there_spot(
            &pool,
            &spot_of(by_number(0), 3),
            crate::sources::facts::now(),
        );
        let seats = three(
            &log,
            [serve(Some(1_440.0)), serve(Some(1_440.0)), serve(None)],
        );
        let show = ShowQuery {
            status: status.map(str::to_string),
            ..show()
        };
        let played = run(&pool, &seats, &asked_of(&show, &ask("3")), &mut |_| {})
            .await
            .expect("served");
        assert_eq!(played.source, by_number(0), "{status:?}");
        assert_eq!(asked(&log), vec![by_number(0)], "{status:?}");
    }
}

#[tokio::test]
async fn a_noted_not_there_goes_once_the_source_serves_the_episode() {
    // On air, the noted source is asked again and serves the episode:
    // its note goes, so Kitsu calling the show finished within the
    // hour does not hold back the episode it just played.
    let (pool, log) = (pool(), log());
    let spot = spot_of(by_number(0), 3);
    notes::note_not_there_spot(&pool, &spot, crate::sources::facts::now());
    let seats = three(
        &log,
        [serve(Some(1_440.0)), serve(Some(1_440.0)), serve(None)],
    );
    let airing = ShowQuery {
        status: Some("current".into()),
        ..show()
    };
    let played = run(&pool, &seats, &asked_of(&airing, &ask("3")), &mut |_| {})
        .await
        .expect("served");
    assert_eq!(played.source, by_number(0));
    assert_eq!(notes::read(&pool, &spot).not_there_at, None);
}

#[tokio::test]
async fn a_show_nobody_carries_is_noted_not_there_on_each() {
    let (pool, log) = (pool(), log());
    let seats = three(
        &log,
        [
            Answer::Fail(SourceError::NotCarried),
            Answer::Fail(SourceError::NoSuchEpisode),
            Answer::Fail(SourceError::NothingNamed),
        ],
    );
    assert_eq!(
        play(&pool, &seats, &ask("3")).await,
        Err(Unserved::Unavailable)
    );
    let now = crate::sources::facts::now();
    for id in ORDER.iter().copied() {
        assert!(notes::read(&pool, &spot_of(id, 3)).not_there(now), "{id:?}");
    }
}

#[tokio::test]
async fn a_source_that_did_not_answer_makes_it_not_now() {
    let (pool, log) = (pool(), log());
    let seats = three(
        &log,
        [
            Answer::Fail(SourceError::Unreachable(crate::error::AniError::Timeout)),
            Answer::Fail(SourceError::NoSuchEpisode),
            Answer::Fail(SourceError::NoSuchEpisode),
        ],
    );
    assert_eq!(play(&pool, &seats, &ask("3")).await, Err(Unserved::NotNow));
    // A source records its own failures: nothing is recorded twice.
    assert_eq!(health::kept(&pool, by_number(0)), health::Health::default());
}

#[tokio::test]
async fn an_answer_that_settles_nothing_makes_it_not_now() {
    let (pool, log) = (pool(), log());
    let seats = three(
        &log,
        [
            Answer::Fail(SourceError::NoSuchEpisode),
            Answer::Fail(SourceError::Inconclusive),
            Answer::Fail(SourceError::NoSuchEpisode),
        ],
    );
    assert_eq!(play(&pool, &seats, &ask("3")).await, Err(Unserved::NotNow));
}

#[tokio::test]
async fn a_source_skipped_as_unusable_makes_it_not_now() {
    let (pool, log) = (pool(), log());
    let mut seats = three(
        &log,
        [
            serve(Some(1_440.0)),
            Answer::Fail(SourceError::NoSuchEpisode),
            Answer::Fail(SourceError::NoSuchEpisode),
        ],
    );
    seats[0].usable = false;
    assert_eq!(play(&pool, &seats, &ask("3")).await, Err(Unserved::NotNow));
    assert_eq!(asked(&log), vec![by_number(1), listing()]);
}

#[tokio::test]
async fn everybody_saying_not_there_is_the_episode_unavailable() {
    let (pool, log) = (pool(), log());
    let seats = three(
        &log,
        [
            Answer::Fail(SourceError::NoSuchEpisode),
            Answer::Fail(SourceError::NoSuchEpisode),
            Answer::Fail(SourceError::NoSuchEpisode),
        ],
    );
    assert_eq!(
        play(&pool, &seats, &ask("3")).await,
        Err(Unserved::Unavailable)
    );
}

#[tokio::test]
async fn an_extra_is_put_to_the_source_with_a_list_alone_and_noted_nowhere() {
    let (pool, log) = (pool(), log());
    let seats = three(
        &log,
        [
            serve(None),
            serve(None),
            Answer::Fail(SourceError::NoSuchEpisode),
        ],
    );
    assert_eq!(
        play(&pool, &seats, &ask("3.5")).await,
        Err(Unserved::Unavailable)
    );
    assert_eq!(asked(&log), vec![listing()]);
}

#[tokio::test]
async fn a_named_copy_falls_back_to_the_default_copy_asked_with_no_name() {
    let (pool, log) = (pool(), log());
    let seats = vec![
        Fake::new(by_number(0), serve(None), &log).seat(),
        Fake::new(by_number(1), serve(None), &log).seat(),
        Fake::new(listing(), serve(None), &log)
            .named(Answer::Fail(SourceError::NoSuchEpisode))
            .seat(),
    ];
    let named = EpisodeAsk {
        version: Some("Uncensored".into()),
        ..ask("3")
    };
    let show = show();
    let show = ShowQuery {
        episodes: Vec::new(),
        ..show
    };
    let played = run(&pool, &seats, &asked_of(&show, &named), &mut |_| {})
        .await
        .expect("served");
    assert_eq!(played.source, by_number(0));
    assert_eq!(played.which, Which::Default);
    let log = log.lock().expect("the log");
    assert_eq!(log.asked[0].0, listing());
    assert_eq!(log.asked[0].1.version.as_deref(), Some("Uncensored"));
    assert_eq!(log.asked[1].0, by_number(0));
    assert_eq!(log.asked[1].1.version, None);
}

#[tokio::test]
async fn a_named_copy_that_is_not_there_leaves_no_note_of_the_numbered_file() {
    let (pool, log) = (pool(), log());
    let seats = vec![Fake::new(listing(), serve(None), &log)
        .named(Answer::Fail(SourceError::NoSuchEpisode))
        .seat()];
    let named = EpisodeAsk {
        version: Some("Uncensored".into()),
        ..ask("3")
    };
    let show = show();
    let asked = Asked {
        copies: Copies::KeepNamed,
        ..asked_of(&show, &named)
    };
    assert_eq!(
        run(&pool, &seats, &asked, &mut |_| {}).await,
        Err(Unserved::Unavailable)
    );
    assert_eq!(
        notes::read(&pool, &spot_of(listing(), 3)),
        notes::Notes::default()
    );
}

#[tokio::test]
async fn each_source_is_asked_with_its_own_budget() {
    let (pool, log) = (pool(), log());
    let seats = vec![
        Fake::new(by_number(0), Answer::Fail(SourceError::NoSuchEpisode), &log).seat(),
        Fake::new(listing(), serve(None), &log).unheard().seat(),
    ];
    let show = ShowQuery {
        episodes: Vec::new(),
        ..show()
    };
    run(&pool, &seats, &asked_of(&show, &ask("3")), &mut |_| {})
        .await
        .expect("served");
    let log = log.lock().expect("the log");
    assert_eq!(log.asked[0].1.budget.total, Duration::from_secs(6));
    assert_eq!(log.asked[0].1.budget.first_answer, None);
    assert_eq!(log.asked[1].1.budget.total, Duration::from_secs(20));
    assert_eq!(
        log.asked[1].1.budget.first_answer,
        Some(Duration::from_secs(5))
    );
}

#[tokio::test]
async fn a_source_due_a_trial_must_answer_first_within_five_seconds() {
    let (pool, log) = (pool(), log());
    let mut seat = Fake::new(listing(), serve(None), &log).seat();
    seat.trial_due = true;
    let show = ShowQuery {
        episodes: Vec::new(),
        ..show()
    };
    run(&pool, &[seat], &asked_of(&show, &ask("3")), &mut |_| {})
        .await
        .expect("served");
    let log = log.lock().expect("the log");
    assert_eq!(
        log.asked[0].1.budget.first_answer,
        Some(Duration::from_secs(5))
    );
}

#[tokio::test(start_paused = true)]
async fn a_source_past_its_budget_is_cut_counted_as_one_slow_answer_and_passed_over() {
    let (pool, log) = (pool(), log());
    let seats = three(&log, [Answer::Hang, serve(Some(1_440.0)), serve(None)]);
    let started = tokio::time::Instant::now();
    let played = play(&pool, &seats, &ask("3")).await.expect("served");
    assert_eq!(played.source, by_number(1));
    assert_eq!(started.elapsed(), Duration::from_secs(6) + GRACE);
    assert_eq!(
        health::kept(&pool, by_number(0)),
        health::Health::Up {
            since: 0,
            misses: 0,
            slow: 1
        }
    );
}

#[tokio::test(start_paused = true)]
async fn a_source_cut_past_its_budget_on_two_plays_in_a_row_is_rested() {
    let (pool, log) = (pool(), log());
    let seats = three(&log, [Answer::Hang, serve(Some(1_440.0)), serve(None)]);
    play(&pool, &seats, &ask("3")).await.expect("served");
    play(&pool, &seats, &ask("4")).await.expect("served");
    assert!(matches!(
        health::kept(&pool, by_number(0)),
        health::Health::Down { .. }
    ));
}

#[tokio::test(start_paused = true)]
async fn a_cut_source_with_nobody_else_is_not_now() {
    let (pool, log) = (pool(), log());
    let seats = three(
        &log,
        [
            Answer::Hang,
            Answer::Fail(SourceError::NoSuchEpisode),
            Answer::Fail(SourceError::NoSuchEpisode),
        ],
    );
    assert_eq!(play(&pool, &seats, &ask("3")).await, Err(Unserved::NotNow));
}

#[tokio::test(start_paused = true)]
async fn a_quick_play_says_nothing_of_still_working() {
    let (pool, log) = (pool(), log());
    let seats = three(
        &log,
        [
            Answer::After(Duration::from_secs(4), Box::new(serve(Some(1_440.0)))),
            serve(None),
            serve(None),
        ],
    );
    let show = show();
    let mut told = Vec::new();
    run(&pool, &seats, &asked_of(&show, &ask("3")), &mut |id| {
        told.push(id)
    })
    .await
    .expect("served");
    assert!(told.is_empty(), "{told:?}");
}

#[tokio::test(start_paused = true)]
async fn after_five_seconds_the_page_is_told_and_the_play_goes_on() {
    let (pool, log) = (pool(), log());
    let seats = three(
        &log,
        [
            Answer::After(
                Duration::from_secs(5) + Duration::from_millis(500),
                Box::new(serve(Some(1_440.0))),
            ),
            serve(None),
            serve(None),
        ],
    );
    let show = show();
    let mut told = Vec::new();
    let played = run(&pool, &seats, &asked_of(&show, &ask("3")), &mut |id| {
        told.push(id)
    })
    .await
    .expect("served");
    assert_eq!(played.source, by_number(0), "the watchdog cancels nothing");
    assert_eq!(told, vec![by_number(0)]);
}

#[tokio::test(start_paused = true)]
async fn once_told_the_page_hears_of_each_source_asked_after() {
    let (pool, log) = (pool(), log());
    let seats = three(
        &log,
        [
            Answer::Hang,
            Answer::Fail(SourceError::NoSuchEpisode),
            serve(None),
        ],
    );
    let show = ShowQuery {
        episodes: Vec::new(),
        ..show()
    };
    let mut told = Vec::new();
    run(&pool, &seats, &asked_of(&show, &ask("3")), &mut |id| {
        told.push(id)
    })
    .await
    .expect("served");
    assert_eq!(told, vec![by_number(0), by_number(1), listing()]);
}

#[tokio::test(start_paused = true)]
async fn a_wait_before_any_source_is_asked_counts_toward_the_watchdog() {
    // The catalogue's read comes first and has ten seconds of its own:
    // a play that spends six of them there has shown nothing for six
    // seconds, and the page is told before any source is asked, of the
    // source that will be asked first.
    let mut since = Since::now();
    let mut told = Vec::new();
    before(
        tokio::time::sleep(Duration::from_secs(6)),
        &mut since,
        Some(by_number(0)),
        &mut |id| told.push(id),
    )
    .await;
    assert_eq!(told, vec![by_number(0)]);
}

#[tokio::test(start_paused = true)]
async fn a_quick_wait_before_any_source_is_asked_says_nothing() {
    let mut since = Since::now();
    let mut told = Vec::new();
    before(
        tokio::time::sleep(Duration::from_secs(4)),
        &mut since,
        Some(by_number(0)),
        &mut |id| told.push(id),
    )
    .await;
    assert!(told.is_empty(), "{told:?}");
}

#[tokio::test(start_paused = true)]
async fn the_watchdog_runs_from_the_plays_start_not_from_the_first_source() {
    // Four seconds before the plan runs, then a source that takes two:
    // six seconds with nothing served, told once.
    let (pool, log) = (pool(), log());
    let seats = three(
        &log,
        [
            Answer::After(Duration::from_secs(2), Box::new(serve(Some(1_440.0)))),
            serve(None),
            serve(None),
        ],
    );
    let show = show();
    let mut since = Since::now();
    let mut told = Vec::new();
    before(
        tokio::time::sleep(Duration::from_secs(4)),
        &mut since,
        Some(by_number(0)),
        &mut |id| told.push(id),
    )
    .await;
    run_since(
        &pool,
        &seats,
        &asked_of(&show, &ask("3")),
        since,
        &mut |id| told.push(id),
    )
    .await
    .expect("served");
    assert_eq!(told, vec![by_number(0)]);
}

#[tokio::test(start_paused = true)]
async fn a_page_told_before_the_plan_hears_of_the_first_source_once() {
    // Told during the catalogue's read of the source asked first, the
    // page is not told of it again as it is asked, and hears of each
    // source after it.
    let (pool, log) = (pool(), log());
    let seats = three(
        &log,
        [
            Answer::Fail(SourceError::NoSuchEpisode),
            serve(None),
            serve(None),
        ],
    );
    // No length from Kitsu, so the file served plays as it is.
    let show = ShowQuery {
        episodes: Vec::new(),
        ..show()
    };
    let mut since = Since::now();
    let mut told = Vec::new();
    before(
        tokio::time::sleep(Duration::from_secs(6)),
        &mut since,
        Some(by_number(0)),
        &mut |id| told.push(id),
    )
    .await;
    run_since(
        &pool,
        &seats,
        &asked_of(&show, &ask("3")),
        since,
        &mut |id| told.push(id),
    )
    .await
    .expect("served");
    assert_eq!(told, vec![by_number(0), by_number(1)]);
}

#[tokio::test(start_paused = true)]
async fn a_page_told_of_a_source_the_plan_passes_over_hears_of_the_one_it_asks() {
    // Before the show is read, the source the page is told of is a
    // guess: the first that can be asked. When the plan starts
    // elsewhere, the page hears of the source it does ask.
    let (pool, log) = (pool(), log());
    let seats = three(&log, [serve(None), serve(None), serve(None)]);
    let show = ShowQuery {
        episodes: Vec::new(),
        ..show()
    };
    let mut since = Since::now();
    let mut told = Vec::new();
    before(
        tokio::time::sleep(Duration::from_secs(6)),
        &mut since,
        Some(listing()),
        &mut |id| told.push(id),
    )
    .await;
    run_since(
        &pool,
        &seats,
        &asked_of(&show, &ask("3")),
        since,
        &mut |id| told.push(id),
    )
    .await
    .expect("served");
    assert_eq!(told, vec![listing(), by_number(0)]);
}

#[tokio::test]
async fn with_no_source_seated_the_episode_cannot_be_played_now() {
    // No source could be seated: nobody said the episode is not there,
    // so it is "not now", as any other source that cannot be asked.
    let pool = pool();
    let show = show();
    assert_eq!(
        run(&pool, &[], &asked_of(&show, &ask("3")), &mut |_| {}).await,
        Err(Unserved::NotNow)
    );
}
