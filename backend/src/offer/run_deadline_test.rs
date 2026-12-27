//! The play's one minute ([`DEADLINE`]): a play that would run past it
//! ends at it, "not now", with every source still being asked cut and
//! nothing recorded against it, and what was learned before kept. A
//! viewer's play holding a checked file stops searching for a better
//! one with the viewer's subtitle language [`CAPTIONS_MARGIN`] before
//! it, and plays the file in hand.

use std::time::Duration;

use super::fake::{ask, log, pool, show, Answer, Fake, PLAY};
use super::*;
use crate::sources::notes;
use crate::sources::registry::ORDER;
use crate::sources::{health, Addressing, SourceError};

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

#[test]
fn the_play_has_the_minute_the_released_resolve_has() {
    assert_eq!(
        DEADLINE,
        crate::commands::play_native_resolve::RESOLVE_DEADLINE
    );
}

/// A play that would run past the minute, on `pool`. The catalogue's
/// read took its ten seconds. The play names a copy, so the source
/// with a list of its own is asked twice: for the copy (it takes
/// twenty seconds to say it has none), and for the numbered one after
/// the sources asked by number. The first of those says it does not
/// have the episode; the second is cut at its budget; the source with
/// a list of its own is still at work at the minute, with four seconds
/// of its own left, and is cut there. What the play came to, and when
/// it began.
async fn past_the_minute(pool: &SqlitePool) -> (Result<Played, Unserved>, tokio::time::Instant) {
    let log = log();
    let seats = vec![
        Fake::new(
            by_number(0),
            Answer::After(
                Duration::from_secs(6),
                Box::new(Answer::Fail(SourceError::NoSuchEpisode)),
            ),
            &log,
        )
        .seat(),
        Fake::new(by_number(1), Answer::Hang, &log).seat(),
        Fake::new(listing(), Answer::Hang, &log)
            .named(Answer::After(
                Duration::from_secs(20),
                Box::new(Answer::Fail(SourceError::NothingNamed)),
            ))
            .seat(),
    ];
    let show = show();
    let ask = EpisodeAsk {
        version: Some("uncensored".into()),
        ..ask("3")
    };
    let asked = Asked {
        show: &show,
        ask: &ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    let began = tokio::time::Instant::now();
    let since = Since::began(began);
    tokio::time::advance(Duration::from_secs(10)).await;
    let played = run_since(pool, &seats, &asked, since, &mut |_| {}).await;
    (played, began)
}

#[tokio::test(start_paused = true)]
async fn a_play_that_would_run_past_the_minute_ends_at_it_not_now() {
    let pool = pool();
    let (played, began) = past_the_minute(&pool).await;
    assert_eq!(played, Err(Unserved::NotNow));
    assert_eq!(began.elapsed(), DEADLINE);
    // Cut by the minute, not by its own budget: nothing is recorded of
    // its site.
    assert_eq!(health::kept(&pool, listing()), health::Health::default());
    // Cut by its own budget: its site's silence counts.
    assert_ne!(health::kept(&pool, by_number(1)), health::Health::default());
    // What was learned before the minute is kept.
    let now = crate::sources::facts::now();
    assert!(notes::read(&pool, &spot_of(by_number(0), 3)).not_there(now));
}

#[tokio::test(start_paused = true)]
async fn a_play_already_at_the_minute_ends_at_once() {
    let (pool, log) = (pool(), log());
    let seats = vec![Fake::new(by_number(0), Answer::Hang, &log).seat()];
    let show = show();
    let ask = ask("3");
    let asked = Asked {
        show: &show,
        ask: &ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    let began = tokio::time::Instant::now();
    let since = Since::began(began);
    tokio::time::advance(DEADLINE).await;
    let played = run_since(&pool, &seats, &asked, since, &mut |_| {}).await;
    assert_eq!(played, Err(Unserved::NotNow));
    assert_eq!(began.elapsed(), DEADLINE);
    assert_eq!(health::kept(&pool, by_number(0)), health::Health::default());
}

#[tokio::test(start_paused = true)]
async fn a_play_served_inside_the_minute_is_not_cut() {
    let (pool, log) = (pool(), log());
    let seats = vec![Fake::new(
        by_number(0),
        Answer::After(
            Duration::from_secs(5),
            Box::new(super::fake::serve(Some(1_440.0))),
        ),
        &log,
    )
    .seat()];
    let show = show();
    let ask = ask("3");
    let asked = Asked {
        show: &show,
        ask: &ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    let since = Since::now();
    tokio::time::advance(DEADLINE - Duration::from_secs(6)).await;
    let played = run_since(&pool, &seats, &asked, since, &mut |_| {})
        .await
        .expect("served");
    assert_eq!(played.source, by_number(0));
}

#[tokio::test(start_paused = true)]
async fn a_cut_by_the_minute_is_no_second_slow_answer() {
    // The source with a list of its own answered slowly once before:
    // cut by the minute, it is not rested for a second.
    let pool = pool();
    let now = crate::sources::facts::now();
    health::record(
        &pool,
        listing(),
        health::Outcome::Failed(health::Failure::Slow),
        now,
    );
    let (played, _) = past_the_minute(&pool).await;
    assert_eq!(played, Err(Unserved::NotNow));
    assert_eq!(
        health::kept(&pool, listing()),
        health::Health::Up {
            since: 0,
            misses: 0,
            slow: 1
        }
    );
}

#[test]
fn the_search_for_a_language_ends_two_of_the_executors_grace_seconds_before_the_minute() {
    assert_eq!(CAPTIONS_MARGIN, 2 * GRACE);
}

/// A play of episode 1 by a viewer whose app runs in Brazilian
/// Portuguese, begun `before` the minute is up: what it came to, and
/// when it began.
async fn wanting_portuguese(
    pool: &SqlitePool,
    seats: &[Seat],
    before: Duration,
) -> (Result<Played, Unserved>, tokio::time::Instant) {
    wanting_portuguese_as(pool, seats, before, PLAY).await
}

/// [`wanting_portuguese`], for a play of the class `cx` names.
async fn wanting_portuguese_as(
    pool: &SqlitePool,
    seats: &[Seat],
    before: Duration,
    cx: Cx,
) -> (Result<Played, Unserved>, tokio::time::Instant) {
    let show = show();
    let ask = EpisodeAsk {
        captions: crate::sources::Captions {
            remembered: None,
            locale: "pt-BR".into(),
        },
        ..ask("1")
    };
    let asked = Asked {
        show: &show,
        ask: &ask,
        cx,
        copies: Copies::FallBack,
    };
    let began = tokio::time::Instant::now();
    let since = Since::began(began);
    tokio::time::advance(DEADLINE - before).await;
    let played = run_since(pool, seats, &asked, since, &mut |_| {}).await;
    (played, began)
}

/// A file of Kitsu's length with subtitles in `langs`.
fn langs(langs: &[&'static str]) -> Answer {
    Answer::Serve {
        length: Some(1_440.0),
        langs: langs.to_vec(),
    }
}

#[tokio::test(start_paused = true)]
async fn a_checked_file_plays_when_the_search_for_a_language_runs_to_the_margin() {
    // Ten seconds before the minute, the first source's file passes its
    // checks without the viewer's language, the second source's lacks it
    // too, and the source with a list of its own is still choosing among
    // its rows at the margin: the search ends there, and the file in
    // hand plays, as it would have with nobody to better it.
    let (pool, log) = (pool(), log());
    let seats = vec![
        Fake::new(by_number(0), langs(&["en"]), &log).seat(),
        Fake::new(by_number(1), langs(&["es"]), &log).seat(),
        Fake::new(listing(), Answer::Hang, &log)
            .captioned(Some(Answer::After(
                Duration::from_secs(15),
                Box::new(langs(&["pt-BR"])),
            )))
            .seat(),
    ];
    let (played, began) = wanting_portuguese(&pool, &seats, Duration::from_secs(10)).await;
    let played = played.expect("the file in hand");
    assert_eq!(played.source, by_number(0));
    assert!(played.alone);
    assert_eq!(began.elapsed(), DEADLINE - CAPTIONS_MARGIN);
    assert_eq!(super::fake::captioned(&log), vec![listing()]);
    assert_eq!(health::kept(&pool, listing()), health::Health::default());
}

#[tokio::test(start_paused = true)]
async fn a_file_with_the_language_still_being_checked_at_the_margin_gives_way_to_the_file_in_hand()
{
    // The source with a list of its own serves a file with the language,
    // but measuring it runs past the margin: it is not taken unchecked,
    // and the first file plays.
    let (pool, log) = (pool(), log());
    let seats = vec![
        Fake::new(by_number(0), langs(&["en"]), &log).seat(),
        Fake::new(by_number(1), langs(&["es"]), &log).seat(),
        Fake::new(listing(), Answer::Hang, &log)
            .captioned(Some(langs(&["pt-BR"])))
            .measuring(Duration::from_secs(5))
            .seat(),
    ];
    // Measured from six seconds before the minute, it would be ready one
    // second before it.
    let (played, began) = wanting_portuguese(&pool, &seats, Duration::from_secs(6)).await;
    let played = played.expect("the file in hand");
    assert_eq!(played.source, by_number(0));
    assert!(played.alone);
    assert_eq!(began.elapsed(), DEADLINE - CAPTIONS_MARGIN);
}

#[tokio::test(start_paused = true)]
async fn a_file_whose_own_checks_run_to_the_minute_is_still_dropped_with_the_play() {
    // The first file is still being measured past the margin: it has
    // not passed its checks, so nothing is in hand, and the play ends
    // at the minute, not now, as any play still at work there does.
    let (pool, log) = (pool(), log());
    let seats = vec![
        Fake::new(by_number(0), langs(&["en"]), &log)
            .measuring(Duration::from_secs(5))
            .seat(),
        Fake::new(by_number(1), langs(&["pt-BR"]), &log).seat(),
        Fake::new(listing(), Answer::Hang, &log)
            .captioned(Some(langs(&["pt-BR"])))
            .seat(),
    ];
    let (played, began) = wanting_portuguese(&pool, &seats, Duration::from_secs(4)).await;
    assert_eq!(played, Err(Unserved::NotNow));
    assert_eq!(began.elapsed(), DEADLINE);
    assert!(super::fake::captioned(&log).is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_file_checked_inside_the_margin_plays_with_no_search_begun() {
    // The first file passes its checks one second before the minute,
    // past the margin: no search for the language begins, nobody else
    // is asked, and it plays.
    let (pool, log) = (pool(), log());
    let seats = vec![
        Fake::new(by_number(0), langs(&["en"]), &log)
            .measuring(Duration::from_secs(5))
            .seat(),
        Fake::new(by_number(1), langs(&["pt-BR"]), &log).seat(),
        Fake::new(listing(), Answer::Hang, &log)
            .captioned(Some(langs(&["pt-BR"])))
            .seat(),
    ];
    let (played, began) = wanting_portuguese(&pool, &seats, Duration::from_secs(6)).await;
    let played = played.expect("the file in hand");
    assert_eq!(played.source, by_number(0));
    assert_eq!(began.elapsed(), DEADLINE - Duration::from_secs(1));
    assert_eq!(super::fake::asked(&log), vec![by_number(0)]);
    assert!(super::fake::captioned(&log).is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_play_the_app_prepares_has_no_margin_and_ends_at_the_minute() {
    // Nobody waits on a prepared play, and what it serves is kept for
    // the viewer's click: one still searching at the minute ends there,
    // not now, so the click plays afresh rather than taking a file
    // without the language.
    let (pool, log) = (pool(), log());
    let seats = vec![
        Fake::new(by_number(0), langs(&["en"]), &log).seat(),
        Fake::new(by_number(1), langs(&["es"]), &log).seat(),
        Fake::new(listing(), Answer::Hang, &log)
            .captioned(Some(Answer::After(
                Duration::from_secs(15),
                Box::new(langs(&["pt-BR"])),
            )))
            .seat(),
    ];
    let preparing = Cx {
        class: crate::sources::RequestClass::Preparing,
        site: crate::sources::SiteAccess::Open,
    };
    let (played, began) =
        wanting_portuguese_as(&pool, &seats, Duration::from_secs(10), preparing).await;
    assert_eq!(played, Err(Unserved::NotNow));
    assert_eq!(began.elapsed(), DEADLINE);
}
