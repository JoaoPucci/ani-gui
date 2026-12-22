//! A card's yes from hianime alone stands only while its rows embed a
//! page other than one the check heard a site asked by number say it
//! lacks. Pokemon BW2's rows both embed zokoanime's page by number, and
//! both sites asked by number said no: the card is a no.

use super::*;
use crate::offer::answer::tests::{seat, Fake, Says};
use crate::offer::embeds_fixture::{pokemon, OWN_NUMBERING, POKEMON_ROWS};
use crate::offer::testing::{state_switched, NOWHERE};

fn finished() -> ShowQuery {
    pokemon(Some("finished")).query
}

/// megaplay and zokoanime as each says, and hianime holding the film
/// and naming `pages` for it.
fn sources(megaplay: Says, zokoanime: Says, pages: &[&str]) -> [Arc<Fake>; 3] {
    [
        Fake::numbered(0, megaplay),
        Fake::numbered(1, zokoanime),
        Fake::listing(Says::Reach(1)).embedding(1, pages),
    ]
}

async fn verdict(show: &ShowQuery, fakes: &[Arc<Fake>; 3]) -> Verdict {
    let state = state_switched(NOWHERE, true);
    let seated: Vec<_> = fakes.iter().map(seat).collect();
    traverse_in(&state.cache_pool, show, Audio::Sub, &seated).await
}

#[tokio::test]
async fn rows_that_all_embed_a_page_both_sites_said_they_lack_are_a_no() {
    let fakes = sources(Says::NotCarried, Says::NotCarried, &POKEMON_ROWS);
    assert_eq!(verdict(&finished(), &fakes).await, Verdict::No);
    // A card's check nobody waits on may ask hianime for the rows.
    assert_eq!(fakes[2].embedded(), [SiteAccess::Open]);
}

#[tokio::test]
async fn a_row_embedding_another_form_leaves_the_yes() {
    let mut pages = POKEMON_ROWS.to_vec();
    pages.push(OWN_NUMBERING);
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
        let fakes = sources(Says::NotCarried, Says::NotCarried, &POKEMON_ROWS);
        let show = pokemon(status).query;
        assert_eq!(verdict(&show, &fakes).await, Verdict::Yes, "{status:?}");
        assert_eq!(fakes[2].embedded(), [], "{status:?}");
    }
}

/// The rows embed zokoanime's page, and zokoanime's site did not
/// answer: nothing says the page is missing.
#[tokio::test]
async fn a_site_whose_lack_was_not_heard_leaves_the_yes() {
    for zokoanime in [Says::Down, Says::Nothing] {
        let fakes = sources(Says::NotCarried, zokoanime, &POKEMON_ROWS);
        assert_eq!(
            verdict(&finished(), &fakes).await,
            Verdict::Yes,
            "{zokoanime:?}"
        );
    }
}

/// Neither site asked by number said no: hianime is not the only yes
/// heard against a no, and its rows are not read.
#[tokio::test]
async fn no_lack_heard_reads_no_rows() {
    let fakes = sources(Says::Down, Says::Nothing, &POKEMON_ROWS);
    assert_eq!(verdict(&finished(), &fakes).await, Verdict::Yes);
    assert_eq!(fakes[2].embedded(), []);
}

#[tokio::test]
async fn a_yes_from_a_site_asked_by_number_leaves_hianime_unasked() {
    let fakes = sources(Says::NotCarried, Says::Reach(1), &POKEMON_ROWS);
    assert_eq!(verdict(&finished(), &fakes).await, Verdict::Yes);
    assert_eq!(fakes[2].embedded(), []);
}
