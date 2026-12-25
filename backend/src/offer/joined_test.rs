//! The evidence for a file that holds two episodes, and the steps
//! across one, on the two files the length study measured far off
//! Kitsu's length and confirmed on the other site: Gintama's first
//! episode (47.8 minutes against 24 and 24) and Dragon Ball Daima's
//! (32.1 against 23 and 23).

use super::*;

const GINTAMA: f64 = 47.8 * 60.0;
const DAIMA: f64 = 32.1 * 60.0;

fn gintama() -> Evidence {
    Evidence {
        confirmed_long: true,
        file_secs: GINTAMA,
        first_minutes: Some(24),
        second_minutes: Some(24),
        second_absent: true,
    }
}

const ONE_TWO: Join = Join {
    first: 1,
    last: 2,
    secs: 2_868,
    split: 1_440,
};

#[test]
fn gintamas_first_file_holds_its_first_two_episodes() {
    assert!(joined(&gintama()));
}

#[test]
fn daimas_long_premiere_is_not_two_episodes() {
    let daima = Evidence {
        file_secs: DAIMA,
        first_minutes: Some(23),
        second_minutes: Some(23),
        ..gintama()
    };
    assert!(!holds_both(DAIMA, 23, 23));
    assert!(!joined(&daima));
}

#[test]
fn each_piece_of_evidence_is_required() {
    for missing in [
        Evidence {
            confirmed_long: false,
            ..gintama()
        },
        Evidence {
            second_absent: false,
            ..gintama()
        },
        Evidence {
            first_minutes: None,
            ..gintama()
        },
        Evidence {
            second_minutes: None,
            ..gintama()
        },
        Evidence {
            file_secs: 24.0 * 60.0,
            ..gintama()
        },
    ] {
        assert!(!joined(&missing), "{missing:?}");
    }
}

#[test]
fn a_joined_file_covers_its_episodes_and_the_later_one_is_inside_it() {
    let joins = [ONE_TWO];
    assert_eq!(covering(&joins, 1.0), Some(&ONE_TWO));
    assert_eq!(covering(&joins, 2.0), Some(&ONE_TWO));
    assert_eq!(covering(&joins, 3.0), None);
    assert_eq!(covering(&joins, 1.5), None, "an extra is in no file");
    assert_eq!(inside(&joins, 1.0), None);
    assert_eq!(inside(&joins, 2.0), Some(&ONE_TWO));
}

#[test]
fn on_goes_past_the_file_and_back_goes_onto_it() {
    let joins = [ONE_TWO];
    assert_eq!(next_past(&joins, 1.0, 2.0), 3.0);
    assert_eq!(next_past(&joins, 3.0, 4.0), 4.0);
    assert_eq!(previous_onto(&joins, 2.0), 1.0);
    assert_eq!(previous_onto(&joins, 1.0), 1.0);
}

#[test]
fn on_from_an_extra_beside_a_file_goes_past_it_and_from_its_episode_past_the_file_playing() {
    let kept = [ONE_TWO];
    // From 1.5, which no file holds: 2 is inside the file, so past it.
    assert_eq!(next_across(&[], &kept, 1.5, 2.0), 3.0);
    // From 0.5, before the file: onto its first episode.
    assert_eq!(next_across(&[], &kept, 0.5, 1.0), 1.0);
    // From 1, which the file holds: only the file playing is stepped
    // past. Its play said nothing of it, which may hold 1 alone.
    assert_eq!(next_across(&[], &kept, 1.0, 2.0), 2.0);
    assert_eq!(next_across(&kept, &kept, 1.0, 2.0), 3.0);
    // From an episode past every file, as without joins.
    assert_eq!(next_across(&[], &kept, 3.5, 4.0), 4.0);
}

#[test]
fn a_place_inside_a_joined_file_opens_the_file_where_it_begins() {
    let joins = [ONE_TWO];
    assert_eq!(opened_at(&joins, 2.0), (1.0, Some(1_440)));
    assert_eq!(opened_at(&joins, 1.0), (1.0, None));
    assert_eq!(opened_at(&joins, 3.0), (3.0, None));
}

#[test]
fn the_sources_joins_together_keep_each_file_once() {
    let later = Join {
        first: 5,
        last: 6,
        ..ONE_TWO
    };
    let overlapping = Join {
        first: 2,
        last: 3,
        ..ONE_TWO
    };
    let backwards = Join {
        first: 8,
        last: 8,
        ..ONE_TWO
    };
    assert_eq!(
        together([later, overlapping, ONE_TWO, ONE_TWO, backwards]),
        vec![ONE_TWO, later]
    );
}

#[test]
fn the_pages_are_told_a_join_without_where_its_last_episode_begins() {
    assert_eq!(
        serde_json::to_value(Joined::from(&ONE_TWO)).expect("written"),
        serde_json::json!({"first": 1, "last": 2, "secs": 2868})
    );
}

#[test]
fn a_file_whose_later_episode_a_source_holds_alone_is_not_stepped_across() {
    let one_two = Join {
        first: 1,
        last: 2,
        secs: 2_868,
        split: 1_440,
    };
    let five_six = Join {
        first: 5,
        last: 6,
        ..one_two
    };
    // 2 is held on its own by a source: the file of 1 and 2 is not one
    // a step reads, and the file of 5 and 6 still is.
    assert_eq!(standing(&[one_two, five_six], &[2]), vec![five_six]);
    // A file's first episode held alone says nothing of its second.
    assert_eq!(
        standing(&[one_two, five_six], &[1, 5]),
        vec![one_two, five_six]
    );
    // Nothing held alone: every file.
    assert_eq!(standing(&[one_two, five_six], &[]), vec![one_two, five_six]);
}
