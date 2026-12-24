//! What a play found missing reaches the check: an episode every
//! source that holds it noted, within the hour, as having nothing for
//! it is held back rather than offered, on the show page, on a check
//! again and in the batch, until the note runs out. Only a show known
//! to have finished is held so: an episode of one still airing, or
//! whose status is not known, is offered whatever was noted.

use super::tests::{page, seat, show as any_show, Fake, Says};
use super::*;
use crate::offer::merge::{Reason, Withheld};
use crate::offer::testing::{state_switched, NOWHERE};
use crate::sources::facts::{now, ShowScope};
use crate::sources::notes::{self, NOT_THERE_SECS};
use crate::sources::{Ceiling, Source};

/// The show built for these tests: one episode, as a film or a
/// one-episode special is.
const SINGLE: Ceiling = Ceiling::Count(1);

/// The show built for these tests, as far as `ceiling`, finished.
fn show(ceiling: Ceiling) -> Show {
    shown(ceiling, Some("finished"))
}

/// The show built for these tests, as far as `ceiling`, with Kitsu's
/// `status`.
fn shown(ceiling: Ceiling, status: Option<&str>) -> Show {
    let mut show = any_show(ceiling);
    show.query.status = status.map(str::to_string);
    show
}

/// Kitsu's entry for the show as the app keeps it, with `status`: all
/// the batch has to go by, since it reads no catalogue.
fn kept_entry(state: &AppState, status: &str) {
    let body = format!(r#"{{"id":"7","status":"{status}"}}"#);
    let key = crate::commands::kitsu::anime_detail_key("7");
    crate::cache::meta_cache_put(&state.cache_pool, &key, &body, 3_600).expect("kept");
}

/// Note that `source` had nothing for `episode` of the show, at `at`.
fn noted(state: &AppState, source: &Fake, episode: u32, at: u64) {
    let scope = ShowScope::new(source.descriptor().id, "7", Audio::Sub);
    notes::note_not_there(&state.cache_pool, &scope, episode, at);
}

fn held(from: u32, to: u32) -> Withheld {
    Withheld {
        from,
        to,
        reason: Reason::NotHostedYet,
    }
}

fn again() -> Question {
    let mut asked = page();
    asked.released.bypass_cache = true;
    asked
}

#[tokio::test]
async fn an_episode_every_source_noted_not_there_within_the_hour_is_held_back() {
    let state = state_switched(NOWHERE, true);
    let (first, second, listed) = (
        Fake::numbered(0, Says::NotCarried),
        Fake::numbered(1, Says::NotCarried),
        Fake::listing(Says::Reach(1)),
    );
    noted(&state, &listed, 1, now());
    let seated = [seat(&first), seat(&second), seat(&listed)];
    let offer = answer(&state, &page(), &show(SINGLE), &seated).await;
    // The listing still lists the show, so the page is told the episode
    // exists and cannot be played now: drawn dimmed, to be checked again.
    assert_eq!(offer.episode_count, Some(0));
    assert_eq!(offer.also_playable, []);
    assert_eq!(offer.withheld, [held(1, 1)]);
}

#[tokio::test]
async fn a_check_again_reads_the_note_too() {
    let state = state_switched(NOWHERE, true);
    let listed = Fake::listing(Says::Reach(1));
    noted(&state, &listed, 1, now());
    let offer = answer(&state, &again(), &show(SINGLE), &[seat(&listed)]).await;
    assert_eq!(offer.episode_count, Some(0));
    assert_eq!(offer.withheld, [held(1, 1)]);
}

#[tokio::test]
async fn a_note_past_the_hour_offers_the_episode_again() {
    let state = state_switched(NOWHERE, true);
    let listed = Fake::listing(Says::Reach(1));
    noted(&state, &listed, 1, now() - NOT_THERE_SECS);
    let offer = answer(&state, &page(), &show(SINGLE), &[seat(&listed)]).await;
    assert_eq!(offer.episode_count, Some(1));
    assert_eq!(offer.withheld, []);
}

#[tokio::test]
async fn an_episode_another_source_holds_is_still_offered() {
    let state = state_switched(NOWHERE, true);
    let (numbered, listed) = (
        Fake::numbered(0, Says::Reach(1)),
        Fake::listing(Says::Reach(1)),
    );
    noted(&state, &listed, 1, now());
    let seated = [seat(&numbered), seat(&listed)];
    let offer = answer(&state, &page(), &show(SINGLE), &seated).await;
    assert_eq!(offer.episode_count, Some(1));
    assert_eq!(offer.withheld, []);
}

#[tokio::test]
async fn a_noted_episode_in_the_middle_is_a_gap_and_the_rest_still_plays() {
    let state = state_switched(NOWHERE, true);
    let listed = Fake::listing(Says::Reach(12));
    noted(&state, &listed, 5, now());
    let offer = answer(&state, &page(), &show(Ceiling::Count(12)), &[seat(&listed)]).await;
    assert_eq!(offer.episode_count, Some(4));
    assert_eq!(
        offer.also_playable,
        [crate::offer::resume::Span { from: 6, to: 12 }]
    );
    assert_eq!(offer.withheld, [held(5, 5)]);
}

fn batch() -> AvailabilityBatchArgs {
    AvailabilityBatchArgs {
        kitsu_ids: vec!["7".to_string()],
        mode: "sub".to_string(),
    }
}

#[tokio::test]
async fn the_batch_says_no_while_every_episode_a_yes_holds_is_noted_not_there() {
    let state = state_switched(NOWHERE, true);
    let on = crate::offer::mode::on_in(&state).await;
    let listed = Fake::listing(Says::Reach(1)).keeping(Audio::Sub, Says::Reach(1));
    kept_entry(&state, "finished");
    noted(&state, &listed, 1, now());
    let got = kept_verdicts_of(&state, on, &batch(), &[seat(&listed)]).await;
    assert_eq!(got.cached.get("7"), Some(&false));
    assert_eq!(got.playable_episode_counts.get("7"), None);
}

#[tokio::test]
async fn the_batch_still_says_yes_while_an_episode_a_yes_holds_is_not_noted() {
    let state = state_switched(NOWHERE, true);
    let on = crate::offer::mode::on_in(&state).await;
    let listed = Fake::listing(Says::Reach(12)).keeping(Audio::Sub, Says::Reach(12));
    kept_entry(&state, "finished");
    noted(&state, &listed, 1, now());
    let got = kept_verdicts_of(&state, on, &batch(), &[seat(&listed)]).await;
    assert_eq!(got.cached.get("7"), Some(&true));
}

#[tokio::test]
async fn the_batch_says_yes_again_once_the_note_runs_out() {
    let state = state_switched(NOWHERE, true);
    let on = crate::offer::mode::on_in(&state).await;
    let listed = Fake::listing(Says::Reach(1)).keeping(Audio::Sub, Says::Reach(1));
    kept_entry(&state, "finished");
    noted(&state, &listed, 1, now() - NOT_THERE_SECS);
    let got = kept_verdicts_of(&state, on, &batch(), &[seat(&listed)]).await;
    assert_eq!(got.cached.get("7"), Some(&true));
    assert_eq!(got.playable_episode_counts.get("7"), Some(&1));
}

#[tokio::test]
async fn an_episode_of_a_show_still_airing_is_offered_whatever_was_noted() {
    // On air, a premiere Kitsu still calls upcoming, a show announced
    // with no date, and one whose status is not known.
    for status in [Some("current"), Some("upcoming"), Some("tba"), None] {
        let state = state_switched(NOWHERE, true);
        let listed = Fake::listing(Says::Reach(1));
        noted(&state, &listed, 1, now());
        let offer = answer(&state, &page(), &shown(SINGLE, status), &[seat(&listed)]).await;
        assert_eq!(offer.episode_count, Some(1), "{status:?}");
        assert_eq!(offer.withheld, [], "{status:?}");
    }
}

#[tokio::test]
async fn a_finished_show_a_schedule_says_more_of_is_offered_whatever_was_noted() {
    let state = state_switched(NOWHERE, true);
    let listed = Fake::listing(Says::Reach(1));
    noted(&state, &listed, 1, now());
    let body = r#"{"aired":1,"next_episode":2,"next_airing_at":2000000000}"#;
    let key = format!("{}7", crate::cache::families::AIRING);
    crate::cache::meta_cache_put(&state.cache_pool, &key, body, 3_600).expect("kept");
    let offer = answer(&state, &page(), &show(SINGLE), &[seat(&listed)]).await;
    assert_eq!(offer.episode_count, Some(1));
}

#[tokio::test]
async fn the_batch_says_yes_for_a_show_still_airing() {
    for status in ["current", "upcoming"] {
        let state = state_switched(NOWHERE, true);
        let on = crate::offer::mode::on_in(&state).await;
        let listed = Fake::listing(Says::Reach(1)).keeping(Audio::Sub, Says::Reach(1));
        kept_entry(&state, status);
        noted(&state, &listed, 1, now());
        let got = kept_verdicts_of(&state, on, &batch(), &[seat(&listed)]).await;
        assert_eq!(got.cached.get("7"), Some(&true), "{status}");
        assert_eq!(got.playable_episode_counts.get("7"), Some(&1), "{status}");
    }
}

/// With no entry of Kitsu's kept, the batch does not know whether the
/// show has finished, which the card's check is told by the page: were
/// it finished, the note would make the yes a no. So the batch keeps no
/// verdict, and the card's check says which.
#[tokio::test]
async fn the_batch_leaves_a_noted_show_not_known_to_have_finished_to_its_card() {
    let state = state_switched(NOWHERE, true);
    let on = crate::offer::mode::on_in(&state).await;
    let listed = Fake::listing(Says::Reach(1)).keeping(Audio::Sub, Says::Reach(1));
    noted(&state, &listed, 1, now());
    let got = kept_verdicts_of(&state, on, &batch(), &[seat(&listed)]).await;
    assert_eq!(got.cached.get("7"), None);
    assert_eq!(got.playable_episode_counts.get("7"), None);
}

/// With no entry of Kitsu's kept and nothing noted, no rule could
/// make the yes a no: the batch keeps it.
#[tokio::test]
async fn the_batch_says_yes_for_a_show_not_known_to_have_finished_with_nothing_noted() {
    let state = state_switched(NOWHERE, true);
    let on = crate::offer::mode::on_in(&state).await;
    let listed = Fake::listing(Says::Reach(1)).keeping(Audio::Sub, Says::Reach(1));
    let got = kept_verdicts_of(&state, on, &batch(), &[seat(&listed)]).await;
    assert_eq!(got.cached.get("7"), Some(&true));
    assert_eq!(got.playable_episode_counts.get("7"), Some(&1));
}

/// The batch counts a finished show by the count Kitsu's kept entry
/// gives, as the card's answer does: a last episode noted not there is
/// left out of how far it plays.
#[tokio::test]
async fn the_batch_counts_a_finished_show_without_its_noted_last_episode() {
    let state = state_switched(NOWHERE, true);
    let on = crate::offer::mode::on_in(&state).await;
    let listed = Fake::listing(Says::Reach(12)).keeping(Audio::Sub, Says::Reach(12));
    let body = r#"{"id":"7","status":"finished","episode_count":12}"#;
    let key = crate::commands::kitsu::anime_detail_key("7");
    crate::cache::meta_cache_put(&state.cache_pool, &key, body, 3_600).expect("kept");
    noted(&state, &listed, 12, now());
    let got = kept_verdicts_of(&state, on, &batch(), &[seat(&listed)]).await;
    assert_eq!(got.cached.get("7"), Some(&true));
    assert_eq!(got.playable_episode_counts.get("7"), Some(&11));
}
