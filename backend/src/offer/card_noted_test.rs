//! A card's yes stands only while what the source holds can be
//! played: a source whose every episode it holds was noted, within the
//! hour, as having nothing for it says no to the card until the note
//! runs out. Only a show known to have finished is held so.

use super::*;
use crate::offer::answer::tests::{seat, show, Fake, Says};
use crate::offer::testing::{state_switched, NOWHERE};
use crate::sources::facts::now;
use crate::sources::notes::{self, NOT_THERE_SECS};
use crate::sources::{Ceiling, Source};

fn noted(state: &AppState, source: &Fake, episode: u32, at: u64) {
    let scope = crate::sources::facts::ShowScope::new(source.descriptor().id, "7", Audio::Sub);
    notes::note_not_there(&state.cache_pool, &scope, episode, at);
}

fn single() -> ShowQuery {
    status(Ceiling::Count(1), Some("finished"))
}

fn status(ceiling: Ceiling, status: Option<&str>) -> ShowQuery {
    ShowQuery {
        status: status.map(str::to_string),
        ..show(ceiling).query
    }
}

#[tokio::test]
async fn a_yes_whose_every_episode_was_noted_not_there_is_a_no() {
    let state = state_switched(NOWHERE, true);
    let (first, second, listed) = (
        Fake::numbered(0, Says::NotCarried),
        Fake::numbered(1, Says::NotCarried),
        Fake::listing(Says::Reach(1)),
    );
    noted(&state, &listed, 1, now());
    let seated = [seat(&first), seat(&second), seat(&listed)];
    assert_eq!(
        traverse_in(&state.cache_pool, &single(), Audio::Sub, &seated).await,
        Verdict::No
    );
}

#[tokio::test]
async fn a_yes_noted_out_does_not_end_the_check_and_the_next_yes_stands() {
    let state = state_switched(NOWHERE, true);
    let (first, listed) = (
        Fake::numbered(0, Says::Reach(1)),
        Fake::listing(Says::Reach(1)),
    );
    noted(&state, &first, 1, now());
    let seated = [seat(&first), seat(&listed)];
    assert_eq!(
        traverse_in(&state.cache_pool, &single(), Audio::Sub, &seated).await,
        Verdict::Yes
    );
    assert_eq!(listed.sites(), [SiteAccess::Open]);
}

#[tokio::test]
async fn a_yes_with_an_episode_not_noted_stands() {
    let state = state_switched(NOWHERE, true);
    let listed = Fake::listing(Says::Reach(12));
    noted(&state, &listed, 1, now());
    assert_eq!(
        traverse_in(
            &state.cache_pool,
            &status(Ceiling::Count(12), Some("finished")),
            Audio::Sub,
            &[seat(&listed)]
        )
        .await,
        Verdict::Yes
    );
}

#[tokio::test]
async fn a_note_past_the_hour_leaves_the_yes() {
    let state = state_switched(NOWHERE, true);
    let listed = Fake::listing(Says::Reach(1));
    noted(&state, &listed, 1, now() - NOT_THERE_SECS);
    assert_eq!(
        traverse_in(&state.cache_pool, &single(), Audio::Sub, &[seat(&listed)]).await,
        Verdict::Yes
    );
}

#[tokio::test]
async fn a_source_with_no_note_is_asked_nothing_more() {
    let state = state_switched(NOWHERE, true);
    let listed = Fake::listing(Says::Reach(1));
    traverse_in(&state.cache_pool, &single(), Audio::Sub, &[seat(&listed)]).await;
    assert_eq!(listed.sites(), [SiteAccess::Open]);
}

#[tokio::test]
async fn a_yes_for_a_show_still_airing_stands_whatever_was_noted() {
    for kitsu in [Some("current"), Some("upcoming"), None] {
        let state = state_switched(NOWHERE, true);
        let listed = Fake::listing(Says::Reach(1));
        noted(&state, &listed, 1, now());
        let shown = status(Ceiling::Count(1), kitsu);
        assert_eq!(
            traverse_in(&state.cache_pool, &shown, Audio::Sub, &[seat(&listed)]).await,
            Verdict::Yes,
            "{kitsu:?}"
        );
    }
}
