//! The show page, a check again and the batch read the listing
//! source's rows as a card does: a yes from it alone whose rows all
//! embed a page a source asked by number said it lacks is drawn as any
//! no. A series whose source asked by number lacks only the episode
//! the rows were read for holds that episode alone.

use super::tests::{page, seat, Fake, Says};
use super::*;
use crate::offer::embeds_fixture::{
    named, own_numbering, pokemon, pokemon_rows, series, series_first_rows,
};
use crate::offer::merge::{Reason, Withheld};
use crate::offer::resume::Span;
use crate::offer::testing::{state_switched, NOWHERE};
use crate::sources::facts::{now, ShowScope};
use crate::sources::{notes, Source};

fn again() -> Question {
    let mut asked = page();
    asked.released.bypass_cache = true;
    asked
}

/// Both sources asked by number saying no, and the listing source as
/// `listed`.
fn with(listed: Arc<Fake>) -> [Arc<Fake>; 3] {
    [
        Fake::numbered(0, Says::NotCarried),
        Fake::numbered(1, Says::NotCarried),
        listed,
    ]
}

async fn offered(asked: &Question, show: &Show, fakes: &[Arc<Fake>]) -> ShowOffer {
    let state = state_switched(NOWHERE, true);
    let seated: Vec<_> = fakes.iter().map(seat).collect();
    answer(&state, asked, show, &seated).await
}

/// What the page is told when every source says no.
async fn every_no(asked: &Question, show: &Show) -> ShowOffer {
    offered(asked, show, &with(Fake::listing(Says::NotCarried))).await
}

#[tokio::test]
async fn the_page_draws_the_film_as_any_no() {
    let show = pokemon(Some("finished"));
    let fakes = with(Fake::listing(Says::Reach(1)).embedding(1, &named(&pokemon_rows())));
    let got = offered(&page(), &show, &fakes).await;
    assert_eq!(got, every_no(&page(), &show).await);
    assert_eq!(fakes[2].embedded(), [SiteAccess::Open]);
}

#[tokio::test]
async fn a_check_again_draws_the_film_as_any_no() {
    let show = pokemon(Some("finished"));
    let fakes = with(Fake::listing(Says::Reach(1)).embedding(1, &named(&pokemon_rows())));
    let got = offered(&again(), &show, &fakes).await;
    assert_eq!(got, every_no(&again(), &show).await);
    assert_eq!(fakes[2].embedded(), [SiteAccess::Open]);
}

/// On a check again, a source asked by number whose site does not
/// answer is silent: the "no" it kept from before denies nothing, so
/// the yes stands and the rows are not read.
#[tokio::test]
async fn a_check_again_offers_the_film_when_a_source_asked_falls_silent() {
    let show = pokemon(Some("finished"));
    let fakes = [
        Fake::numbered(0, Says::Down).keeping(Audio::Sub, Says::NotCarried),
        Fake::numbered(1, Says::NotCarried),
        Fake::listing(Says::Reach(1)).embedding(1, &named(&pokemon_rows())),
    ];
    let got = offered(&again(), &show, &fakes).await;
    assert_eq!(got.episode_count, Some(1));
    assert_eq!(fakes[2].embedded(), []);
}

#[tokio::test]
async fn the_page_offers_the_film_when_a_row_embeds_another_form() {
    let show = pokemon(Some("finished"));
    let mut pages = pokemon_rows().to_vec();
    pages.push(own_numbering());
    let fakes = with(Fake::listing(Says::Reach(1)).embedding(1, &named(&pages)));
    let got = offered(&page(), &show, &fakes).await;
    assert_eq!(got.episode_count, Some(1));
}

#[tokio::test]
async fn the_page_offers_the_film_when_its_rows_could_not_be_read() {
    let show = pokemon(Some("finished"));
    let got = offered(&page(), &show, &with(Fake::listing(Says::Reach(1)))).await;
    assert_eq!(got.episode_count, Some(1));
}

#[tokio::test]
async fn the_page_offers_a_show_not_known_to_have_finished() {
    for status in [Some("current"), Some("upcoming"), None] {
        let show = pokemon(status);
        let fakes = with(Fake::listing(Says::Reach(1)).embedding(1, &named(&pokemon_rows())));
        let got = offered(&page(), &show, &fakes).await;
        assert_eq!(got.episode_count, Some(1), "{status:?}");
        assert_eq!(fakes[2].embedded(), [], "{status:?}");
    }
}

/// The batch asks no site: the rows are read from what the listing
/// source kept.
#[tokio::test]
async fn the_batch_says_no_from_kept_rows() {
    let state = state_switched(NOWHERE, true);
    let fakes = [
        Fake::numbered(0, Says::NotCarried).keeping(Audio::Sub, Says::NotCarried),
        Fake::numbered(1, Says::NotCarried).keeping(Audio::Sub, Says::NotCarried),
        Fake::listing(Says::Reach(1))
            .keeping(Audio::Sub, Says::Reach(1))
            .embedding(1, &named(&pokemon_rows())),
    ];
    let seated: Vec<_> = fakes.iter().map(seat).collect();
    let show = pokemon(Some("finished"));
    let got = kept_verdict(&state.cache_pool, &show, Audio::Sub, &seated).await;
    assert_eq!(got, Verdict::No);
    assert_eq!(fakes[2].embedded(), [SiteAccess::Closed]);
}

#[tokio::test]
async fn the_batch_says_yes_with_no_rows_kept() {
    let state = state_switched(NOWHERE, true);
    let fakes = [
        Fake::numbered(0, Says::NotCarried).keeping(Audio::Sub, Says::NotCarried),
        Fake::numbered(1, Says::NotCarried).keeping(Audio::Sub, Says::NotCarried),
        Fake::listing(Says::Reach(1)).keeping(Audio::Sub, Says::Reach(1)),
    ];
    let seated: Vec<_> = fakes.iter().map(seat).collect();
    let show = pokemon(Some("finished"));
    let got = kept_verdict(&state.cache_pool, &show, Audio::Sub, &seated).await;
    assert_eq!(got, Verdict::Yes);
}

/// A series the second source asked by number carries but noted its
/// first episode not there in: the listing source's rows for that
/// episode embed that source's page for it, so it is held, and the
/// rest still plays.
async fn series_offer(pages: Option<&[String]>) -> ShowOffer {
    let state = state_switched(NOWHERE, true);
    let second = Fake::numbered(1, Says::Reach(12));
    let scope = ShowScope::new(second.descriptor().id, "7", Audio::Sub);
    notes::note_not_there(&state.cache_pool, &scope, 1, now());
    let listed = Fake::listing(Says::Reach(12)).keeping(Audio::Sub, Says::Reach(12));
    let listed = match pages {
        Some(pages) => listed.embedding(1, &named(pages)),
        None => listed,
    };
    let seated = [
        seat(&Fake::numbered(0, Says::NotCarried)),
        seat(&second),
        seat(&listed),
    ];
    answer(&state, &page(), &series(Some("finished")), &seated).await
}

#[tokio::test]
async fn a_series_holds_the_one_episode_its_site_asked_by_number_lacks() {
    let got = series_offer(Some(&series_first_rows())).await;
    assert_eq!(got.episode_count, Some(0));
    assert_eq!(got.also_playable, [Span { from: 2, to: 12 }]);
    assert_eq!(
        got.withheld,
        [Withheld {
            from: 1,
            to: 1,
            reason: Reason::NotHostedYet,
        }]
    );
}

#[tokio::test]
async fn a_series_offers_that_episode_when_its_rows_embed_another_form() {
    let [first, _] = series_first_rows();
    let pages = [first, own_numbering()];
    let got = series_offer(Some(&pages)).await;
    assert_eq!(got.episode_count, Some(12));
    assert_eq!(got.withheld, []);
    let unread = series_offer(None).await;
    assert_eq!(unread.episode_count, Some(12));
}

/// A series every source asked by number says it does not carry: they
/// tell that from its first episode, so its rows speak for that episode
/// alone. It is held, and the rest is still offered.
#[tokio::test]
async fn a_series_no_source_by_number_carries_holds_only_its_first_episode() {
    let state = state_switched(NOWHERE, true);
    let listed = Fake::listing(Says::Reach(12))
        .keeping(Audio::Sub, Says::Reach(12))
        .embedding(1, &named(&series_first_rows()));
    let seated = [
        seat(&Fake::numbered(0, Says::NotCarried)),
        seat(&Fake::numbered(1, Says::NotCarried)),
        seat(&listed),
    ];
    let got = answer(&state, &page(), &series(Some("finished")), &seated).await;
    assert_eq!(got.also_playable, [Span { from: 2, to: 12 }]);
    assert_eq!(
        got.withheld,
        [Withheld {
            from: 1,
            to: 1,
            reason: Reason::NotHostedYet,
        }]
    );
}

/// On a check again, a listing source whose own site does not answer
/// is silent: it said nothing, so its rows are not read, and its view
/// is drawn as any silent source's.
#[tokio::test]
async fn a_check_again_leaves_a_silent_listing_source_unread() {
    let show = pokemon(Some("finished"));
    let silent = || Fake::listing(Says::Down).keeping(Audio::Sub, Says::Reach(1));
    let fakes = with(silent().embedding(1, &named(&pokemon_rows())));
    let got = offered(&again(), &show, &fakes).await;
    assert_eq!(fakes[2].embedded(), []);
    assert_eq!(got, offered(&again(), &show, &with(silent())).await);
}

/// The longer show every source asked by number says it does not
/// carry, its listing source keeping twelve episodes and rows for the
/// first that embed their pages.
fn longer_kept() -> [Arc<Fake>; 3] {
    [
        Fake::numbered(0, Says::NotCarried).keeping(Audio::Sub, Says::NotCarried),
        Fake::numbered(1, Says::NotCarried).keeping(Audio::Sub, Says::NotCarried),
        Fake::listing(Says::Reach(12))
            .keeping(Audio::Sub, Says::Reach(12))
            .embedding(1, &named(&series_first_rows())),
    ]
}

/// A card's offer leaves a longer show as its sources say: the first
/// episode's rows are not read for it, and it counts all it holds.
#[tokio::test]
async fn a_cards_offer_counts_a_longer_show_whole() {
    let fakes = longer_kept();
    let mut card = page();
    card.released.background = true;
    let got = offered(&card, &series(Some("finished")), &fakes).await;
    assert_eq!(got.episode_count, Some(12));
    assert_eq!(fakes[2].embedded(), []);
}

/// The batch counts a longer show as its sources kept it, rows unread.
#[tokio::test]
async fn the_batch_counts_a_longer_show_whole() {
    let state = state_switched(NOWHERE, true);
    let fakes = longer_kept();
    let seated: Vec<_> = fakes.iter().map(seat).collect();
    let got = kept_count(&state, &series(Some("finished")), Audio::Sub, &seated).await;
    assert_eq!(got, Some(12));
    assert_eq!(fakes[2].embedded(), []);
}
