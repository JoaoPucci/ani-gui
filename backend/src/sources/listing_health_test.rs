//! The source with a list of its own as a check asks it: what its
//! site's answer to a survey tells the source's health, counted as a
//! play's is.

use std::sync::Arc;

use super::*;
use crate::error::AniError;
use crate::offer::mode::decided;
use crate::offer::testing::{state_providing, NOWHERE};
use crate::provider_set::ProviderSet;
use crate::scraper::table_provider::{Answer, TableProvider};
use crate::scratch::Scratch;
use crate::sources::health::{self, Failure, Health, Outcome};
use crate::sources::{registry, Addressing, Filing, RequestClass, SourceId};

const MASTER: &str = "https://cdn.invalid/a-show/master.m3u8";
const ASKED_AS: ProviderId = ProviderSet::TEST_DEFAULT;

/// A site listing one show of two episodes, both playing in sub.
fn site() -> Arc<TableProvider> {
    Arc::new(TableProvider::one_show(
        "A Show",
        ("a-show-7", "A Show"),
        &[(7001, 1), (7002, 2)],
        &[7001, 7002],
        MASTER,
    ))
}

fn state(table: &Arc<TableProvider>) -> Scratch<Arc<AppState>> {
    state_providing(
        NOWHERE,
        decided(true),
        ProviderSet::for_tests().with_stub(Arc::clone(table)),
    )
}

fn source(state: &Arc<AppState>) -> ListingSource {
    let descriptor = registry::descriptors()
        .find(|d| d.addressing == Addressing::ByOwnListing)
        .expect("a source with a list of its own");
    ListingSource::new(Arc::clone(state), descriptor, ASKED_AS)
}

fn id() -> SourceId {
    registry::descriptors()
        .find(|d| d.addressing == Addressing::ByOwnListing)
        .expect("one")
        .id
}

fn show() -> ShowQuery {
    ShowQuery {
        kitsu_id: "7".to_string(),
        title: "A Show".to_string(),
        aliases: Vec::new(),
        mal_id: None,
        episode_count: Some(2),
        year: None,
        subtype: None,
        status: None,
        filing: Filing::Unread,
        episodes: Vec::new(),
    }
}

const fn cx(class: RequestClass, site: SiteAccess) -> Cx {
    Cx { class, site }
}

const OPEN: Cx = cx(RequestClass::ShowPage, SiteAccess::Open);
const CLOSED: Cx = cx(RequestClass::ShowPage, SiteAccess::Closed);

async fn surveyed(state: &Arc<AppState>, cx: &Cx) -> Result<Survey, SourceError> {
    source(state)
        .survey(cx, &show(), Audio::Sub, Ceiling::Count(2))
        .await
}

fn kept(state: &AppState) -> Health {
    health::kept(&state.cache_pool, id())
}

/// One miss recorded against the source, as a page its site could
/// not use leaves it.
fn missed_once(state: &AppState) {
    health::record(
        &state.cache_pool,
        id(),
        Outcome::Failed(Failure::InARow),
        crate::sources::facts::now(),
    );
    assert!(matches!(kept(state), Health::Up { misses: 1, .. }));
}

#[tokio::test]
async fn a_survey_its_site_does_not_answer_puts_the_source_down() {
    let table = Arc::new(TableProvider::unreachable());
    let state = state(&table);
    let failed = surveyed(&state, &OPEN).await;
    assert!(
        matches!(failed, Err(SourceError::Unreachable(_))),
        "{failed:?}"
    );
    assert!(
        matches!(kept(&state), Health::Down { .. }),
        "{:?}",
        kept(&state)
    );
}

#[tokio::test]
async fn a_survey_its_site_answers_clears_the_sources_misses() {
    let table = site();
    let state = state(&table);
    missed_once(&state);
    surveyed(&state, &OPEN).await.expect("the site answers");
    assert!(
        matches!(kept(&state), Health::Up { misses: 0, .. }),
        "{:?}",
        kept(&state)
    );
}

#[tokio::test]
async fn a_no_from_the_sites_list_is_an_answer_too() {
    let table = Arc::new(TableProvider::new().search_default(Vec::new()));
    let state = state(&table);
    missed_once(&state);
    let said = surveyed(&state, &OPEN).await;
    assert!(matches!(said, Err(SourceError::NotCarried)), "{said:?}");
    assert!(
        matches!(kept(&state), Health::Up { misses: 0, .. }),
        "{:?}",
        kept(&state)
    );
}

#[tokio::test]
async fn an_answer_that_settles_nothing_records_nothing() {
    // The site finds the show and lists nothing under it: a dead
    // listing, which says nothing either way.
    let table = Arc::new(
        TableProvider::new()
            .answering_as(ASKED_AS)
            .search_default(vec![crate::scraper::provider::BrowseHit {
                slug: "a-show-7".to_string(),
                title: "A Show".to_string(),
                kind: None,
                jname: None,
            }]),
    );
    let state = state(&table);
    missed_once(&state);
    let said = surveyed(&state, &OPEN).await;
    assert!(matches!(said, Err(SourceError::Inconclusive)), "{said:?}");
    assert!(!table.asked().is_empty(), "the site was never asked");
    assert!(
        matches!(kept(&state), Health::Up { misses: 1, .. }),
        "{:?}",
        kept(&state)
    );
}

#[tokio::test]
async fn a_survey_with_nothing_to_record_leaves_the_walks_claim_to_the_next_caller() {
    // A dead listing, held until a second caller waits on the same
    // walk.
    let (hold, gate) = crate::held::gate();
    let table = Arc::new(
        TableProvider::new()
            .answering_as(ASKED_AS)
            .search_default(vec![crate::scraper::provider::BrowseHit {
                slug: "a-show-7".to_string(),
                title: "A Show".to_string(),
                kind: None,
                jname: None,
            }])
            .holding(hold),
    );
    let state = state(&table);
    let surveying = {
        let state = Arc::clone(&state);
        tokio::spawn(async move { surveyed(&state, &OPEN).await })
    };
    gate.asked().await;
    let joining = {
        let state = Arc::clone(&state);
        let asked = question(&OPEN, &show(), Audio::Sub, Ceiling::Count(2));
        tokio::spawn(async move {
            crate::commands::availability_flight::check_shared_claiming(&state, asked).await
        })
    };
    let flights = state.availability_refreshes.flights.clone();
    let row = crate::commands::availability::cache_key("7", Audio::Sub.mode());
    crate::held::until("the second caller waits on the survey's walk", || {
        flights.waiting(&row) == Some(2)
    })
    .await;
    gate.release();

    let said = surveying.await.expect("the survey returns");
    assert!(matches!(said, Err(SourceError::Inconclusive)), "{said:?}");
    let joined = joining.await.expect("the lookup returns");
    // The survey has returned: had it taken the claim, it would be
    // taken now.
    assert!(
        joined.claim.take(),
        "the survey took a claim it had no use for"
    );
}

#[tokio::test]
async fn a_survey_answered_from_what_was_kept_records_nothing() {
    let table = site();
    let state = state(&table);
    surveyed(&state, &OPEN).await.expect("the site answers");
    let asked = table.asked().len();
    missed_once(&state);
    surveyed(&state, &OPEN).await.expect("the kept row answers");
    assert_eq!(table.asked().len(), asked, "the site was asked again");
    assert!(
        matches!(kept(&state), Health::Up { misses: 1, .. }),
        "{:?}",
        kept(&state)
    );
}

#[tokio::test]
async fn a_survey_closed_to_the_site_records_nothing() {
    let table = Arc::new(TableProvider::unreachable());
    let state = state(&table);
    missed_once(&state);
    let said = surveyed(&state, &CLOSED).await;
    assert!(matches!(said, Err(SourceError::Inconclusive)), "{said:?}");
    assert!(table.asked().is_empty());
    assert!(matches!(kept(&state), Health::Up { misses: 1, .. }));
}

#[tokio::test]
async fn a_failure_that_is_not_the_sites_records_nothing() {
    // A 404 answers about the one thing asked for.
    let table = Arc::new(TableProvider::refusing(404));
    let state = state(&table);
    missed_once(&state);
    let said = surveyed(&state, &OPEN).await;
    assert!(said.is_err(), "{said:?}");
    assert!(!table.asked().is_empty());
    assert!(
        matches!(kept(&state), Health::Up { misses: 1, .. }),
        "{:?}",
        kept(&state)
    );
}

#[tokio::test]
async fn a_paced_survey_out_of_time_records_nothing_and_two_waited_ones_put_the_source_down() {
    let timing_out =
        || Arc::new(TableProvider::new().search_default(Answer::fails(|| AniError::Timeout)));
    // The app's own pacing may have held a paced request.
    let table = timing_out();
    let state_paced = state(&table);
    let paced = cx(RequestClass::CardCheck, SiteAccess::Open);
    let said = surveyed(&state_paced, &paced).await;
    assert!(matches!(said, Err(SourceError::Unreachable(_))), "{said:?}");
    assert_eq!(kept(&state_paced), Health::default());

    let table = timing_out();
    let state_waited = state(&table);
    let said = surveyed(&state_waited, &OPEN).await;
    assert!(matches!(said, Err(SourceError::Unreachable(_))), "{said:?}");
    assert!(
        matches!(kept(&state_waited), Health::Up { slow: 1, .. }),
        "{:?}",
        kept(&state_waited)
    );
    let said = surveyed(&state_waited, &OPEN).await;
    assert!(matches!(said, Err(SourceError::Unreachable(_))), "{said:?}");
    assert!(
        matches!(kept(&state_waited), Health::Down { .. }),
        "{:?}",
        kept(&state_waited)
    );
}

#[tokio::test]
async fn a_card_check_its_site_does_not_answer_rests_nothing_and_a_viewers_survey_still_does() {
    // A card's check runs in the background: only what a viewer waits
    // on can rest a site.
    let table = Arc::new(TableProvider::unreachable());
    let state = state(&table);
    let card = cx(RequestClass::CardCheck, SiteAccess::Open);
    let said = surveyed(&state, &card).await;
    assert!(matches!(said, Err(SourceError::Unreachable(_))), "{said:?}");
    assert_eq!(kept(&state), Health::default());
    let said = surveyed(&state, &OPEN).await;
    assert!(matches!(said, Err(SourceError::Unreachable(_))), "{said:?}");
    assert!(
        matches!(kept(&state), Health::Down { .. }),
        "{:?}",
        kept(&state)
    );
}

fn episode(number: &str) -> EpisodeAsk {
    EpisodeAsk {
        episode: number.to_string(),
        audio: Audio::Sub,
        quality: "best".to_string(),
        version: None,
        captions: crate::sources::contract::Captions::default(),
        budget: crate::sources::contract::Budget::default(),
    }
}

#[tokio::test]
async fn a_prepared_play_its_site_does_not_answer_rests_nothing_and_a_viewers_play_still_does() {
    // A play the app prepares has nobody waiting on it: only what a
    // viewer waits on can rest a site.
    let table = Arc::new(TableProvider::unreachable());
    let state = state(&table);
    let prepared = cx(RequestClass::Preparing, SiteAccess::Open);
    let played = source(&state)
        .resolve(&prepared, &show(), &episode("1"))
        .await;
    assert!(
        matches!(played, Err(SourceError::Unreachable(_))),
        "{played:?}"
    );
    assert_eq!(kept(&state), Health::default());
    let viewer = cx(RequestClass::ViewerPlay, SiteAccess::Open);
    let played = source(&state)
        .resolve(&viewer, &show(), &episode("1"))
        .await;
    assert!(
        matches!(played, Err(SourceError::Unreachable(_))),
        "{played:?}"
    );
    assert!(
        matches!(kept(&state), Health::Down { .. }),
        "{:?}",
        kept(&state)
    );
}

#[tokio::test]
async fn a_card_check_and_a_viewers_survey_sharing_a_walk_its_site_does_not_answer_leave_the_source_down(
) {
    // The card's check goes out first. The viewer's survey takes its
    // walk over, and the card's waits on the viewer's. The walk's
    // failure leaves the card nothing to record: the viewer's survey
    // records it, and the source is down once that survey returns,
    // whichever returns first.
    let (hold, gate) = crate::held::gate();
    let table = Arc::new(TableProvider::unreachable().holding(hold));
    let state = state(&table);
    let card = {
        let state = Arc::clone(&state);
        tokio::spawn(async move {
            surveyed(&state, &cx(RequestClass::CardCheck, SiteAccess::Open)).await
        })
    };
    gate.asked().await;
    let viewer = {
        let state = Arc::clone(&state);
        tokio::spawn(async move { surveyed(&state, &OPEN).await })
    };
    let flights = state.availability_refreshes.flights.clone();
    let row = crate::commands::availability::cache_key("7", Audio::Sub.mode());
    crate::held::until(
        "the card's check and the viewer's survey wait on one walk",
        || flights.waiting(&row) == Some(2),
    )
    .await;
    gate.release();

    let said = card.await.expect("the card's check returns");
    assert!(matches!(said, Err(SourceError::Unreachable(_))), "{said:?}");
    let said = viewer.await.expect("the viewer's survey returns");
    assert!(matches!(said, Err(SourceError::Unreachable(_))), "{said:?}");
    assert!(
        matches!(kept(&state), Health::Down { .. }),
        "{:?}",
        kept(&state)
    );
}
