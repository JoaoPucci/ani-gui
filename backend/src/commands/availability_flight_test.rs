//! One walk per availability row: lookups of the same row share the
//! walk already out for it, and the warm hands its items to one
//! worker through a queue that holds each row once.
//!
//! Every scenario holds the provider's requests on a gate, so the
//! walk is outstanding for exactly as long as the test needs it to
//! be — a second caller, a caller leaving, a warm pushed again — and
//! is then let through.
//!
//! Mounted by `#[path]` beside the availability tests and borrowing
//! their state builder.

use super::tests::cache_only_state;
use super::*;
use crate::commands::availability_flight::{
    check_shared, check_shared_claiming, Walked, UNWATCHED_MAX,
};
use crate::commands::availability_warm::WARM_QUEUE_MAX;
use crate::scraper::provider::{BrowseHit, ProviderId};
use crate::scraper::table_provider::{listing_of, TableProvider};
use std::sync::Arc;

/// A provider whose every search finds `flight-show-7`, two episodes
/// long and streaming in sub; with `hold`, every request waits on it.
fn carrying(hold: Option<crate::held::Hold>) -> Arc<TableProvider> {
    let table = TableProvider::new()
        .answering_as(ProviderId::TestA)
        .search_default(vec![BrowseHit {
            slug: "flight-show-7".to_string(),
            title: "Flight Show".to_string(),
            kind: None,
            jname: None,
        }])
        .listing(7, listing_of(7, 2))
        .modes_default(true);
    Arc::new(match hold {
        Some(hold) => table.holding(hold),
        None => table,
    })
}

/// A state walking `table` alone.
fn state_with(td: &tempfile::TempDir, table: &Arc<TableProvider>) -> Arc<AppState> {
    let mut state = cache_only_state(td);
    state.providers.set_stub(Arc::clone(table));
    Arc::new(state)
}

/// The lookup of kitsu id `id` in sub, interactive unless
/// `background`.
fn lookup(id: &str, background: bool) -> AvailabilityArgs {
    serde_json::from_value(serde_json::json!({
        "title": "Flight Show",
        "mode": "sub",
        "kitsu_id": id,
        "episode_count": 2,
        "status": "finished",
        "background": background
    }))
    .expect("args")
}

/// How many requests one walk of the show sends, measured on a
/// provider of its own.
async fn one_walk() -> usize {
    let table = carrying(None);
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    check_shared(&state, lookup("700", false))
        .await
        .expect("the walk answers");
    let sent = table.asked().len();
    assert!(sent > 0, "a walk sends requests");
    sent
}

fn spawn_lookup(
    state: &Arc<AppState>,
    args: AvailabilityArgs,
) -> tokio::task::JoinHandle<crate::error::Result<AvailabilityResponse>> {
    let state = Arc::clone(state);
    tokio::spawn(async move { check_shared(&state, args).await })
}

fn spawn_claiming(
    state: &Arc<AppState>,
    args: AvailabilityArgs,
) -> tokio::task::JoinHandle<Walked> {
    let state = Arc::clone(state);
    tokio::spawn(async move { check_shared_claiming(&state, args).await })
}

fn row(id: &str) -> String {
    cache_key(id, "sub")
}

#[tokio::test]
async fn two_lookups_of_one_row_share_one_walk() {
    let expected = one_walk().await;
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);

    let first = spawn_lookup(&state, lookup("700", false));
    gate.asked().await;
    let second = spawn_lookup(&state, lookup("700", false));
    let flights = state.availability_refreshes.flights.clone();
    crate::held::until("the second lookup waits on the first's walk", || {
        flights.waiting(&row("700")) == Some(2)
    })
    .await;
    gate.release();

    let a = first.await.expect("joins").expect("answers");
    let b = second.await.expect("joins").expect("answers");
    assert!(a.available && b.available, "both callers hear the verdict");
    assert_eq!(a.episode_count, b.episode_count);
    assert_eq!(table.asked().len(), expected, "one walk, not two");
    assert_eq!(flights.live(), 0, "the finished walk leaves nothing behind");
}

#[tokio::test]
async fn of_the_callers_sharing_one_walk_one_alone_claims_what_it_came_to() {
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);

    let first = spawn_claiming(&state, lookup("700", false));
    gate.asked().await;
    let second = spawn_claiming(&state, lookup("700", false));
    let flights = state.availability_refreshes.flights.clone();
    crate::held::until("the second lookup waits on the first's walk", || {
        flights.waiting(&row("700")) == Some(2)
    })
    .await;
    gate.release();

    let a = first.await.expect("joins");
    let b = second.await.expect("joins");
    assert!(
        a.answer.is_ok() && b.answer.is_ok(),
        "both callers hear the verdict"
    );
    assert_eq!(
        [a.claim.take(), b.claim.take()]
            .into_iter()
            .filter(|first| *first)
            .count(),
        1,
        "one walk is claimed once"
    );
}

#[tokio::test]
async fn a_claim_the_first_caller_leaves_untaken_is_the_next_ones() {
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);

    let first = spawn_claiming(&state, lookup("700", false));
    gate.asked().await;
    let second = spawn_claiming(&state, lookup("700", false));
    let flights = state.availability_refreshes.flights.clone();
    crate::held::until("the second lookup waits on the first's walk", || {
        flights.waiting(&row("700")) == Some(2)
    })
    .await;
    gate.release();

    // The flight takes no claim for its callers: neither has taken
    // it, so it is there for whichever takes it first.
    let a = first.await.expect("joins");
    let b = second.await.expect("joins");
    assert!(b.claim.take(), "the claim was left for the next caller");
    assert!(!a.claim.take(), "a taken claim is taken for every caller");
}

#[tokio::test]
async fn a_released_caller_of_a_walk_claims_nothing_of_it() {
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);

    let released = spawn_lookup(&state, lookup("700", false));
    gate.asked().await;
    let claiming = spawn_claiming(&state, lookup("700", false));
    let flights = state.availability_refreshes.flights.clone();
    crate::held::until("the claiming lookup joins the released one's walk", || {
        flights.waiting(&row("700")) == Some(2)
    })
    .await;
    gate.release();

    released.await.expect("joins").expect("answers");
    let claimed = claiming.await.expect("joins");
    assert!(claimed.answer.is_ok());
    assert!(claimed.claim.take(), "the walk was left for it to claim");
}

#[tokio::test]
async fn a_caller_walking_alone_claims_what_its_walk_came_to() {
    let table = carrying(None);
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    // A cache-skipping refresh walks on its own.
    let mut args = lookup("700", false);
    args.bypass_cache = true;
    let walked = check_shared_claiming(&state, args).await;
    assert!(walked.answer.is_ok());
    assert!(walked.claim.take());
}

#[tokio::test]
async fn the_caller_still_waiting_gets_its_answer_when_the_first_leaves() {
    let expected = one_walk().await;
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    let flights = state.availability_refreshes.flights.clone();

    let first = spawn_lookup(&state, lookup("700", false));
    gate.asked().await;
    let second = spawn_lookup(&state, lookup("700", false));
    crate::held::until("the second lookup joins", || {
        flights.waiting(&row("700")) == Some(2)
    })
    .await;
    first.abort();
    let _ = first.await;
    crate::held::until("the first caller's leaving is counted", || {
        flights.waiting(&row("700")) == Some(1)
    })
    .await;
    gate.release();

    let got = second
        .await
        .expect("joins")
        .expect("the walk answered the caller still waiting");
    assert!(got.available);
    assert_eq!(table.asked().len(), expected, "the walk was not restarted");
    assert_eq!(flights.live(), 0);
}

#[tokio::test]
async fn an_interactive_walk_nobody_waits_on_any_more_ends() {
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    let flights = state.availability_refreshes.flights.clone();

    let only = spawn_lookup(&state, lookup("700", false));
    gate.asked().await;
    only.abort();
    let _ = only.await;
    crate::held::until("the walk nobody waits on is gone", || flights.live() == 0).await;
    flights.assert_consistent();
    let sent = table.asked().len();
    gate.release();
    // A lookup run to its end after the release: had the abandoned
    // walk gone on, its requests would be counted beside this one's.
    check_shared(&state, lookup("700", false))
        .await
        .expect("the next lookup answers");
    assert_eq!(
        table.asked().len(),
        sent + one_walk().await,
        "the ended walk sent nothing more once the provider answered"
    );
}

#[tokio::test]
async fn a_background_walk_its_caller_left_runs_on_and_the_next_caller_joins_it() {
    let expected = one_walk().await;
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    let flights = state.availability_refreshes.flights.clone();

    // A Continue Watching probe, and the page it was asked for left.
    let left = spawn_lookup(&state, lookup("700", true));
    gate.asked().await;
    left.abort();
    let _ = left.await;
    crate::held::until("the caller's leaving is counted", || {
        flights.waiting(&row("700")) == Some(0)
    })
    .await;
    assert_eq!(flights.live(), 1, "the walk runs on with nobody waiting");
    flights.assert_consistent();

    // The page mounts again and asks for the same row.
    let back = spawn_lookup(&state, lookup("700", true));
    crate::held::until("the returning caller joins the walk", || {
        flights.waiting(&row("700")) == Some(1)
    })
    .await;
    gate.release();
    let got = back.await.expect("joins").expect("answers");
    assert!(got.available);
    assert_eq!(table.asked().len(), expected, "one walk across both mounts");
    assert!(
        meta_cache_get(&state.cache_pool, &row("700"))
            .expect("cache read")
            .is_some(),
        "the walk's verdict is cached"
    );
}

#[tokio::test]
async fn background_walks_nobody_waits_on_are_bounded() {
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    let flights = state.availability_refreshes.flights.clone();

    for n in 0..=UNWATCHED_MAX {
        let id = format!("{}", 800 + n);
        let caller = spawn_lookup(&state, lookup(&id, true));
        crate::held::until("the walk is out", || flights.waiting(&row(&id)) == Some(1)).await;
        caller.abort();
        let _ = caller.await;
        crate::held::until("the caller's leaving is counted", || {
            flights.waiting(&row(&id)) != Some(1)
        })
        .await;
    }
    assert_eq!(
        flights.live(),
        UNWATCHED_MAX,
        "past the bound, a walk nobody waits on ends"
    );
    flights.assert_consistent();
    drop(gate);
}

#[tokio::test]
async fn an_interactive_lookup_does_not_wait_behind_a_background_walk() {
    let expected = one_walk().await;
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    let flights = state.availability_refreshes.flights.clone();

    let warm = spawn_lookup(&state, lookup("700", true));
    gate.asked().await;
    let sent_by_background = table.asked().len();
    let click = spawn_lookup(&state, lookup("700", false));
    crate::held::until(
        "the background caller moves onto the interactive walk",
        || {
            flights.interactive(&row("700")) == Some(true)
                && flights.waiting(&row("700")) == Some(2)
        },
    )
    .await;
    gate.release();
    let a = warm.await.expect("joins").expect("answers");
    let b = click.await.expect("joins").expect("answers");
    assert!(a.available && b.available);
    assert_eq!(
        table.asked().len(),
        sent_by_background + expected,
        "the background walk stopped where it was; the interactive one ran whole"
    );
    assert_eq!(flights.live(), 0);
}

#[tokio::test]
async fn a_cache_skipping_refresh_walks_on_its_own() {
    let expected = one_walk().await;
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    let flights = state.availability_refreshes.flights.clone();

    let page = spawn_lookup(&state, lookup("700", false));
    gate.asked().await;
    let mut refresh_args = lookup("700", false);
    refresh_args.bypass_cache = true;
    let sent_by_page = table.asked().len();
    let refresh = spawn_lookup(&state, refresh_args);
    crate::held::until("the refresh reaches the provider", || {
        table.asked().len() > sent_by_page
    })
    .await;
    assert_eq!(
        flights.waiting(&row("700")),
        Some(1),
        "the refresh did not join"
    );
    gate.release();
    page.await.expect("joins").expect("answers");
    refresh.await.expect("joins").expect("answers");
    assert_eq!(
        table.asked().len(),
        2 * expected,
        "a refresh asks the provider itself rather than taking a walk that read through the cache"
    );
}

#[tokio::test]
async fn warming_one_row_on_every_mount_walks_it_once() {
    let expected = one_walk().await;
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    let queue = state.availability_refreshes.warm_queue.clone();

    queue.push(&state, vec![lookup("700", false)]);
    gate.asked().await;
    queue.push(&state, vec![lookup("700", false)]);
    queue.push(&state, vec![lookup("700", false)]);
    assert_eq!(queue.queued(), 0, "a row being warmed is not queued again");
    gate.release();
    warm(Arc::clone(&state), Vec::new()).await;
    assert_eq!(table.asked().len(), expected, "three mounts, one walk");
}

#[tokio::test]
async fn the_warm_walks_one_row_at_a_time() {
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    let queue = state.availability_refreshes.warm_queue.clone();
    let flights = state.availability_refreshes.flights.clone();

    queue.push(&state, vec![lookup("700", false)]);
    queue.push(&state, vec![lookup("701", false), lookup("702", false)]);
    gate.asked().await;
    assert_eq!(flights.live(), 1, "one warm walk at a time");
    assert_eq!(queue.queued(), 2, "the rest wait their turn");
    drop(gate);
}

#[tokio::test]
async fn a_lookup_joins_the_row_the_warm_is_walking() {
    let expected = one_walk().await;
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    let queue = state.availability_refreshes.warm_queue.clone();
    let flights = state.availability_refreshes.flights.clone();

    queue.push(&state, vec![lookup("700", false)]);
    gate.asked().await;
    let probe = spawn_lookup(&state, lookup("700", true));
    crate::held::until("the probe joins the warm's walk", || {
        flights.waiting(&row("700")) == Some(2)
    })
    .await;
    gate.release();
    probe.await.expect("joins").expect("answers");
    warm(Arc::clone(&state), Vec::new()).await;
    assert_eq!(
        table.asked().len(),
        expected,
        "the warm and the probe, one walk"
    );
}

#[tokio::test]
async fn the_warm_queue_is_bounded() {
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    let queue = state.availability_refreshes.warm_queue.clone();

    queue.push(&state, vec![lookup("700", false)]);
    gate.asked().await;
    let more: Vec<AvailabilityArgs> = (0..WARM_QUEUE_MAX + 5)
        .map(|n| lookup(&format!("{}", 1000 + n), false))
        .collect();
    queue.push(&state, more);
    assert_eq!(queue.queued(), WARM_QUEUE_MAX);
    drop(gate);
}

#[tokio::test]
async fn a_lookup_after_a_refresh_wrote_the_row_does_not_take_an_older_walk() {
    // The detail page's lookup is out on a row it could not serve; a
    // click's cache-skipping refresh answers and writes the row
    // meanwhile. A lookup asked after that must not be handed the
    // older walk's answer — before walks were shared it read the
    // refreshed row, and it must still get an answer at least as new.
    let expected = one_walk().await;
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    let flights = state.availability_refreshes.flights.clone();

    let page = spawn_lookup(&state, lookup("700", false));
    gate.asked().await;
    let sent_before = table.asked().len();
    state.availability_refreshes.bump(&row("700"));
    let later = spawn_lookup(&state, lookup("700", false));
    crate::held::until(
        "the later lookup walks afresh, and the page's moves onto it",
        || flights.waiting(&row("700")) == Some(2) && table.asked().len() > sent_before,
    )
    .await;
    flights.assert_consistent();
    gate.release();
    page.await.expect("joins").expect("answers");
    later.await.expect("joins").expect("answers");
    assert_eq!(
        table.asked().len(),
        sent_before + expected,
        "the older walk ended where it was; the fresh one ran whole"
    );
}

#[tokio::test]
async fn a_background_lookup_after_a_refresh_starts_the_one_walk_the_page_moves_onto() {
    // The page's interactive walk set off before a refresh wrote the
    // row, and a background lookup comes next. The walk it starts in
    // the page's walk's place is the one the page moves onto: started
    // interactive, it is not displaced a second time when the page's
    // caller rejoins.
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    let flights = state.availability_refreshes.flights.clone();

    let page = spawn_lookup(&state, lookup("700", false));
    gate.asked().await;
    let first = flights
        .walk_id(&row("700"))
        .expect("the page's walk is out");
    state.availability_refreshes.bump(&row("700"));
    let probe = spawn_lookup(&state, lookup("700", true));
    crate::held::until("both callers wait on one interactive walk", || {
        flights.interactive(&row("700")) == Some(true) && flights.waiting(&row("700")) == Some(2)
    })
    .await;
    assert_eq!(
        flights.walk_id(&row("700")),
        Some(first + 1),
        "one walk replaced the page's, not two"
    );
    flights.assert_consistent();
    gate.release();
    page.await.expect("joins").expect("answers");
    probe.await.expect("joins").expect("answers");
    assert_eq!(flights.live(), 0);
}

fn spawn_in_background(
    state: &Arc<AppState>,
    args: AvailabilityArgs,
) -> tokio::task::JoinHandle<crate::error::Result<AvailabilityResponse>> {
    let state = Arc::clone(state);
    tokio::spawn(crate::meta::anilist_gate::in_background(async move {
        check_shared(&state, args).await
    }))
}

#[tokio::test]
async fn a_background_walk_runs_in_its_callers_anilist_class() {
    use crate::meta::anilist_gate::Class;
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    let flights = state.availability_refreshes.flights.clone();

    let warm = spawn_in_background(&state, lookup("700", true));
    crate::held::until("the walk has started", || {
        flights.class_of(&row("700")).is_some()
    })
    .await;
    assert_eq!(flights.class_of(&row("700")), Some(Class::Background));
    gate.release();
    warm.await.expect("joins").expect("answers");
}

#[tokio::test]
async fn a_walk_the_warm_starts_for_a_page_runs_interactive_at_anilist() {
    // The warm worker counts its AniList traffic as background. When
    // its lookup replaces a page's walk older than a refresh, the walk
    // it starts is the page's too, and runs interactive at AniList as
    // at the scraper gate.
    use crate::meta::anilist_gate::Class;
    let (hold, gate) = crate::held::gate();
    let table = carrying(Some(hold));
    let td = tempfile::tempdir().expect("td");
    let state = state_with(&td, &table);
    let flights = state.availability_refreshes.flights.clone();

    let page = spawn_lookup(&state, lookup("700", false));
    gate.asked().await;
    let first = flights
        .walk_id(&row("700"))
        .expect("the page's walk is out");
    state.availability_refreshes.bump(&row("700"));
    let warm = spawn_in_background(&state, lookup("700", true));
    crate::held::until("the replacement walk has started", || {
        flights.walk_id(&row("700")) == Some(first + 1) && flights.class_of(&row("700")).is_some()
    })
    .await;
    assert_eq!(flights.class_of(&row("700")), Some(Class::Interactive));
    gate.release();
    page.await.expect("joins").expect("answers");
    warm.await.expect("joins").expect("answers");
}
