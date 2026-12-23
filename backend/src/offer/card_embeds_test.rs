//! A card's yes from the listing source alone stands only while its
//! rows embed a page other than one the check heard a source asked by
//! number say it lacks. Pokemon BW2's rows both embed the second
//! source's page by number, and both sources asked by number said no:
//! the card is a no.

use super::*;
use crate::offer::answer::tests::{seat, Fake, Says};
use crate::offer::embeds_fixture::{named, own_numbering, pokemon, pokemon_rows};
use crate::offer::testing::{state_switched, NOWHERE};

fn finished() -> ShowQuery {
    pokemon(Some("finished")).query
}

/// The sources asked by number as each says, and the listing source
/// holding the film and naming `pages` for it.
fn sources(first: Says, second: Says, pages: &[String]) -> [Arc<Fake>; 3] {
    [
        Fake::numbered(0, first),
        Fake::numbered(1, second),
        Fake::listing(Says::Reach(1)).embedding(1, &named(pages)),
    ]
}

async fn verdict(show: &ShowQuery, fakes: &[Arc<Fake>; 3]) -> Verdict {
    let state = state_switched(NOWHERE, true);
    let seated: Vec<_> = fakes.iter().map(seat).collect();
    traverse_in(&state.cache_pool, show, Audio::Sub, &seated).await
}

#[tokio::test]
async fn rows_that_all_embed_a_page_both_sites_said_they_lack_are_a_no() {
    let fakes = sources(Says::NotCarried, Says::NotCarried, &pokemon_rows());
    assert_eq!(verdict(&finished(), &fakes).await, Verdict::No);
    // A card's check nobody waits on may ask the listing source's site
    // for the rows.
    assert_eq!(fakes[2].embedded(), [SiteAccess::Open]);
}

#[tokio::test]
async fn a_row_embedding_another_form_leaves_the_yes() {
    let mut pages = pokemon_rows().to_vec();
    pages.push(own_numbering());
    let fakes = sources(Says::NotCarried, Says::NotCarried, &pages);
    assert_eq!(verdict(&finished(), &fakes).await, Verdict::Yes);
}

#[tokio::test]
async fn rows_that_could_not_be_read_leave_the_yes() {
    let fakes = [
        Fake::numbered(0, Says::NotCarried),
        Fake::numbered(1, Says::NotCarried),
        Fake::listing(Says::Reach(1)),
    ];
    assert_eq!(verdict(&finished(), &fakes).await, Verdict::Yes);
    assert_eq!(fakes[2].embedded(), [SiteAccess::Open]);
}

#[tokio::test]
async fn a_show_not_known_to_have_finished_keeps_its_yes_and_is_not_read() {
    for status in [Some("current"), Some("upcoming"), None] {
        let fakes = sources(Says::NotCarried, Says::NotCarried, &pokemon_rows());
        let show = pokemon(status).query;
        assert_eq!(verdict(&show, &fakes).await, Verdict::Yes, "{status:?}");
        assert_eq!(fakes[2].embedded(), [], "{status:?}");
    }
}

/// The rows embed the second source's page, and its site did not
/// answer: nothing says the page is missing.
#[tokio::test]
async fn a_site_whose_lack_was_not_heard_leaves_the_yes() {
    for second in [Says::Down, Says::Nothing] {
        let fakes = sources(Says::NotCarried, second, &pokemon_rows());
        assert_eq!(
            verdict(&finished(), &fakes).await,
            Verdict::Yes,
            "{second:?}"
        );
    }
}

/// Neither source asked by number said no: the listing source is not
/// the only yes heard against a no, and its rows are not read.
#[tokio::test]
async fn no_lack_heard_reads_no_rows() {
    let fakes = sources(Says::Down, Says::Nothing, &pokemon_rows());
    assert_eq!(verdict(&finished(), &fakes).await, Verdict::Yes);
    assert_eq!(fakes[2].embedded(), []);
}

#[tokio::test]
async fn a_yes_from_a_source_asked_by_number_leaves_the_listing_source_unasked() {
    let fakes = sources(Says::NotCarried, Says::Reach(1), &pokemon_rows());
    assert_eq!(verdict(&finished(), &fakes).await, Verdict::Yes);
    assert_eq!(fakes[2].embedded(), []);
}

/// A series every source asked by number says it does not carry keeps
/// its card's yes: they tell that from its first episode, which the
/// rows speak for alone. Nothing is read for it.
#[tokio::test]
async fn a_series_keeps_its_yes_and_is_not_read() {
    let show = crate::offer::embeds_fixture::series(Some("finished")).query;
    let fakes = [
        Fake::numbered(0, Says::NotCarried),
        Fake::numbered(1, Says::NotCarried),
        Fake::listing(Says::Reach(12)).embedding(
            1,
            &named(&crate::offer::embeds_fixture::series_first_rows()),
        ),
    ];
    assert_eq!(verdict(&show, &fakes).await, Verdict::Yes);
    assert_eq!(fakes[2].embedded(), []);
}
