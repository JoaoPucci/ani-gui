//! The play's one minute ([`DEADLINE`]): a play that would run past it
//! ends at it, "not now", with every source still being asked cut and
//! nothing recorded against it, and what was learned before kept.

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

#[tokio::test(start_paused = true)]
async fn the_ask_for_a_caption_language_ends_with_the_play_at_the_minute() {
    // Fifty seconds in, both sources asked by number serve a file
    // without the viewer's language, and the source with a list of its
    // own is asked for it: still choosing among its rows at the minute,
    // it is cut with the play, and nothing is recorded of its site.
    let (pool, log) = (pool(), log());
    let langs = |langs: &[&'static str]| Answer::Serve {
        length: Some(1_440.0),
        langs: langs.to_vec(),
    };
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
        cx: PLAY,
        copies: Copies::FallBack,
    };
    let began = tokio::time::Instant::now();
    let since = Since::began(began);
    tokio::time::advance(Duration::from_secs(50)).await;
    let played = run_since(&pool, &seats, &asked, since, &mut |_| {}).await;
    assert_eq!(played, Err(Unserved::NotNow));
    assert_eq!(began.elapsed(), DEADLINE);
    assert_eq!(super::fake::captioned(&log), vec![listing()]);
    assert_eq!(health::kept(&pool, listing()), health::Health::default());
}
