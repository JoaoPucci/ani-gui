//! A card's check: who is asked, in what order, and what the card is
//! told.

use super::*;
use crate::offer::answer::tests::{seat, show, Fake, Says};
use crate::offer::testing::{state_providing, NOWHERE};
use crate::sources::by_number::pacer::CARD_SPACING;
use crate::sources::by_number::site::Pages;
use crate::sources::by_number::testing::Timed;
use crate::sources::health::{self, Failure, Outcome};
use crate::sources::registry::{SourceId, ORDER};
use crate::sources::{Ceiling, Filing};

use SiteAccess::{Closed, Open};

fn finished() -> ShowQuery {
    show(Ceiling::Count(12)).query
}

fn down(source: &Arc<Fake>) -> Seated {
    Seated {
        standing: Standing::Unusable,
        ..seat(source)
    }
}

fn classes(source: &Fake) -> Vec<RequestClass> {
    source.put().into_iter().map(|(class, ..)| class).collect()
}

#[tokio::test]
async fn the_first_source_that_has_the_show_ends_the_check() {
    let first = Fake::numbered(0, Says::Reach(12));
    let second = Fake::numbered(1, Says::Reach(12));
    let listed = Fake::listing(Says::Reach(12));
    let seated = [seat(&first), seat(&second), seat(&listed)];
    assert_eq!(
        traverse(&finished(), Audio::Sub, &seated).await,
        Verdict::Yes
    );
    assert_eq!(first.sites(), [Open]);
    assert_eq!(classes(&first), [RequestClass::CardCheck]);
    assert!(second.put().is_empty() && listed.put().is_empty());

    // The second has it when the first does not.
    let first = Fake::numbered(0, Says::NotCarried);
    let second = Fake::numbered(1, Says::Unread);
    let listed = Fake::listing(Says::Reach(12));
    let seated = [seat(&first), seat(&second), seat(&listed)];
    assert_eq!(
        traverse(&finished(), Audio::Sub, &seated).await,
        Verdict::Yes
    );
    assert_eq!((first.sites(), second.sites()), (vec![Open], vec![Open]));
    assert!(listed.put().is_empty());
}

#[tokio::test]
async fn a_no_is_every_source_asked_in_turn_saying_no() {
    let first = Fake::numbered(0, Says::NotCarried);
    let second = Fake::numbered(1, Says::NotCarried);
    let listed = Fake::listing(Says::NothingNamed);
    let seated = [seat(&first), seat(&second), seat(&listed)];
    assert_eq!(
        traverse(&finished(), Audio::Sub, &seated).await,
        Verdict::No
    );
    for source in [&first, &second, &listed] {
        assert_eq!(source.sites(), [Open]);
        assert_eq!(classes(source), [RequestClass::CardCheck]);
    }
}

#[tokio::test]
async fn a_source_that_did_not_answer_keeps_a_no_from_being_said() {
    let first = Fake::numbered(0, Says::Down);
    let second = Fake::numbered(1, Says::NotCarried);
    let listed = Fake::listing(Says::NotCarried);
    let seated = [seat(&first), seat(&second), seat(&listed)];
    assert_eq!(
        traverse(&finished(), Audio::Sub, &seated).await,
        Verdict::NotKnown
    );
    // The rest are still asked: one of them may have it.
    assert_eq!(listed.sites(), [Open]);

    let nothing = Fake::numbered(0, Says::Nothing);
    let seated = [seat(&nothing), seat(&second), seat(&listed)];
    assert_eq!(
        traverse(&finished(), Audio::Sub, &seated).await,
        Verdict::NotKnown
    );
}

#[tokio::test]
async fn a_check_that_could_reach_no_source_it_asked_says_so() {
    let first = Fake::numbered(0, Says::Down);
    let second = Fake::numbered(1, Says::Down);
    let listed = Fake::listing(Says::Down);
    let seated = [seat(&first), seat(&second), seat(&listed)];
    assert_eq!(
        traverse(&finished(), Audio::Sub, &seated).await,
        Verdict::Unreached
    );
    assert_eq!(listed.sites(), [Open]);

    // One that answered, even with a no, is a site that answers.
    let answering = Fake::listing(Says::NotCarried);
    let seated = [seat(&first), seat(&second), seat(&answering)];
    assert_eq!(
        traverse(&finished(), Audio::Sub, &seated).await,
        Verdict::NotKnown
    );

    // One resting (or switched off) is not tried: the ones that were
    // could not be reached all the same.
    let rested = Fake::listing(Says::Reach(12));
    let seated = [down(&first), seat(&second), down(&rested)];
    assert_eq!(
        traverse(&finished(), Audio::Sub, &seated).await,
        Verdict::Unreached
    );
    assert_eq!(rested.sites(), [Closed]);

    // A no it kept while resting is an answer: not known.
    let kept_no = Fake::listing(Says::Reach(12)).keeping(Audio::Sub, Says::NotCarried);
    let seated = [seat(&first), seat(&second), down(&kept_no)];
    assert_eq!(
        traverse(&finished(), Audio::Sub, &seated).await,
        Verdict::NotKnown
    );

    // With every one resting, none was tried, and nothing says the
    // sites are out of reach.
    let seated = [down(&first), down(&rested)];
    assert_eq!(
        traverse(&finished(), Audio::Sub, &seated).await,
        Verdict::NotKnown
    );
}

#[tokio::test]
async fn a_source_that_cannot_be_asked_is_read_for_what_it_kept_and_never_asked() {
    let kept_no = Fake::numbered(0, Says::Reach(12)).keeping(Audio::Sub, Says::NotCarried);
    let second = Fake::numbered(1, Says::NotCarried);
    let listed = Fake::listing(Says::NotCarried);
    let seated = [down(&kept_no), seat(&second), seat(&listed)];
    // Its kept "no" stands for as long as it is kept.
    assert_eq!(
        traverse(&finished(), Audio::Sub, &seated).await,
        Verdict::No
    );
    assert_eq!(kept_no.sites(), [Closed]);

    // What it kept of the show cannot be played while it cannot be
    // asked, and nothing it kept says so: not known.
    for kept in [None, Some(Says::Reach(12))] {
        let source = Fake::numbered(0, Says::Reach(12));
        let source = match kept {
            Some(says) => source.keeping(Audio::Sub, says),
            None => source,
        };
        let seated = [down(&source), seat(&second), seat(&listed)];
        assert_eq!(
            traverse(&finished(), Audio::Sub, &seated).await,
            Verdict::NotKnown,
            "{kept:?}"
        );
        assert_eq!(source.sites(), [Closed]);
    }
}

#[tokio::test]
async fn a_show_with_no_number_is_asked_of_the_list_alone() {
    let first = Fake::numbered(0, Says::Reach(12));
    let listed = Fake::listing(Says::Reach(3));
    let no_number = ShowQuery {
        mal_id: None,
        filing: Filing::NoEntry,
        ..finished()
    };
    let seated = [seat(&first), seat(&listed)];
    assert_eq!(
        traverse(&no_number, Audio::Sub, &seated).await,
        Verdict::Yes
    );
    assert!(first.put().is_empty());
    assert_eq!(listed.sites(), [Open]);

    // With no list switched on, nobody was asked, and nobody said no.
    assert_eq!(
        traverse(&no_number, Audio::Sub, &[seat(&first)]).await,
        Verdict::NotKnown
    );
}

#[tokio::test]
async fn the_audio_asked_is_the_cards() {
    let first = Fake::numbered(0, Says::Reach(12));
    traverse(&finished(), Audio::Dub, &[seat(&first)]).await;
    assert_eq!(first.put(), [(RequestClass::CardCheck, Open, Audio::Dub)]);
}

/// A state with `site` stood in for every source asked by number, the
/// switch on, and the shows `kitsu_ids` each alone on its own entry
/// as far as the app has kept it, so that no catalogue is asked.
fn placed_state(site: &Arc<Timed>, kitsu_ids: &[u32]) -> crate::scratch::Scratch<Arc<AppState>> {
    let mut providers = crate::provider_set::ProviderSet::for_tests();
    for id in ORDER {
        providers = providers.with_site(*id, Arc::clone(site) as Arc<dyn Pages>);
    }
    let state = state_providing(NOWHERE, crate::offer::mode::decided(true), providers);
    for id in kitsu_ids {
        crate::cache::meta_cache_put(
            &state.cache_pool,
            &format!("{}{id}", crate::cache::families::KITSU_EXTERNAL_IDS),
            &serde_json::json!({ "mal": id, "anilist": id, "cover": true }).to_string(),
            3600,
        )
        .expect("seed the number");
        crate::cache::meta_cache_put(
            &state.cache_pool,
            &format!("{}{id}:m{id}", crate::cache::families::FOUNDATION_FILING),
            "\"Alone\"",
            3600,
        )
        .expect("seed the filing");
    }
    state
}

fn card(kitsu_id: u32) -> AvailabilityArgs {
    AvailabilityArgs {
        title: format!("Show {kitsu_id}"),
        mode: "sub".to_string(),
        alt_titles: Vec::new(),
        episode_count: Some(12),
        year: None,
        subtype: None,
        kitsu_id: Some(kitsu_id.to_string()),
        status: Some("finished".to_string()),
        background: true,
        bypass_cache: false,
    }
}

#[tokio::test(start_paused = true)]
async fn cards_checked_at_once_ask_a_site_at_its_pace_for_cards() {
    let site = Arc::new(Timed::default());
    let state = placed_state(&site, &[1, 2, 3]);
    let on = crate::offer::mode::on_in(&state).await;
    let (a, b, c) = (card(1), card(2), card(3));
    let verdicts = tokio::join!(
        check(&state, on, &a),
        check(&state, on, &b),
        check(&state, on, &c),
    );
    assert_eq!(verdicts, (Verdict::Yes, Verdict::Yes, Verdict::Yes));
    let reached = site.reached();
    assert_eq!(reached.len(), 3, "{reached:?}");
    assert!(
        reached
            .windows(2)
            .all(|pair| pair[1] - pair[0] >= CARD_SPACING),
        "{reached:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn a_card_runs_no_trial_of_a_source_due_one() {
    let site = Arc::new(Timed::default());
    let state = placed_state(&site, &[1]);
    let first = ORDER[0];
    // Down long enough ago that its trial is due.
    health::record(
        &state.cache_pool,
        first,
        Outcome::Failed(Failure::AtOnce),
        crate::sources::facts::now() - health::backoff(1) - 1,
    );
    let on = crate::offer::mode::on_in(&state).await;
    let seated = crate::offer::standing::seated_for_cards(&state, on);
    let standing: Vec<(SourceId, Standing)> = seated
        .iter()
        .map(|seat| (seat.source.descriptor().id, seat.standing))
        .collect();
    assert!(
        standing.contains(&(first, Standing::Unusable)),
        "{standing:?}"
    );
    // The next source still has it.
    assert_eq!(check(&state, on, &card(1)).await, Verdict::Yes);
    assert_eq!(site.reached().len(), 1);
}

/// Nobody waits on a card. What it asks of AniList, for the show's
/// number or for who else is filed on its entry, counts against the
/// background share of AniList's budget and leaves the requests held
/// for what the user is looking at, whichever route asked it.
#[tokio::test(start_paused = true)]
async fn a_cards_check_counts_as_background_wherever_it_is_asked() {
    let site = Arc::new(Timed::default());
    let state = placed_state(&site, &[1]);
    let on = crate::offer::mode::on_in(&state).await;
    assert_eq!(check(&state, on, &card(1)).await, Verdict::Yes);
    assert_eq!(
        site.classes(),
        [crate::meta::anilist_gate::Class::Background]
    );
}

#[test]
fn what_the_card_was_handed_fills_only_what_was_not_read() {
    let ask = crate::foundation::Ask {
        kitsu_id: "1",
        title: "Show 1",
        aliases: &[],
        episode: None,
    };
    let mut args = card(1);
    args.year = Some(2019);
    args.subtype = Some("TV".to_string());
    args.status = Some("current".to_string());
    args.episode_count = Some(24);

    // Nothing read: the card's own word on each reaches the sources,
    // the status among them, which sets how long a source with a list of its own keeps a row.
    let unread = handed(crate::foundation::Show::unread(&ask), &args).query;
    assert_eq!(unread.year, Some(2019));
    assert_eq!(unread.subtype.as_deref(), Some("TV"));
    assert_eq!(unread.status.as_deref(), Some("current"));
    assert_eq!(unread.episode_count, Some(24));

    // What was read stands.
    let mut read = crate::foundation::Show::unread(&ask);
    read.query.year = Some(2001);
    read.query.subtype = Some("movie".to_string());
    read.query.status = Some("finished".to_string());
    read.query.episode_count = Some(1);
    let read = handed(read, &args).query;
    assert_eq!(read.year, Some(2001));
    assert_eq!(read.subtype.as_deref(), Some("movie"));
    assert_eq!(read.status.as_deref(), Some("finished"));
    assert_eq!(read.episode_count, Some(1));
}

#[test]
fn a_card_asks_the_dub_only_when_it_says_dub() {
    for (mode, audio) in [
        ("dub", Audio::Dub),
        ("sub", Audio::Sub),
        ("", Audio::Sub),
        ("DUB", Audio::Sub),
    ] {
        let mut args = card(1);
        args.mode = mode.to_string();
        assert_eq!(audio_of(&args), audio, "{mode:?}");
    }
}

/// Diagnostics counts what each source asked told a card: the first
/// source with the show is counted, and nobody after it, who was not
/// asked.
#[tokio::test(start_paused = true)]
async fn what_each_source_told_a_card_is_counted_for_it() {
    use crate::sources::verdicts::{cards_kept, CardCounts};
    let site = Arc::new(Timed::default());
    let state = placed_state(&site, &[1, 2]);
    let on = crate::offer::mode::on_in(&state).await;
    assert_eq!(check(&state, on, &card(1)).await, Verdict::Yes);
    assert_eq!(check(&state, on, &card(2)).await, Verdict::Yes);
    assert_eq!(
        cards_kept(&state.cache_pool, ORDER[0]),
        CardCounts {
            yes: 2,
            ..CardCounts::default()
        }
    );
    for id in &ORDER[1..] {
        assert_eq!(cards_kept(&state.cache_pool, *id), CardCounts::default());
    }
}
