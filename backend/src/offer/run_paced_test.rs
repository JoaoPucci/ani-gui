//! A play the app prepares, which nobody waits on: its source is given
//! no first-answer window, and its running out of time, which the
//! app's own pacing may have caused, counts nothing against a source.

use std::time::Duration;

use super::fake::{ask, log, pool, serve, show, Answer, Fake};
use super::*;
use crate::sources::registry::ORDER;
use crate::sources::{Addressing, RequestClass, SiteAccess};

const PREPARING: Cx = Cx {
    class: RequestClass::Preparing,
    site: SiteAccess::Open,
};

fn prepared<'a>(show: &'a ShowQuery, ask: &'a EpisodeAsk) -> Asked<'a> {
    Asked {
        show,
        ask,
        cx: PREPARING,
        copies: Copies::FallBack,
    }
}

fn of(addressing: Addressing) -> Vec<SourceId> {
    ORDER
        .iter()
        .copied()
        .filter(|id| id.descriptor().addressing == addressing)
        .collect()
}

#[tokio::test]
async fn a_prepared_play_gives_its_source_no_first_answer_window() {
    let (pool, log) = (pool(), log());
    let listing = of(Addressing::ByOwnListing)[0];
    let seat = Fake::new(listing, serve(None), &log).unheard().seat();
    let show = ShowQuery {
        episodes: Vec::new(),
        ..show()
    };
    run(&pool, &[seat], &prepared(&show, &ask("3")), &mut |_| {})
        .await
        .expect("served");
    let log = log.lock().expect("the log");
    assert_eq!(log.asked[0].1.budget.total, Duration::from_secs(20));
    assert_eq!(log.asked[0].1.budget.first_answer, None);
}

#[tokio::test(start_paused = true)]
async fn a_prepared_play_cut_past_its_budget_counts_nothing_against_the_source() {
    let (pool, log) = (pool(), log());
    let [first, second] = of(Addressing::ByTrackerNumber)[..] else {
        panic!("two sources asked by number");
    };
    let seats = vec![
        Fake::new(first, Answer::Hang, &log).seat(),
        Fake::new(second, serve(Some(1_440.0)), &log).seat(),
    ];
    let show = show();
    let played = run(&pool, &seats, &prepared(&show, &ask("3")), &mut |_| {})
        .await
        .expect("served");
    assert_eq!(played.source, second);
    assert!(
        !matches!(health::kept(&pool, first), health::Health::Down { .. }),
        "{:?}",
        health::kept(&pool, first)
    );
}
