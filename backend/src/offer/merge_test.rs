//! What of a show can be played, and how far, from sources built
//! here: one that reaches the end, one that stops short, one that
//! cannot be asked, one that lacks an episode in the middle.

use serde_json::json;

use super::*;
use crate::error::AniError;
use crate::offer::resume::{Other, Span};
use crate::sources::{SourceError, Survey, Version};

fn reaching(reach: u32) -> Facts {
    Facts::Carried(Holdings {
        reach: Some(reach),
        ..Holdings::default()
    })
}

fn lacking(reach: u32, absent: &[u32]) -> Facts {
    Facts::Carried(Holdings {
        reach: Some(reach),
        absent: absent.to_vec(),
        ..Holdings::default()
    })
}

fn listing(reach: u32, extras: &[&str]) -> Facts {
    Facts::Carried(Holdings {
        reach: Some(reach),
        extras: extras.iter().map(ToString::to_string).collect(),
        ..Holdings::default()
    })
}

/// A source that has the show and did not read how far it goes.
fn unread() -> Facts {
    Facts::Carried(Holdings::default())
}

fn usable(facts: Facts) -> SourceView {
    SourceView {
        standing: Standing::Usable,
        facts,
        pending: false,
    }
}

fn down(facts: Facts) -> SourceView {
    SourceView {
        standing: Standing::Unusable,
        facts,
        pending: false,
    }
}

fn still_out() -> SourceView {
    SourceView {
        standing: Standing::Usable,
        facts: Facts::Unknown,
        pending: true,
    }
}

fn asked(ceiling: Ceiling) -> Asked {
    Asked { ceiling }
}

fn held(from: u32, to: u32, reason: Reason) -> Withheld {
    Withheld { from, to, reason }
}

const FINISHED: Ceiling = Ceiling::Count(12);

#[test]
fn a_source_that_reaches_the_end_offers_the_whole_show() {
    let offer = merge(&asked(FINISHED), &[usable(reaching(12))]);
    assert!(offer.available);
    assert_eq!(offer.episode_count, Some(12));
    assert_eq!(offer.known_upto, Some(12));
    assert_eq!(offer.withheld, []);
    assert_eq!(offer.also_playable, []);
    assert_eq!(offer.unsettled, None);
    assert!(!offer.pending);
}

#[test]
fn the_count_offered_is_the_largest_among_the_sources_that_can_be_asked() {
    for views in [
        [usable(reaching(8)), usable(reaching(12))],
        [usable(reaching(12)), usable(reaching(8))],
    ] {
        let offer = merge(&asked(FINISHED), &views);
        assert_eq!(offer.episode_count, Some(12));
        assert_eq!(offer.withheld, []);
    }
}

#[test]
fn what_only_a_source_that_cannot_be_asked_holds_is_withheld_as_unreachable() {
    let offer = merge(&asked(FINISHED), &[usable(reaching(5)), down(reaching(12))]);
    assert!(offer.available);
    assert_eq!(offer.episode_count, Some(5));
    assert_eq!(offer.known_upto, Some(12));
    assert_eq!(offer.withheld, [held(6, 12, Reason::SourceUnreachable)]);
}

#[test]
fn an_episode_the_catalogue_counts_and_no_source_reaches_is_not_hosted_yet() {
    let offer = merge(&asked(Ceiling::Hint(9)), &[usable(reaching(8))]);
    assert_eq!(offer.episode_count, Some(8));
    assert_eq!(offer.known_upto, Some(9));
    assert_eq!(offer.withheld, [held(9, 9, Reason::NotHostedYet)]);
}

#[test]
fn with_no_hint_of_how_far_a_show_has_got_nothing_is_withheld_ahead() {
    let offer = merge(&asked(Ceiling::Unknown), &[usable(reaching(8))]);
    assert_eq!(offer.episode_count, Some(8));
    assert_eq!(offer.known_upto, Some(8));
    assert_eq!(offer.withheld, []);
}

#[test]
fn a_source_that_reaches_past_the_catalogues_count_is_believed() {
    // The hint is not held down to Kitsu's count, and neither is a
    // reach.
    let offer = merge(&asked(Ceiling::Hint(9)), &[usable(reaching(11))]);
    assert_eq!(offer.episode_count, Some(11));
    assert_eq!(offer.known_upto, Some(11));
    assert_eq!(offer.withheld, []);
}

#[test]
fn an_episode_missing_in_the_middle_ends_the_count_and_the_rest_is_listed_apart() {
    let offer = merge(&asked(FINISHED), &[usable(lacking(12, &[6]))]);
    assert_eq!(offer.episode_count, Some(5));
    assert_eq!(offer.also_playable, [Span { from: 7, to: 12 }]);
    assert_eq!(offer.withheld, [held(6, 6, Reason::NotHostedYet)]);
    assert_eq!(offer.known_upto, Some(12));
}

#[test]
fn an_episode_one_source_lacks_and_another_holds_is_no_gap() {
    let offer = merge(
        &asked(FINISHED),
        &[usable(lacking(12, &[6])), usable(reaching(8))],
    );
    assert_eq!(offer.episode_count, Some(12));
    assert_eq!(offer.also_playable, []);
    assert_eq!(offer.withheld, []);
}

#[test]
fn a_gap_only_a_source_that_cannot_be_asked_fills_is_withheld_as_unreachable() {
    let offer = merge(
        &asked(FINISHED),
        &[usable(lacking(12, &[6, 7])), down(reaching(6))],
    );
    assert_eq!(offer.episode_count, Some(5));
    assert_eq!(offer.also_playable, [Span { from: 8, to: 12 }]);
    assert_eq!(
        offer.withheld,
        [
            held(6, 6, Reason::SourceUnreachable),
            held(7, 7, Reason::NotHostedYet)
        ]
    );
}

#[test]
fn a_show_missing_its_first_episode_counts_none_and_lists_the_rest_apart() {
    let offer = merge(&asked(FINISHED), &[usable(lacking(12, &[1]))]);
    assert!(offer.available);
    assert_eq!(offer.episode_count, Some(0));
    assert_eq!(offer.also_playable, [Span { from: 2, to: 12 }]);
    assert_eq!(offer.withheld, [held(1, 1, Reason::NotHostedYet)]);
}

#[test]
fn a_show_every_source_denies_is_settled_as_not_playable() {
    let offer = merge(
        &asked(FINISHED),
        &[usable(Facts::NotCarried), usable(Facts::NotCarried)],
    );
    assert!(!offer.available);
    assert_eq!(offer.unsettled, None);
    assert_eq!(offer.episode_count, None);
    assert_eq!(offer.known_upto, Some(12));
    assert_eq!(offer.withheld, [held(1, 12, Reason::NotHostedYet)]);
}

#[test]
fn a_source_that_holds_nothing_in_the_audio_denies_the_show_as_not_carrying_it_does() {
    let offer = merge(
        &asked(FINISHED),
        &[usable(reaching(0)), usable(Facts::NotCarried)],
    );
    assert!(!offer.available);
    assert_eq!(offer.unsettled, None);
}

#[test]
fn a_denial_inferred_from_names_is_a_refusal_and_no_verdict() {
    for views in [
        vec![usable(Facts::NothingNamed)],
        vec![usable(Facts::NotCarried), usable(Facts::NothingNamed)],
    ] {
        let offer = merge(&asked(FINISHED), &views);
        assert!(!offer.available);
        assert_eq!(offer.unsettled, Some(Unsettled::Refused));
    }
}

#[test]
fn a_source_that_did_not_answer_leaves_the_show_unanswered() {
    let offer = merge(
        &asked(FINISHED),
        &[usable(Facts::NotCarried), usable(Facts::Unknown)],
    );
    assert!(!offer.available);
    assert_eq!(offer.unsettled, Some(Unsettled::Unanswered));
    // What the silent source may hold cannot be asked for now.
    assert_eq!(offer.withheld, [held(1, 12, Reason::SourceUnreachable)]);
}

#[test]
fn with_no_source_to_ask_nothing_is_said_of_the_show() {
    let offer = merge(&asked(FINISHED), &[]);
    assert!(!offer.available);
    assert_eq!(offer.unsettled, Some(Unsettled::Unanswered));
    assert_eq!(offer.withheld, []);
    assert_eq!(offer.known_upto, Some(12));
}

#[test]
fn a_show_only_a_source_that_cannot_be_asked_holds_is_unanswered_and_withheld() {
    let offer = merge(
        &asked(FINISHED),
        &[down(reaching(12)), usable(Facts::NotCarried)],
    );
    assert!(!offer.available);
    assert_eq!(offer.episode_count, None);
    assert_eq!(offer.unsettled, Some(Unsettled::Unanswered));
    assert_eq!(offer.withheld, [held(1, 12, Reason::SourceUnreachable)]);
}

#[test]
fn a_show_held_with_its_extent_unread_is_playable_with_no_count_and_withholds_nothing() {
    let offer = merge(&asked(FINISHED), &[usable(unread())]);
    assert!(offer.available);
    assert_eq!(offer.episode_count, None);
    assert_eq!(offer.withheld, []);
    assert_eq!(offer.known_upto, Some(12));
    // Beside a source that did read its reach, the count is that
    // reach, and the rest may still be on the unread one.
    let offer = merge(&asked(FINISHED), &[usable(reaching(5)), usable(unread())]);
    assert_eq!(offer.episode_count, Some(5));
    assert_eq!(offer.withheld, []);
}

#[test]
fn an_unread_extent_on_a_source_that_cannot_be_asked_is_withheld_as_unreachable() {
    let offer = merge(&asked(FINISHED), &[usable(reaching(5)), down(unread())]);
    assert_eq!(offer.episode_count, Some(5));
    assert_eq!(offer.withheld, [held(6, 12, Reason::SourceUnreachable)]);
}

/// A source asked for this answer whose site did not answer, with
/// what it kept from before.
fn silent(kept: Facts) -> SourceView {
    SourceView {
        standing: Standing::Silent,
        facts: kept,
        pending: false,
    }
}

#[test]
fn what_a_source_that_did_not_answer_kept_is_withheld_with_or_without_a_count() {
    // Withheld as far as it was known to go, with no count to go by
    // and past a count it outruns; past its reach, up to a count, it
    // may hold more.
    for (ceiling, upto) in [
        (Ceiling::Unknown, 12),
        (Ceiling::Count(10), 12),
        (FINISHED, 12),
        (Ceiling::Count(24), 24),
    ] {
        let offer = merge(
            &asked(ceiling),
            &[usable(reaching(8)), silent(reaching(12))],
        );
        assert!(offer.available, "{ceiling:?}");
        assert_eq!(offer.episode_count, Some(8), "{ceiling:?}");
        assert_eq!(offer.known_upto, Some(upto), "{ceiling:?}");
        assert_eq!(
            offer.withheld,
            [held(9, upto, Reason::SourceUnreachable)],
            "{ceiling:?}"
        );
    }
    // Nothing it kept is offered: its extras and copies wait for it
    // to answer.
    let offer = merge(&asked(Ceiling::Unknown), &[silent(listing(3, &["2.5"]))]);
    assert!(!offer.available);
    assert_eq!(offer.extra_episodes, Vec::<String>::new());
    assert_eq!(offer.withheld, [held(1, 3, Reason::SourceUnreachable)]);
}

#[test]
fn a_source_that_did_not_answer_makes_no_verdict_whatever_it_kept() {
    for kept in [
        Facts::NotCarried,
        Facts::NothingNamed,
        reaching(0),
        Facts::Unknown,
    ] {
        let offer = merge(
            &asked(FINISHED),
            &[usable(Facts::NotCarried), silent(kept.clone())],
        );
        assert!(!offer.available, "{kept:?}");
        assert_eq!(offer.unsettled, Some(Unsettled::Unanswered), "{kept:?}");
        assert_eq!(
            offer.withheld,
            [held(1, 12, Reason::SourceUnreachable)],
            "{kept:?}"
        );
    }
}

#[test]
fn while_a_reading_is_still_out_the_answer_says_so_and_withholds_nothing_it_may_fill() {
    let offer = merge(&asked(FINISHED), &[usable(reaching(5)), still_out()]);
    assert!(offer.pending);
    assert_eq!(offer.episode_count, Some(5));
    assert_eq!(offer.withheld, []);
    // What a source that cannot be asked holds is withheld whatever
    // the reading brings.
    let offer = merge(
        &asked(FINISHED),
        &[usable(reaching(5)), down(reaching(7)), still_out()],
    );
    assert_eq!(offer.withheld, [held(6, 7, Reason::SourceUnreachable)]);
}

#[test]
fn a_reading_still_out_withholds_nothing_whatever_the_source_said_before() {
    // The source's last word was that it stops at 5 and its site is
    // being read now: it may yet say it holds the rest, so none of
    // the rest is said to be hosted nowhere.
    for said_before in [reaching(5), Facts::NotCarried, Facts::NothingNamed] {
        let rereading = SourceView {
            facts: said_before.clone(),
            ..still_out()
        };
        let offer = merge(&asked(FINISHED), &[usable(reaching(3)), rereading]);
        assert!(offer.pending);
        assert!(
            offer
                .withheld
                .iter()
                .all(|run| run.reason != Reason::NotHostedYet),
            "{said_before:?}: {:?}",
            offer.withheld
        );
    }
}

#[test]
fn nothing_is_withheld_past_every_reach_on_a_show_with_no_count() {
    // A show the catalogue gives no count and no hint for: the list
    // of what is withheld stops at the furthest reach, since nothing
    // says the episodes past it exist.
    let offer = merge(&asked(Ceiling::Unknown), &[usable(reaching(8))]);
    assert_eq!(offer.known_upto, Some(8));
    assert_eq!(offer.withheld, []);
}

#[test]
fn a_reach_as_large_as_a_number_gets_is_read_without_overflow() {
    let offer = merge(&asked(Ceiling::Unknown), &[usable(reaching(u32::MAX))]);
    assert_eq!(offer.episode_count, Some(u32::MAX));
    assert_eq!(offer.known_upto, Some(u32::MAX));
    assert_eq!(offer.withheld, []);
}

#[test]
fn extras_are_those_of_the_sources_that_can_be_asked_in_the_order_of_their_numbers() {
    let offer = merge(
        &asked(FINISHED),
        &[
            usable(listing(12, &["12.5", "7.5"])),
            usable(listing(12, &["7.5", "0.5"])),
            down(listing(12, &["3.5"])),
        ],
    );
    assert_eq!(offer.extra_episodes, ["0.5", "7.5", "12.5"]);
}

#[test]
fn a_source_listing_only_an_extra_makes_the_show_playable() {
    let offer = merge(&asked(Ceiling::Unknown), &[usable(listing(0, &["0.5"]))]);
    assert!(offer.available);
    assert_eq!(offer.episode_count, Some(0));
    assert_eq!(offer.extra_episodes, ["0.5"]);
}

#[test]
fn copies_are_those_of_the_sources_that_can_be_asked_in_their_order() {
    let copy = |label: &str, in_audio| Version {
        label: label.to_string(),
        key: format!("a-show-{label}"),
        in_audio,
    };
    let with = |versions: Vec<Version>| {
        Facts::Carried(Holdings {
            reach: Some(12),
            versions,
            ..Holdings::default()
        })
    };
    let offer = merge(
        &asked(FINISHED),
        &[
            usable(with(vec![
                copy("standard", Some(true)),
                copy("uncensored", None),
            ])),
            down(with(vec![copy("director", Some(true))])),
        ],
    );
    assert_eq!(
        serde_json::to_value(&offer.versions).expect("serializable"),
        json!([
            { "kind": "standard", "show_key": "a-show-standard", "has_mode": true },
            { "kind": "uncensored", "show_key": "a-show-uncensored" },
        ])
    );
}

#[test]
fn an_answer_is_the_other_audios_kept_answer_only_when_it_is_a_verdict() {
    let as_other = |views: &[SourceView]| merge(&asked(FINISHED), views).as_other();
    assert_eq!(
        as_other(&[usable(reaching(7))]),
        Some(Other {
            available: true,
            count: Some(7)
        })
    );
    assert_eq!(
        as_other(&[usable(unread())]),
        Some(Other {
            available: true,
            count: None
        })
    );
    assert_eq!(
        as_other(&[usable(Facts::NotCarried)]),
        Some(Other {
            available: false,
            count: None
        })
    );
    // A refusal by name is never kept, and silence is no answer.
    assert_eq!(as_other(&[usable(Facts::NothingNamed)]), None);
    assert_eq!(as_other(&[usable(Facts::Unknown)]), None);
    assert_eq!(as_other(&[]), None);
}

#[test]
fn the_revision_marks_the_answer_and_not_whether_a_reading_is_out() {
    let one = merge(&asked(FINISHED), &[usable(reaching(5))]);
    let again = merge(&asked(FINISHED), &[usable(reaching(5))]);
    let waiting = merge(&asked(FINISHED), &[usable(reaching(5)), still_out()]);
    let more = merge(&asked(FINISHED), &[usable(reaching(6))]);
    assert_eq!(one.revision, again.revision);
    assert_ne!(one.revision, more.revision);
    assert_eq!(one.revision.len(), 16);
    assert!(one.revision.bytes().all(|b| b.is_ascii_hexdigit()));
    // The same facts with a reading out and with it landed empty.
    let landed = merge(
        &asked(FINISHED),
        &[
            usable(reaching(5)),
            SourceView {
                pending: false,
                ..still_out()
            },
        ],
    );
    assert_ne!(
        waiting.revision, landed.revision,
        "what is withheld changed"
    );
    // Where a reading out changes nothing else, the mark is the
    // same: the whole show plays with it out and with it landed.
    let pending_only = SourceView {
        pending: true,
        ..usable(reaching(12))
    };
    let whole = merge(&asked(FINISHED), &[usable(reaching(12))]);
    let rereading = merge(&asked(FINISHED), &[pending_only]);
    assert!(rereading.pending && !whole.pending);
    assert_eq!(rereading.revision, whole.revision);
}

#[test]
fn no_field_of_the_answer_names_a_source_and_its_reasons_are_stable_keys() {
    let offer = merge(
        &asked(FINISHED),
        &[usable(lacking(8, &[6])), down(reaching(10))],
    );
    let written = serde_json::to_value(&offer).expect("serializable");
    let mut fields: Vec<&str> = written
        .as_object()
        .expect("an object")
        .keys()
        .map(String::as_str)
        .collect();
    fields.sort_unstable();
    assert_eq!(
        fields,
        [
            "also_playable",
            "available",
            "episode_count",
            "extra_episodes",
            "known_upto",
            "pending",
            "revision",
            "withheld",
        ]
    );
    assert_eq!(
        written["withheld"],
        json!([
            { "from": 6, "to": 6, "reason": "source_unreachable" },
            { "from": 9, "to": 10, "reason": "source_unreachable" },
            { "from": 11, "to": 12, "reason": "not_hosted_yet" },
        ])
    );
    assert_eq!(written["also_playable"], json!([{ "from": 7, "to": 8 }]));
    let refused = merge(&asked(FINISHED), &[usable(Facts::NothingNamed)]);
    assert_eq!(
        serde_json::to_value(&refused).expect("serializable")["unsettled"],
        json!("refused")
    );
    let silent = merge(&asked(FINISHED), &[]);
    assert_eq!(
        serde_json::to_value(&silent).expect("serializable")["unsettled"],
        json!("unanswered")
    );
}

#[test]
fn what_a_source_answered_is_read_into_what_it_says_of_the_show() {
    let survey = Survey {
        reach: Some(12),
        extras: vec!["7.5".to_string()],
        versions: Vec::new(),
    };
    assert_eq!(
        Facts::of(&Ok(survey)),
        Facts::Carried(Holdings {
            reach: Some(12),
            absent: Vec::new(),
            extras: vec!["7.5".to_string()],
            versions: Vec::new(),
        })
    );
    assert_eq!(Facts::of(&Err(SourceError::NotCarried)), Facts::NotCarried);
    assert_eq!(
        Facts::of(&Err(SourceError::NothingNamed)),
        Facts::NothingNamed
    );
    for silent in [
        SourceError::Unreachable(AniError::Timeout),
        SourceError::Inconclusive,
        SourceError::NoSuchEpisode,
    ] {
        assert_eq!(Facts::of(&Err(silent)), Facts::Unknown);
    }
}

#[test]
fn the_sources_that_can_be_asked_reach_together_as_far_as_the_furthest() {
    assert_eq!(reach_together(&[]), None);
    assert_eq!(
        reach_together(&[usable(reaching(5)), usable(reaching(8)), down(reaching(12))]),
        Some(8)
    );
    assert_eq!(
        reach_together(&[usable(unread()), down(reaching(12))]),
        None
    );
    assert_eq!(reach_together(&[usable(Facts::NotCarried)]), None);
    // A source that holds nothing reaches nowhere.
    assert_eq!(reach_together(&[usable(reaching(0))]), None);
}

#[test]
fn something_is_playable_when_a_source_that_can_be_asked_holds_anything() {
    assert!(!anything_playable(&[]));
    assert!(!anything_playable(&[
        down(reaching(12)),
        usable(Facts::NotCarried)
    ]));
    assert!(!anything_playable(&[usable(reaching(0))]));
    assert!(anything_playable(&[usable(reaching(1))]));
    assert!(anything_playable(&[usable(unread())]));
    assert!(anything_playable(&[usable(listing(0, &["0.5"]))]));
}
