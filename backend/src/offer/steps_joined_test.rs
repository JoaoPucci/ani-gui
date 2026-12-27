//! Where a viewer goes across Gintama's first file, which holds
//! episodes 1 and 2, in a show of twelve.

use super::*;
use crate::offer::resume::{Around, Step};

const ONE_TWO: Join = Join {
    first: 1,
    last: 2,
    secs: 2_868,
    split: 1_440,
};

fn ask(ask: Ask) -> ShowAsk {
    ShowAsk {
        ask: Ask {
            cap: Some(12),
            ..ask
        },
        ..ShowAsk::default()
    }
}

fn playing(episode: f64) -> ShowAsk {
    ask(Ask {
        playing: Some(episode),
        ..Ask::default()
    })
}

fn after(last: f64, left_part_way: bool) -> ShowAsk {
    ask(Ask {
        last_watched: Some(last),
        left_part_way,
        ..Ask::default()
    })
}

fn around(asked: &ShowAsk, joins: &[Join]) -> Around {
    steps_across(asked, joins)
        .steps
        .around
        .expect("an episode plays")
}

fn resume(asked: &ShowAsk, joins: &[Join]) -> (f64, Option<u32>) {
    let answer = steps_across(asked, joins);
    (answer.steps.resume.episode, answer.resume_at)
}

#[test]
fn next_and_auto_play_go_past_everything_the_file_covers() {
    let asked = ShowAsk {
        covers: Some(2),
        ..playing(1.0)
    };
    let next = around(&asked, &[ONE_TWO]).next;
    assert_eq!(
        next,
        Step {
            episode: 3.0,
            open: true
        }
    );
}

#[test]
fn a_file_another_source_keeps_moves_no_step_on_the_play_did_not_say() {
    // Another source keeps 1 and 2 as one file; the play of the file
    // playing said nothing of what it holds, which may be 1 alone.
    assert_eq!(
        around(&playing(1.0), &[ONE_TWO]).next,
        Step {
            episode: 2.0,
            open: true
        }
    );
}

#[test]
fn back_from_the_episode_after_goes_onto_the_file() {
    let previous = around(&playing(3.0), &[ONE_TWO]).previous;
    assert_eq!(
        previous,
        Step {
            episode: 1.0,
            open: true
        }
    );
}

#[test]
fn the_file_the_play_said_it_covers_is_stepped_past_with_nothing_kept() {
    let asked = ShowAsk {
        covers: Some(2),
        ..playing(1.0)
    };
    assert_eq!(around(&asked, &[]).next.episode, 3.0);
}

#[test]
fn a_file_its_play_found_holding_its_episode_alone_steps_onto_the_next_over_another_sources_file() {
    // Another source keeps 1 and 2 as one file; the file playing is
    // its own source's 1, which its play found holding 1 alone.
    let asked = ShowAsk {
        covers: Some(1),
        ..playing(1.0)
    };
    assert_eq!(
        around(&asked, &[ONE_TWO]).next,
        Step {
            episode: 2.0,
            open: true
        }
    );
}

#[test]
fn continue_after_the_file_finished_goes_to_the_episode_after_it() {
    // Finishing the file recorded its last episode.
    assert_eq!(resume(&after(2.0, false), &[ONE_TWO]), (3.0, None));
}

#[test]
fn continue_after_an_episode_finished_goes_on_whatever_another_sources_file_holds() {
    // 1 recorded watched: the file watched held 1 alone, or its end
    // would have recorded 2, so 2 is still to watch.
    assert_eq!(resume(&after(1.0, false), &[ONE_TWO]), (2.0, None));
}

#[test]
fn continue_in_the_file_left_part_way_opens_it_from_where_it_was_left() {
    assert_eq!(resume(&after(1.0, true), &[ONE_TWO]), (1.0, None));
}

#[test]
fn a_place_saved_at_the_second_episode_opens_the_file_where_it_begins() {
    assert_eq!(resume(&after(2.0, true), &[ONE_TWO]), (1.0, Some(1_440)));
}

#[test]
fn a_file_at_the_cap_is_watched_again_from_where_its_last_episode_begins() {
    let at_cap = ShowAsk {
        ask: Ask {
            cap: Some(2),
            ..after(2.0, false).ask
        },
        ..ShowAsk::default()
    };
    assert_eq!(resume(&at_cap, &[ONE_TWO]), (1.0, Some(1_440)));
    let finished_first = ShowAsk {
        ask: Ask {
            cap: Some(2),
            ..after(1.0, false).ask
        },
        ..ShowAsk::default()
    };
    assert_eq!(resume(&finished_first, &[ONE_TWO]), (2.0, None));
}

#[test]
fn a_plain_hole_is_not_stepped_over() {
    // Nothing says where 2 went: on from 1 is 2, where the play stops.
    assert_eq!(around(&playing(1.0), &[]).next.episode, 2.0);
    assert_eq!(resume(&after(1.0, false), &[]), (2.0, None));
}

#[test]
fn with_no_join_the_answer_is_the_steps_answer() {
    for asked in [
        playing(1.0),
        after(2.0, true),
        after(4.0, false),
        ShowAsk::default(),
    ] {
        let answer = steps_across(&asked, &[]);
        assert_eq!(answer.steps, steps(&asked.ask));
        assert_eq!(answer.resume_at, None);
    }
}

#[test]
fn an_ask_reads_with_its_show_and_writes_where_continue_opens() {
    let asked: ShowAsk = serde_json::from_value(serde_json::json!({
        "last_watched": 2, "left_part_way": true, "kitsu_id": " 42 ", "mode": "dub", "covers": 3
    }))
    .expect("an ask reads");
    assert_eq!(asked.kitsu_id.as_deref(), Some("42"));
    assert_eq!(asked.mode.as_deref(), Some("dub"));
    assert_eq!(asked.covers, Some(3));
    assert_eq!(asked.ask.last_watched, Some(2.0));
    let written = serde_json::to_value(steps_across(&asked, &[ONE_TWO])).expect("written");
    assert_eq!(written["resume"]["episode"], 1.0);
    assert_eq!(written["resume_at"], 1440);
    let plain = serde_json::to_value(steps_across(&ShowAsk::default(), &[])).expect("written");
    assert!(plain.get("resume_at").is_none(), "{plain}");
}

#[test]
fn a_hole_known_at_the_step_on_stops_next_and_auto_play_there() {
    let stopped = stopped_at_hole(steps_across(&playing(1.0), &[]), |e| e == 2);
    assert_eq!(
        stopped.steps.around.expect("around").next,
        Step {
            episode: 2.0,
            open: false
        }
    );
    // Past a joined file the step on is the episode after it.
    let joined = ShowAsk {
        covers: Some(2),
        ..playing(1.0)
    };
    let past = stopped_at_hole(steps_across(&joined, &[ONE_TWO]), |e| e == 2);
    assert_eq!(
        past.steps.around.expect("around").next,
        Step {
            episode: 3.0,
            open: true
        }
    );
}

#[test]
fn only_the_step_on_stops_at_a_hole() {
    let asked = playing(3.0);
    let stopped = stopped_at_hole(steps_across(&asked, &[]), |e| e == 2);
    assert_eq!(stopped, steps_across(&asked, &[]));
    let continuing = after(1.0, false);
    assert_eq!(
        stopped_at_hole(steps_across(&continuing, &[]), |e| e == 2),
        steps_across(&continuing, &[])
    );
}

#[test]
fn the_file_playing_goes_where_its_play_said_over_another_sources_file() {
    // Another source keeps 1 and 2 as one file; the one playing is
    // asked for by 2 and holds 2 and 3.
    let asked = ShowAsk {
        covers: Some(3),
        ..playing(2.0)
    };
    let around = around(&asked, &[ONE_TWO]);
    assert_eq!(
        around.next,
        Step {
            episode: 4.0,
            open: true
        }
    );
}

#[test]
fn an_answer_a_hole_closed_is_asked_again_within_the_minute() {
    let stopped = stopped_at_hole(steps_across(&playing(1.0), &[]), |e| e == 2);
    assert_eq!(stopped.recheck_in, Some(60));
    let written = serde_json::to_value(stopped).expect("written");
    assert_eq!(written["recheck_in"], 60);
    let open = stopped_at_hole(steps_across(&playing(1.0), &[]), |_| false);
    assert_eq!(open.recheck_in, None);
    let plain = serde_json::to_value(open).expect("written");
    assert!(plain.get("recheck_in").is_none(), "{plain}");
}

#[test]
fn an_answer_a_hole_closed_says_the_step_on_is_held() {
    let stopped = stopped_at_hole(steps_across(&playing(1.0), &[]), |e| e == 2);
    assert!(stopped.next_held);
    let written = serde_json::to_value(stopped).expect("written");
    assert_eq!(written["next_held"], true);
    let open = stopped_at_hole(steps_across(&playing(1.0), &[]), |_| false);
    assert!(!open.next_held);
    let plain = serde_json::to_value(open).expect("written");
    assert!(plain.get("next_held").is_none(), "{plain}");
    // A step on the cap closed is not held, whatever a hole there says:
    // the show's last episode, playing, steps nowhere.
    let last = ask(Ask {
        cap: Some(12),
        playing: Some(12.0),
        ..Ask::default()
    });
    let at_end = stopped_at_hole(steps_across(&last, &[]), |e| e == 13);
    assert!(!at_end.steps.around.expect("around").next.open);
    assert!(!at_end.next_held);
}

/// Playing `episode`, among the extras `extras`, in a show capped at
/// `cap`.
fn playing_among(episode: f64, extras: &[&str], cap: u32) -> ShowAsk {
    ShowAsk {
        ask: Ask {
            cap: Some(cap),
            extras: extras.iter().map(|e| (*e).to_owned()).collect(),
            playing: Some(episode),
            ..Ask::default()
        },
        ..ShowAsk::default()
    }
}

#[test]
fn next_from_an_extra_beside_a_joined_file_goes_past_the_file() {
    // 1.5 is a file of its own. On from it is 2, inside the file of 1
    // and 2: 2 plays in that file, opened by the viewer, and Next and
    // auto-play go on to 3, as Back from 3 goes onto the file.
    let asked = playing_among(1.5, &["1.5"], 12);
    assert_eq!(
        around(&asked, &[ONE_TWO]).next,
        Step {
            episode: 3.0,
            open: true
        }
    );
    // Back from it is still 1, the file's first.
    assert_eq!(around(&asked, &[ONE_TWO]).previous.episode, 1.0);
    // The last extra of several beside the file steps past it; the one
    // before steps onto the next extra.
    let two = ["1.5", "1.7"];
    assert_eq!(
        around(&playing_among(1.7, &two, 12), &[ONE_TWO])
            .next
            .episode,
        3.0
    );
    assert_eq!(
        around(&playing_among(1.5, &two, 12), &[ONE_TWO])
            .next
            .episode,
        1.7
    );
}

#[test]
fn next_from_an_extra_beside_the_last_file_stops_as_at_the_end_of_the_show() {
    // Nothing follows the file of 1 and 2: Next names 3, closed, as it
    // does from a show's last episode.
    assert_eq!(
        around(&playing_among(1.5, &["1.5"], 2), &[ONE_TWO]).next,
        Step {
            episode: 3.0,
            open: false
        }
    );
}

#[test]
fn next_from_an_extra_before_a_joined_file_steps_onto_its_first() {
    // 0.5 is before the file: on from it is 1, the file itself.
    assert_eq!(
        around(&playing_among(0.5, &["0.5"], 12), &[ONE_TWO]).next,
        Step {
            episode: 1.0,
            open: true
        }
    );
}

#[test]
fn a_hole_past_the_file_stops_the_step_from_an_extra_and_one_inside_it_does_not() {
    let asked = playing_among(1.5, &["1.5"], 12);
    // Every source noting nothing at 2 is the file's second episode,
    // stepped past.
    let inside = stopped_at_hole(steps_across(&asked, &[ONE_TWO]), |e| e == 2);
    assert_eq!(
        inside.steps.around.expect("around").next,
        Step {
            episode: 3.0,
            open: true
        }
    );
    // A hole at 3, the episode after the file, stops it there.
    let after = stopped_at_hole(steps_across(&asked, &[ONE_TWO]), |e| e == 3);
    assert_eq!(
        after.steps.around.expect("around").next,
        Step {
            episode: 3.0,
            open: false
        }
    );
}

#[test]
fn continue_after_an_extra_beside_a_joined_file_goes_past_the_file() {
    // 1.5 finished: Continue's 2 is held only in the file of 1 and 2,
    // so it goes on to 3.
    assert_eq!(resume(&after(1.5, false), &[ONE_TWO]), (3.0, None));
    // With nothing after the file, Continue replays the extra, as it
    // replays a show's last episode.
    let at_cap = ShowAsk {
        ask: Ask {
            cap: Some(2),
            ..after(1.5, false).ask
        },
        ..ShowAsk::default()
    };
    assert_eq!(resume(&at_cap, &[ONE_TWO]), (1.5, None));
    // Left part-way, the extra again.
    assert_eq!(resume(&after(1.5, true), &[ONE_TWO]), (1.5, None));
    // With no count known, past the file.
    let unknown = ShowAsk {
        ask: Ask {
            cap: None,
            ..after(1.5, false).ask
        },
        ..ShowAsk::default()
    };
    assert_eq!(resume(&unknown, &[ONE_TWO]), (3.0, None));
}

#[test]
fn a_source_known_to_hold_the_files_later_episode_alone_steps_onto_it() {
    // A switched-on source is known to hold 2 on its own: from the
    // extra 1.5, Next and auto-play go to 2, Continue after 1.5 goes to
    // 2, and Back from 3 goes to 2, each on its own. Nobody known to
    // hold it alone: past the file, 3, and back onto it, 1.
    let held = crate::offer::joined::standing(&[ONE_TWO], &[2]);
    let unheld = crate::offer::joined::standing(&[ONE_TWO], &[]);
    let extra = playing_among(1.5, &["1.5"], 12);
    assert_eq!(around(&extra, &held).next.episode, 2.0);
    assert_eq!(around(&extra, &unheld).next.episode, 3.0);
    assert_eq!(around(&playing(3.0), &held).previous.episode, 2.0);
    assert_eq!(around(&playing(3.0), &unheld).previous.episode, 1.0);
    let finished = ShowAsk {
        ask: Ask {
            extras: vec!["1.5".into()],
            ..after(1.5, false).ask
        },
        ..ShowAsk::default()
    };
    assert_eq!(resume(&finished, &held), (2.0, None));
    assert_eq!(resume(&finished, &unheld), (3.0, None));
    // Left part-way at 2: 2 on its own, not the file where 2 begins.
    assert_eq!(resume(&after(2.0, true), &held), (2.0, None));
    assert_eq!(resume(&after(2.0, true), &unheld), (1.0, Some(1_440)));
}
