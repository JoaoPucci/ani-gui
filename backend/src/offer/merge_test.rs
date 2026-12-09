//! What of a show can be played, and how far, from sources built
//! here: one that reaches the end, one that stops short, one that
//! cannot be asked, one that lacks an episode in the middle.

use serde_json::json;

use super::*;
use crate::error::AniError;
use crate::offer::resume::{OtherAudio, Span};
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
    Asked {
        place: Place::default(),
        kitsu_count: None,
        ceiling,
        other_audio: None,
    }
}

fn watched(last: f64, ceiling: Ceiling) -> Asked {
    Asked {
        place: Place {
            last_watched: Some(last),
            ..Place::default()
        },
        ..asked(ceiling)
    }
}

fn playing(episode: f64, ceiling: Ceiling) -> Asked {
    Asked {
        place: Place {
            playing: Some(episode),
            ..Place::default()
        },
        ..asked(ceiling)
    }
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
fn continues_episode_past_every_reach_is_marked_and_nothing_is_listed_for_it() {
    // History leads past what any source holds, on a show the
    // catalogue gives no count and no hint for. Continue's episode
    // is not moved, and it cannot be played: every source answered
    // and none holds it. The list of what is withheld still stops at
    // the furthest reach, since nothing says the episodes between
    // exist.
    let place = Place {
        last_watched: Some(20.0),
        left_part_way: true,
        playing: None,
    };
    let asked = Asked {
        place,
        ..asked(Ceiling::Unknown)
    };
    let offer = merge(&asked, &[usable(reaching(8))]);
    assert_eq!(
        offer.resume,
        Resume {
            episode: 20.0,
            withheld: Some(Reason::NotHostedYet),
        }
    );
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
fn continue_goes_to_the_episode_history_leads_to_and_says_when_it_cannot_play() {
    // Into a gap: the gap's episode, marked, and never the one after.
    let offer = merge(&watched(5.0, FINISHED), &[usable(lacking(12, &[6]))]);
    assert_eq!(
        offer.resume,
        Resume {
            episode: 6.0,
            withheld: Some(Reason::NotHostedYet)
        }
    );
    // To an episode that aired and no source has yet.
    let offer = merge(&watched(8.0, Ceiling::Hint(9)), &[usable(reaching(8))]);
    assert_eq!(
        offer.resume,
        Resume {
            episode: 9.0,
            withheld: Some(Reason::NotHostedYet)
        }
    );
    // To an episode only a source that cannot be asked holds.
    let offer = merge(
        &watched(5.0, FINISHED),
        &[usable(reaching(5)), down(reaching(12))],
    );
    assert_eq!(
        offer.resume,
        Resume {
            episode: 6.0,
            withheld: Some(Reason::SourceUnreachable)
        }
    );
    // A finished show plays its last episode again.
    let offer = merge(&watched(12.0, FINISHED), &[usable(reaching(12))]);
    assert_eq!(
        offer.resume,
        Resume {
            episode: 12.0,
            withheld: None
        }
    );
    // No history: episode 1.
    let offer = merge(&asked(FINISHED), &[usable(reaching(12))]);
    assert_eq!(offer.resume.episode, 1.0);
}

#[test]
fn continue_past_what_is_out_plays_its_last_episode_again_while_no_more_is_known() {
    // No hint: nothing is known to exist past what the source has.
    let offer = merge(&watched(8.0, Ceiling::Unknown), &[usable(reaching(8))]);
    assert_eq!(
        offer.resume,
        Resume {
            episode: 8.0,
            withheld: None
        }
    );
    // Nothing read at all: Kitsu's count is the cap, as it was.
    let nothing = Asked {
        kitsu_count: Some(12),
        ..watched(12.0, Ceiling::Unknown)
    };
    assert_eq!(merge(&nothing, &[]).resume.episode, 12.0);
    let nothing = Asked {
        kitsu_count: Some(12),
        ..watched(11.0, Ceiling::Unknown)
    };
    assert_eq!(merge(&nothing, &[]).resume.episode, 12.0);
}

#[test]
fn continue_on_an_extra_is_marked_by_whether_the_extra_is_listed() {
    let on = |views: &[SourceView]| {
        let place = Place {
            last_watched: Some(7.5),
            left_part_way: true,
            playing: None,
        };
        merge(
            &Asked {
                place,
                ..asked(FINISHED)
            },
            views,
        )
        .resume
    };
    assert_eq!(
        on(&[usable(listing(12, &["7.5"]))]),
        Resume {
            episode: 7.5,
            withheld: None
        }
    );
    assert_eq!(
        on(&[usable(reaching(12)), down(listing(12, &["7.5"]))]).withheld,
        Some(Reason::SourceUnreachable)
    );
    assert_eq!(
        on(&[usable(reaching(12))]).withheld,
        Some(Reason::NotHostedYet)
    );
    // Nothing is said while a source has not read its list.
    assert_eq!(on(&[usable(unread())]).withheld, None);
}

#[test]
fn the_steps_around_an_episode_stop_at_a_gap_and_at_the_end() {
    let gap = [usable(lacking(12, &[6]))];
    let around = |episode: f64, views: &[SourceView]| {
        merge(&playing(episode, FINISHED), views)
            .around
            .expect("an episode is playing")
    };
    assert_eq!(
        around(5.0, &gap),
        Around {
            previous: Some(4.0),
            next: None
        }
    );
    assert_eq!(
        around(7.0, &gap),
        Around {
            previous: None,
            next: Some(8.0)
        }
    );
    assert_eq!(around(12.0, &gap).next, None);
    assert_eq!(around(1.0, &gap).previous, None);
    // Past the count, onto a listed extra, and no further.
    let extra = [usable(listing(12, &["12.5"]))];
    assert_eq!(around(12.0, &extra).next, None);
    assert_eq!(around(12.5, &extra).previous, Some(12.0));
    assert_eq!(around(12.5, &extra).next, None);
    // An episode that aired and nobody has is not stepped onto.
    let on_air = merge(&playing(8.0, Ceiling::Hint(9)), &[usable(reaching(8))]);
    assert_eq!(on_air.around.expect("playing").next, None);
    // No episode playing: no steps.
    assert_eq!(merge(&asked(FINISHED), &gap).around, None);
}

#[test]
fn with_no_count_read_the_steps_are_bounded_by_kitsus_count_or_not_at_all() {
    let at = |kitsu_count| {
        merge(
            &Asked {
                kitsu_count,
                ..playing(12.0, Ceiling::Unknown)
            },
            &[usable(unread())],
        )
        .around
        .expect("playing")
        .next
    };
    assert_eq!(at(Some(12)), None);
    assert_eq!(at(Some(13)), Some(13.0));
    assert_eq!(at(None), Some(13.0));
}

#[test]
fn a_download_opens_on_the_run_that_can_be_played() {
    let range = |asked: &Asked, views: &[SourceView]| merge(asked, views).download;
    assert_eq!(
        range(&asked(FINISHED), &[usable(reaching(12))]),
        Span { from: 1, to: 12 }
    );
    assert_eq!(
        range(&asked(FINISHED), &[usable(lacking(12, &[6]))]),
        Span { from: 1, to: 5 }
    );
    let kitsu = Asked {
        kitsu_count: Some(24),
        ..asked(Ceiling::Unknown)
    };
    assert_eq!(range(&kitsu, &[usable(unread())]), Span { from: 1, to: 24 });
    assert_eq!(
        range(&asked(Ceiling::Unknown), &[usable(unread())]),
        Span { from: 1, to: 10 }
    );
}

#[test]
fn the_other_audio_is_what_its_kept_answer_says() {
    let other = |other_audio, playing: Option<f64>| {
        merge(
            &Asked {
                other_audio,
                place: Place {
                    playing,
                    ..Place::default()
                },
                ..asked(FINISHED)
            },
            &[usable(reaching(12))],
        )
        .other_audio
    };
    let dub = Some(Other {
        available: true,
        count: Some(3),
    });
    assert_eq!(
        other(dub, Some(5.0)),
        OtherAudio {
            show: Some(true),
            episode: Some(false)
        }
    );
    assert_eq!(other(dub, Some(3.0)).episode, Some(true));
    assert_eq!(
        other(None, Some(3.0)),
        OtherAudio {
            show: None,
            episode: None
        }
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
        &playing(5.0, FINISHED),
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
            "around",
            "available",
            "download",
            "episode_count",
            "extra_episodes",
            "known_upto",
            "other_audio",
            "pending",
            "resume",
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
