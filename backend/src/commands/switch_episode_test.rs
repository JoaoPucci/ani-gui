//! The episode "Switch to it now" opens on the show picked for a card.

use super::*;
use crate::offer::joined::{together, Join};
use proptest::prelude::*;

#[test]
fn a_pick_with_further_progress_opens_where_the_viewer_left_it() {
    // Stardust Crusaders' own row is at episode 6, watched through:
    // Continue goes on to 7, past the card's episode 2.
    assert_eq!(switch_episode(2.0, Some(6.0), Some(48), &[]), Some(7.0));
    // Left part-way at 6: Continue plays 6 again.
    assert_eq!(switch_episode(2.0, Some(6.0), Some(48), &[6.0]), Some(6.0));
}

#[test]
fn a_pick_with_less_or_equal_progress_takes_the_cards_episode() {
    assert_eq!(switch_episode(5.0, Some(3.0), Some(48), &[]), None);
    // Continue would offer 5, the episode playing: nothing moves back.
    assert_eq!(switch_episode(5.0, Some(4.0), Some(48), &[]), None);
    assert_eq!(switch_episode(5.0, Some(5.0), Some(48), &[5.0]), None);
}

#[test]
fn a_pick_with_no_progress_of_its_own_takes_the_cards_episode() {
    assert_eq!(switch_episode(2.0, None, Some(48), &[]), None);
}

#[test]
fn a_pick_at_its_last_episode_opens_that_episode_as_continue_does() {
    // Continue replays the last episode of a show watched to its end.
    assert_eq!(switch_episode(2.0, Some(12.0), Some(12), &[]), Some(12.0));
    // With no count known, Continue goes on.
    assert_eq!(switch_episode(2.0, Some(12.0), None, &[]), Some(13.0));
}

#[test]
fn an_extra_goes_on_to_the_whole_episode_above_it() {
    assert_eq!(switch_episode(2.0, Some(7.5), Some(24), &[]), Some(8.0));
    assert_eq!(switch_episode(2.0, Some(7.5), Some(24), &[7.5]), Some(7.5));
}

#[test]
fn the_answer_and_request_speak_the_renderers_wire() {
    let args: SwitchArgs = serde_json::from_value(serde_json::json!({
        "pick": "8063", "card": "hianime:jojo-diu-1388", "episode": 2
    }))
    .unwrap();
    assert_eq!(args.episode_count, None);
    assert!(args.part_way.is_empty());
    assert_eq!(
        serde_json::to_value(SwitchEpisode {
            episode: Some(7.0),
            opens: None,
            holds_to: None
        })
        .unwrap(),
        serde_json::json!({ "episode": 7.0 })
    );
    assert_eq!(
        serde_json::to_value(SwitchEpisode {
            episode: None,
            opens: None,
            holds_to: None
        })
        .unwrap(),
        serde_json::json!({ "episode": null })
    );
    assert_eq!(
        serde_json::to_value(SwitchEpisode {
            episode: Some(2.0),
            opens: Some(Opens {
                episode: 1.0,
                at: 1_440
            }),
            holds_to: Some(2.0)
        })
        .unwrap(),
        serde_json::json!({
            "episode": 2.0,
            "opens": { "episode": 1.0, "at": 1440 },
            "holds_to": 2.0
        })
    );
}

#[test]
fn the_request_names_the_audio_and_the_copy_the_pick_plays() {
    let args: SwitchArgs = serde_json::from_value(serde_json::json!({
        "pick": "8063", "card": "listing:jojo-diu-1388", "episode": 2,
        "mode": "dub", "version": "uncensored"
    }))
    .unwrap();
    assert_eq!(args.mode.as_deref(), Some("dub"));
    assert_eq!(args.version.as_deref(), Some("uncensored"));
}

/// Gintama's first file, as a source keeps it: episodes 1 and 2, the
/// second beginning 24 minutes in.
const GINTAMA: Join = Join {
    first: 1,
    last: 2,
    secs: 2_868,
    split: 1_440,
};

/// Continue's ask for the pick's own row at `own`, as a page asks it.
fn continue_ask(
    cap: Option<u32>,
    own: Option<f64>,
    part: bool,
) -> crate::offer::steps_joined::ShowAsk {
    crate::offer::steps_joined::ShowAsk {
        ask: crate::offer::steps::Ask {
            cap,
            last_watched: own,
            left_part_way: part,
            ..Default::default()
        },
        ..Default::default()
    }
}

fn opens(episode: f64, at: u32) -> Option<Opens> {
    Some(Opens { episode, at })
}

#[test]
fn a_pick_left_part_way_inside_a_joined_file_opens_that_file_where_its_episode_begins() {
    // The pick's row is at 2, left part-way: Continue opens the file of
    // 1 and 2 where 2 begins, as it opens a place inside a kept file.
    let switched = switch_across(1.0, Some(2.0), Some(24), &[2.0], &[GINTAMA]);
    assert_eq!(switched.episode, Some(2.0));
    assert_eq!(switched.opens, opens(1.0, 1_440));
}

#[test]
fn a_pick_finished_at_the_last_episode_inside_a_joined_file_replays_that_file_from_it() {
    // A two-episode show watched to its end: Continue replays 2, in the
    // file that holds it.
    let switched = switch_across(1.0, Some(2.0), Some(2), &[], &[GINTAMA]);
    assert_eq!(switched.episode, Some(2.0));
    assert_eq!(switched.opens, opens(1.0, 1_440));
}

#[test]
fn a_pick_finished_inside_a_joined_file_goes_on_past_it_as_continue_does() {
    // Finished at 2: on to 3, whatever file held 2.
    let on = switch_across(1.0, Some(2.0), Some(24), &[], &[GINTAMA]);
    assert_eq!((on.episode, on.opens), (Some(3.0), None));
    // With no count known, the same.
    let unknown = switch_across(1.0, Some(2.0), None, &[], &[GINTAMA]);
    assert_eq!((unknown.episode, unknown.opens), (Some(3.0), None));
    // Finished at 1: the file watched held 1 alone, as a finished
    // joined file records its last episode, so Continue goes to 2 as
    // it does without joins.
    let first = switch_across(0.5, Some(1.0), Some(24), &[], &[GINTAMA]);
    assert_eq!((first.episode, first.opens), (Some(2.0), None));
}

#[test]
fn a_pick_finished_at_an_extra_beside_a_joined_file_goes_past_the_file_as_continue_does() {
    // Finished at 1.5: Continue's 2 is held only in the file of 1 and
    // 2, so Continue goes on to 3, and so does the switch.
    let on = switch_across(1.0, Some(1.5), Some(24), &[], &[GINTAMA]);
    assert_eq!((on.episode, on.opens, on.holds_to), (Some(3.0), None, None));
    // Nothing after the file: Continue replays the extra.
    let end = switch_across(1.0, Some(1.5), Some(2), &[], &[GINTAMA]);
    assert_eq!((end.episode, end.opens), (Some(1.5), None));
    // Past the card's episode only: a card at 3 keeps its own.
    let behind = switch_across(3.0, Some(1.5), Some(24), &[], &[GINTAMA]);
    assert_eq!((behind.episode, behind.opens), (None, None));
    // Left part-way, the extra itself, as without joins.
    let part = switch_across(1.0, Some(1.5), Some(24), &[1.5], &[GINTAMA]);
    assert_eq!((part.episode, part.opens), (Some(1.5), None));
}

#[test]
fn a_pick_left_part_way_at_a_joined_files_first_episode_opens_that_episode() {
    let switched = switch_across(0.5, Some(1.0), Some(24), &[1.0], &[GINTAMA]);
    assert_eq!((switched.episode, switched.opens), (Some(1.0), None));
}

#[test]
fn the_cards_episode_inside_a_joined_file_of_the_pick_opens_that_file_where_it_begins() {
    // No progress of the pick's own: the card's episode and point, and
    // the pick's sources hold 2 only inside the file of 1 and 2.
    let switched = switch_across(2.0, None, Some(24), &[], &[GINTAMA]);
    assert_eq!(switched.episode, None);
    assert_eq!(switched.opens, opens(1.0, 1_440));
    // Progress behind the card's: the same.
    let behind = switch_across(2.0, Some(1.0), Some(24), &[1.0], &[GINTAMA]);
    assert_eq!((behind.episode, behind.opens), (None, opens(1.0, 1_440)));
    // The card's episode is a file's first, or outside any: as without.
    for card in [1.0, 3.0, 2.5] {
        let plain = switch_across(card, None, Some(24), &[], &[GINTAMA]);
        assert_eq!((plain.episode, plain.opens), (None, None), "card at {card}");
    }
}

#[test]
fn a_switch_names_how_far_the_video_it_opens_goes() {
    // The card's 2, inside the file of 1 and 2: the file, which holds 2.
    let inside = switch_across(2.0, None, Some(24), &[], &[GINTAMA]);
    assert_eq!(
        (inside.opens, inside.holds_to),
        (opens(1.0, 1_440), Some(2.0))
    );
    // The card's 1, the file's own episode: no place to open past its
    // start, but the video it plays still holds 2.
    let first = switch_across(1.0, None, Some(24), &[], &[GINTAMA]);
    assert_eq!((first.opens, first.holds_to), (None, Some(2.0)));
    // The pick's own place inside the file, as Continue opens it.
    let own = switch_across(1.0, Some(2.0), Some(24), &[2.0], &[GINTAMA]);
    assert_eq!((own.opens, own.holds_to), (opens(1.0, 1_440), Some(2.0)));
    // An episode no file holds with others, and one Continue goes on to
    // past the file: a video of its own.
    for (card, own) in [(3.0, None), (2.5, None), (1.0, Some(2.0))] {
        let alone = switch_across(card, own, Some(24), &[], &[GINTAMA]);
        assert_eq!(alone.holds_to, None, "card {card}, own {own:?}");
    }
}

proptest! {
    /// A pick finished at an extra whose next episode lies inside a
    /// file, past its first: the switch opens the episode after the
    /// file, or with nothing after it under the count, the extra again,
    /// whenever that is past the card.
    #[test]
    fn from_an_extra_before_an_episode_inside_a_file_a_switch_opens_past_it(
        first in 1u32..30,
        more in 1u32..3,
        into in 1u32..3,
        card in 1u32..40,
        cap in proptest::option::of(1u32..40),
    ) {
        let into = into.min(more);
        let file = Join { first, last: first + more, secs: 1, split: 600 * first };
        let own = f64::from(first + into) - 0.5;
        let card = f64::from(card);
        let cap = cap.filter(|c| *c >= first + into);
        let switched = switch_across(card, Some(own), cap, &[], &[file]);
        let past = f64::from(file.last) + 1.0;
        let opened = if cap.is_some_and(|c| past > f64::from(c)) { own } else { past };
        prop_assert_eq!(switched.episode, Some(opened).filter(|e| *e > card));
    }
}

proptest! {
    /// Files that hold two episodes, as the sources keep them read
    /// together.
    #[test]
    fn a_switch_opens_the_place_continue_opens_across_joins(
        card in 1u32..40,
        own in proptest::option::of(prop_oneof![
            (1u32..40).prop_map(f64::from),
            (1u32..40).prop_map(|o| f64::from(o) + 0.5),
        ]),
        cap in proptest::option::of(1u32..40),
        part in any::<bool>(),
        firsts in proptest::collection::vec((1u32..40, 1u32..3), 0..5),
    ) {
        let card = f64::from(card);
        let part_way: Vec<f64> = own.filter(|_| part).into_iter().collect();
        let joins = together(firsts.iter().map(|(first, more)| Join {
            first: *first,
            last: first + more,
            secs: 1,
            split: 600 * first,
        }));
        let switched = switch_across(card, own, cap, &part_way, &joins);
        // The episode is the place Continue opens for the pick's own
        // row, when that is past the card's: master's, joins or none,
        // but from an extra finished beside a file, where Continue goes
        // past the file.
        let place_continued = own.map(|o| {
            let continued =
                crate::offer::steps_joined::steps_across(&continue_ask(cap, own, part), &joins);
            if continued.resume_at.is_some() {
                crate::offer::resume::resume(Some(o), cap, part)
            } else {
                continued.steps.resume.episode
            }
        });
        prop_assert_eq!(switched.episode, place_continued.filter(|e| *e > card));
        if own.is_none_or(|o| o.fract() == 0.0) {
            prop_assert_eq!(switched.episode, switch_episode(card, own, cap, &part_way));
        }
        // An extra finished whose next episode lies inside a file, past
        // its first: the episode after the file, or with nothing after
        // it, the extra again; within the count, as Continue reads it.
        if let Some(o) = own.filter(|o| o.fract() != 0.0 && !part) {
            let plain = o.ceil();
            let file = joins
                .iter()
                .find(|j| f64::from(j.first) < plain && plain <= f64::from(j.last));
            if let Some(file) = file.filter(|_| cap.is_none_or(|c| f64::from(c) >= plain)) {
                let past = f64::from(file.last) + 1.0;
                let opened = if cap.is_some_and(|c| past > f64::from(c)) { o } else { past };
                prop_assert_eq!(switched.episode, Some(opened).filter(|e| *e > card));
            }
        }
        let place = switched.episode.unwrap_or(card);
        // The video the play asks for goes as far as the file kept as
        // beginning at its episode, and no further than its own episode
        // where none is.
        let asked = switched.opens.map_or(place, |file| file.episode);
        prop_assert_eq!(
            switched.holds_to,
            joins
                .iter()
                .find(|j| f64::from(j.first) == asked)
                .map(|j| f64::from(j.last))
        );
        match switched.opens {
            // A file opened holds the place after its first episode,
            // and opens where the file's own record says it begins.
            Some(file) => {
                let join = joins
                    .iter()
                    .find(|j| f64::from(j.first) == file.episode)
                    .expect("a file kept");
                prop_assert!(file.episode < place && place <= f64::from(join.last));
                prop_assert_eq!(file.at, join.split);
                // The pick's own place opens as Continue opens it.
                if switched.episode.is_some() {
                    let continued = crate::offer::steps_joined::steps_across(&continue_ask(cap, own, part), &joins);
                    prop_assert_eq!(continued.steps.resume.episode, file.episode);
                    prop_assert_eq!(continued.resume_at, Some(file.at));
                }
            }
            // None: the place is inside no file, or Continue moved on
            // from a finished episode, as the steps route answers.
            None => {
                let continues = switched.episode.is_some()
                    && crate::offer::steps_joined::steps_across(&continue_ask(cap, own, part), &joins)
                        .resume_at
                        .is_none();
                prop_assert!(
                    continues || crate::offer::joined::inside(&joins, place).is_none(),
                    "a place inside a file opened as without it"
                );
            }
        }
    }

    /// With no file kept as joined, the answer is master's, field for
    /// field.
    #[test]
    fn with_no_joined_file_a_switch_answers_as_it_did(
        card in 1u32..120,
        own in proptest::option::of(1u32..120),
        cap in proptest::option::of(0u32..60),
        part in any::<bool>(),
    ) {
        let card = f64::from(card) / 2.0;
        let own = own.map(|o| f64::from(o) / 2.0);
        let part_way: Vec<f64> = own.filter(|_| part).into_iter().collect();
        prop_assert_eq!(
            switch_across(card, own, cap, &part_way, &[]),
            SwitchEpisode { episode: switch_episode(card, own, cap, &part_way), opens: None, holds_to: None }
        );
    }

    /// The rule over fractions and any cap: never behind the card's
    /// episode, never behind the pick's own, and exactly Continue's.
    #[test]
    fn a_switch_opens_continues_episode_exactly_when_it_is_past_the_cards(
        card in 1u32..120,
        own in proptest::option::of(1u32..120),
        cap in proptest::option::of(0u32..60),
        part in any::<bool>(),
    ) {
        let card = f64::from(card) / 2.0;
        let own = own.map(|o| f64::from(o) / 2.0);
        let part_way: Vec<f64> = own.filter(|_| part).into_iter().collect();
        let continues = own.map(|o| {
            let next = if o.fract() == 0.0 { o + 1.0 } else { o.ceil() };
            if part || cap.is_some_and(|c| next > f64::from(c)) { o } else { next }
        });
        let opened = switch_episode(card, own, cap, &part_way);
        prop_assert_eq!(opened, continues.filter(|c| *c > card));
    }

    /// A switch never opens the pick behind the episode playing, nor
    /// behind where Continue would take the pick; it opens the pick's
    /// own episode exactly when that is past the card's.
    #[test]
    fn a_switch_never_takes_the_pick_back(
        card in 1u32..60,
        own in proptest::option::of(1u32..60),
        cap in proptest::option::of(1u32..60),
        part in any::<bool>(),
    ) {
        let card = f64::from(card);
        let own = own.map(f64::from);
        let part_way: Vec<f64> = own.filter(|_| part).into_iter().collect();
        let cap = cap.map(|c| own.map_or(c, |o| c.max(o as u32)));
        let opened = switch_episode(card, own, cap, &part_way);
        match (own, opened) {
            (None, o) => prop_assert_eq!(o, None),
            (Some(o), Some(e)) => {
                prop_assert!(e > card);
                prop_assert!(e >= o);
                prop_assert!(e == o || e == o + 1.0);
            }
            (Some(o), None) => {
                let resume = if part || cap.is_some_and(|c| o + 1.0 > f64::from(c)) { o } else { o + 1.0 };
                prop_assert!(resume <= card);
            }
        }
    }
}

#[test]
fn a_switch_into_a_later_episode_a_source_holds_alone_opens_that_episode() {
    // A switched-on source is known to hold 2 on its own. The pick
    // finished the extra 1.5: 2, on its own, not past the file.
    let extra = switch_among(1.0, Some(1.5), Some(24), &[], &[GINTAMA], &[2]);
    assert_eq!(
        (extra.episode, extra.opens, extra.holds_to),
        (Some(2.0), None, None)
    );
    // Left part-way at 2: 2 on its own, not the file where 2 begins.
    let part = switch_among(1.0, Some(2.0), Some(24), &[2.0], &[GINTAMA], &[2]);
    assert_eq!((part.episode, part.opens), (Some(2.0), None));
    // The card's 2, no progress of the pick's own: 2 itself.
    let card = switch_among(2.0, None, Some(24), &[], &[GINTAMA], &[2]);
    assert_eq!(
        (card.episode, card.opens, card.holds_to),
        (None, None, None)
    );
    // The card's 1 still opens the file of 1 and 2, which holds 2.
    let first = switch_among(1.0, None, Some(24), &[], &[GINTAMA], &[2]);
    assert_eq!((first.opens, first.holds_to), (None, Some(2.0)));
    // Nobody known to hold 2 alone: as before.
    let unheld = switch_among(1.0, Some(1.5), Some(24), &[], &[GINTAMA], &[]);
    assert_eq!((unheld.episode, unheld.opens), (Some(3.0), None));
}
