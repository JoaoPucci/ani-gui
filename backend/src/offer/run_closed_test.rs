//! A source with a list of its own that cannot be asked now is still
//! put the ask with its site closed: what it remembers may serve with
//! its site down. A source asked by number that cannot be asked is
//! not asked at all.

use super::fake::{ask, log, pool, serve, show, url_of, Answer, Fake, PLAY};
use super::*;
use crate::sources::registry::ORDER;
use crate::sources::{health, Addressing, SiteAccess, SourceError};

fn listing() -> SourceId {
    let id = ORDER[2];
    assert_eq!(id.descriptor().addressing, Addressing::ByOwnListing);
    id
}

fn by_number(i: usize) -> SourceId {
    let id = ORDER[i];
    assert_eq!(id.descriptor().addressing, Addressing::ByTrackerNumber);
    id
}

fn seats(
    log: &std::sync::Arc<std::sync::Mutex<super::fake::Log>>,
    answers: [Answer; 3],
    usable: [bool; 3],
) -> Vec<Seat> {
    let [a, b, c] = answers;
    let mut seats = vec![
        Fake::new(by_number(0), a, log).seat(),
        Fake::new(by_number(1), b, log).seat(),
        Fake::new(listing(), c, log).seat(),
    ];
    for (seat, usable) in seats.iter_mut().zip(usable) {
        seat.usable = usable;
    }
    seats
}

async fn play(pool: &SqlitePool, seats: &[Seat], episode: &str) -> Result<Played, Unserved> {
    let show = show();
    let ask = ask(episode);
    let asked = Asked {
        show: &show,
        ask: &ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    run(pool, seats, &asked, &mut |_| {}).await
}

fn sites(log: &std::sync::Arc<std::sync::Mutex<super::fake::Log>>) -> Vec<(SourceId, SiteAccess)> {
    log.lock().expect("the log").sites.clone()
}

#[tokio::test]
async fn a_down_source_with_a_list_serves_an_extra_from_what_it_remembers() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [serve(None), serve(None), serve(None)],
        [true, true, false],
    );
    let played = play(&pool, &seats, "12.5").await.expect("served");
    assert_eq!(played.source, listing());
    assert_eq!(played.served.stream.url, url_of(listing(), "12.5"));
    assert_eq!(sites(&log), [(listing(), SiteAccess::Closed)]);
}

#[tokio::test]
async fn a_down_source_with_a_list_is_asked_closed_in_its_place_in_the_order() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [
            Answer::Fail(SourceError::NoSuchEpisode),
            Answer::Fail(SourceError::NoSuchEpisode),
            serve(None),
        ],
        [false, true, false],
    );
    let played = play(&pool, &seats, "3").await.expect("served");
    assert_eq!(played.source, listing());
    // The source asked by number that is down is not asked at all.
    assert_eq!(
        sites(&log),
        [
            (by_number(1), SiteAccess::Open),
            (listing(), SiteAccess::Closed)
        ]
    );
}

#[tokio::test]
async fn nothing_remembered_is_still_not_now() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [
            serve(None),
            serve(None),
            Answer::Fail(SourceError::Inconclusive),
        ],
        [true, true, false],
    );
    assert_eq!(play(&pool, &seats, "12.5").await, Err(Unserved::NotNow));
}

#[tokio::test(start_paused = true)]
async fn a_closed_ask_cut_past_its_budget_records_nothing_of_the_site() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [serve(None), serve(None), Answer::Hang],
        [true, true, false],
    );
    assert_eq!(play(&pool, &seats, "12.5").await, Err(Unserved::NotNow));
    let kept = health::kept(&pool, listing());
    assert!(
        matches!(kept, health::Health::Up { misses: 0, .. }),
        "{kept:?}"
    );
}
