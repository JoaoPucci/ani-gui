//! The plan of one play, at the asks section 4.3's table names.

use super::*;
use crate::sources::notes::Notes;
use crate::sources::registry::ORDER;
use crate::sources::{Audio, Budget, Captions, Filing};

const NOW: u64 = 10_000_000;

/// The show: twelve episodes, on MyAnimeList entry 99 alone.
pub(super) fn show() -> ShowQuery {
    ShowQuery {
        kitsu_id: "7".into(),
        title: "A Show".into(),
        aliases: Vec::new(),
        mal_id: Some(99),
        episode_count: Some(12),
        year: None,
        subtype: None,
        status: Some("finished".into()),
        filing: Filing::Alone,
        episodes: Vec::new(),
    }
}

pub(super) fn ask(episode: &str) -> EpisodeAsk {
    EpisodeAsk {
        episode: episode.into(),
        audio: Audio::Sub,
        quality: "best".into(),
        version: None,
        captions: Captions::default(),
        budget: Budget::default(),
    }
}

/// Every registered source, usable, with nothing noted.
pub(super) fn views() -> Vec<View> {
    ORDER
        .iter()
        .map(|id| View {
            id: *id,
            addressing: id.descriptor().addressing,
            usable: true,
            notes: Notes::default(),
        })
        .collect()
}

fn by_number() -> Vec<SourceId> {
    ORDER
        .iter()
        .copied()
        .filter(|id| id.descriptor().addressing == Addressing::ByTrackerNumber)
        .collect()
}

fn listing() -> Vec<SourceId> {
    ORDER
        .iter()
        .copied()
        .filter(|id| id.descriptor().addressing == Addressing::ByOwnListing)
        .collect()
}

fn asked(plan: &Plan) -> Vec<(SourceId, Which)> {
    plan.asked().map(|s| (s.source, s.which)).collect()
}

fn skipped(plan: &Plan, id: SourceId) -> Option<Skip> {
    plan.steps
        .iter()
        .find(|s| s.source == id)
        .and_then(|s| s.skip)
}

#[test]
fn a_whole_episode_asks_every_source_in_the_registrys_order() {
    let plan = plan(&ask("3"), &show(), &views(), NOW, Copies::FallBack);
    let order: Vec<_> = ORDER.iter().map(|id| (*id, Which::AsAsked)).collect();
    assert_eq!(asked(&plan), order);
}

#[test]
fn the_sources_asked_by_number_come_before_any_with_a_list() {
    let plan = plan(&ask("3"), &show(), &views(), NOW, Copies::FallBack);
    let order: Vec<_> = plan.asked().map(|s| s.source).collect();
    let numbered = by_number();
    assert_eq!(&order[..numbered.len()], numbered.as_slice());
}

#[test]
fn the_views_order_does_not_change_the_plans() {
    let mut reversed = views();
    reversed.reverse();
    assert_eq!(
        plan(&ask("3"), &show(), &reversed, NOW, Copies::FallBack),
        plan(&ask("3"), &show(), &views(), NOW, Copies::FallBack)
    );
}

#[test]
fn a_show_with_no_tracker_number_is_asked_of_the_sources_with_a_list() {
    let show = ShowQuery {
        mal_id: None,
        filing: Filing::NoEntry,
        ..show()
    };
    let plan = plan(&ask("3"), &show, &views(), NOW, Copies::FallBack);
    let expected: Vec<_> = listing()
        .into_iter()
        .map(|id| (id, Which::AsAsked))
        .collect();
    assert_eq!(asked(&plan), expected);
    for id in by_number() {
        assert_eq!(skipped(&plan, id), Some(Skip::CannotAddress));
    }
}

#[test]
fn a_show_whose_number_was_not_read_is_still_put_to_the_sources_asked_by_number() {
    let show = ShowQuery {
        mal_id: None,
        filing: Filing::Unread,
        ..show()
    };
    let plan = plan(&ask("3"), &show, &views(), NOW, Copies::FallBack);
    assert_eq!(plan.asked().count(), ORDER.len());
}

#[test]
fn an_extra_is_asked_of_the_sources_with_a_list() {
    let plan = plan(&ask("12.5"), &show(), &views(), NOW, Copies::FallBack);
    let expected: Vec<_> = listing()
        .into_iter()
        .map(|id| (id, Which::AsAsked))
        .collect();
    assert_eq!(asked(&plan), expected);
}

#[test]
fn an_episode_past_the_catalogues_count_is_asked_of_the_sources_with_a_list() {
    let plan = plan(&ask("13"), &show(), &views(), NOW, Copies::FallBack);
    let expected: Vec<_> = listing()
        .into_iter()
        .map(|id| (id, Which::AsAsked))
        .collect();
    assert_eq!(asked(&plan), expected);
    let uncounted = ShowQuery {
        episode_count: None,
        ..show()
    };
    let plan = super::plan(&ask("13"), &uncounted, &views(), NOW, Copies::FallBack);
    assert_eq!(plan.asked().count(), ORDER.len(), "no count, no past it");
}

#[test]
fn a_named_copy_is_asked_of_a_list_then_the_default_copy_of_every_source() {
    let named = EpisodeAsk {
        version: Some("Uncensored".into()),
        ..ask("3")
    };
    let plan = plan(&named, &show(), &views(), NOW, Copies::FallBack);
    let mut expected: Vec<_> = listing()
        .into_iter()
        .map(|id| (id, Which::AsAsked))
        .collect();
    expected.extend(ORDER.iter().map(|id| (*id, Which::Default)));
    assert_eq!(asked(&plan), expected);
}

#[test]
fn a_range_that_keeps_its_named_copy_asks_no_default() {
    let named = EpisodeAsk {
        version: Some("Uncensored".into()),
        ..ask("3")
    };
    let plan = plan(&named, &show(), &views(), NOW, Copies::KeepNamed);
    let expected: Vec<_> = listing()
        .into_iter()
        .map(|id| (id, Which::AsAsked))
        .collect();
    assert_eq!(asked(&plan), expected);
}

#[test]
fn a_source_that_cannot_be_asked_now_is_skipped_and_said_so() {
    let mut views = views();
    views[0].usable = false;
    let plan = plan(&ask("3"), &show(), &views, NOW, Copies::FallBack);
    assert_eq!(skipped(&plan, ORDER[0]), Some(Skip::Unusable));
    assert!(plan.skipped_unusable());
    assert_eq!(plan.asked().count(), ORDER.len() - 1);
}

#[test]
fn a_source_that_could_not_address_the_ask_is_not_counted_as_unusable() {
    let mut views = views();
    for view in &mut views {
        if view.addressing == Addressing::ByTrackerNumber {
            view.usable = false;
        }
    }
    let plan = plan(&ask("12.5"), &show(), &views, NOW, Copies::FallBack);
    assert!(!plan.skipped_unusable());
    for id in by_number() {
        assert_eq!(skipped(&plan, id), Some(Skip::CannotAddress));
    }
}

#[test]
fn not_there_within_the_hour_skips_and_past_it_asks() {
    let mut views = views();
    views[0].notes.not_there_at = Some(NOW - 3_599);
    let plan_now = plan(&ask("3"), &show(), &views, NOW, Copies::FallBack);
    assert_eq!(skipped(&plan_now, ORDER[0]), Some(Skip::NotThere));
    views[0].notes.not_there_at = Some(NOW - 3_600);
    let plan_later = plan(&ask("3"), &show(), &views, NOW, Copies::FallBack);
    assert_eq!(skipped(&plan_later, ORDER[0]), None);
}

#[test]
fn a_known_bad_file_skips_its_source() {
    let mut views = views();
    views[1].notes.bad_at = Some(NOW - 10);
    let plan = plan(&ask("3"), &show(), &views, NOW, Copies::FallBack);
    assert_eq!(skipped(&plan, ORDER[1]), Some(Skip::KnownBad));
    assert!(!plan.skipped_unusable());
}

#[test]
fn what_a_down_source_noted_says_more_than_that_it_is_down() {
    // Its note says it does not have the episode: being down changes
    // nothing about that, and the play is not "cannot be played right
    // now" on its account.
    let mut views = views();
    views[0].usable = false;
    views[0].notes.not_there_at = Some(NOW - 5);
    let plan = plan(&ask("3"), &show(), &views, NOW, Copies::FallBack);
    assert_eq!(skipped(&plan, ORDER[0]), Some(Skip::NotThere));
    assert!(!plan.skipped_unusable());
}

#[test]
fn a_named_copy_step_reads_no_note_of_the_numbered_file() {
    let named = EpisodeAsk {
        version: Some("Uncensored".into()),
        ..ask("3")
    };
    let mut views = views();
    for view in &mut views {
        view.notes.bad_at = Some(NOW - 10);
    }
    let plan = plan(&named, &show(), &views, NOW, Copies::FallBack);
    let expected: Vec<_> = listing()
        .into_iter()
        .map(|id| (id, Which::AsAsked))
        .collect();
    assert_eq!(asked(&plan), expected);
}

#[test]
fn a_range_started_on_the_named_copy_keeps_it() {
    assert_eq!(
        range_after_first(Some("Uncensored"), Which::AsAsked),
        (Some("Uncensored".to_string()), Copies::KeepNamed)
    );
}

#[test]
fn a_range_started_on_the_default_copy_keeps_that() {
    assert_eq!(
        range_after_first(Some("Uncensored"), Which::Default),
        (None, Copies::KeepNumbered)
    );
    assert_eq!(
        range_after_first(None, Which::AsAsked),
        (None, Copies::KeepNumbered)
    );
}

#[test]
fn a_range_whose_first_episode_names_a_copy_falls_back_to_the_numbered_one() {
    let named = EpisodeAsk {
        version: Some("Uncensored".into()),
        ..ask("3")
    };
    assert_eq!(
        plan(&named, &show(), &views(), NOW, Copies::KeepNumbered),
        plan(&named, &show(), &views(), NOW, Copies::FallBack)
    );
}

#[test]
fn a_source_asked_by_number_has_six_seconds() {
    let budget = budget(Addressing::ByTrackerNumber, false, true);
    assert_eq!(budget.total, Duration::from_secs(6));
    assert_eq!(budget.first_answer, None);
}

#[test]
fn a_source_with_a_list_heard_this_launch_has_twenty_seconds() {
    let budget = budget(Addressing::ByOwnListing, true, false);
    assert_eq!(budget.total, Duration::from_secs(20));
    assert_eq!(budget.first_answer, None);
}

#[test]
fn a_source_with_a_list_not_yet_heard_or_due_a_trial_must_answer_within_five() {
    for (heard, trial_due) in [(false, false), (true, true), (false, true)] {
        let budget = budget(Addressing::ByOwnListing, heard, trial_due);
        assert_eq!(budget.total, Duration::from_secs(20));
        assert_eq!(
            budget.first_answer,
            Some(Duration::from_secs(5)),
            "{heard} {trial_due}"
        );
    }
}
