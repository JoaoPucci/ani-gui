//! Where a viewer goes next in a show, held to the cases the
//! renderer's own rules were held to when it worked them out: every
//! case below is one of them, with the same numbers, except where a
//! test names the decision by which it answers otherwise.

use super::*;

/// Satsuriku no Tenshi's four web-only episodes after its twelve.
const SATSURIKU: [f64; 4] = [12.1, 12.2, 12.3, 12.4];

fn next(last: Option<f64>, cap: Option<u32>) -> f64 {
    resume(last, cap, false)
}

#[test]
fn no_history_plays_episode_one() {
    assert_eq!(next(None, Some(12)), 1.0);
    assert_eq!(next(None, None), 1.0);
}

#[test]
fn a_last_episode_that_is_no_episode_plays_episode_one() {
    assert_eq!(next(Some(f64::NAN), Some(12)), 1.0);
    assert_eq!(next(Some(f64::INFINITY), Some(12)), 1.0);
    assert_eq!(next(Some(0.0), Some(12)), 1.0);
    assert_eq!(next(Some(-3.0), Some(12)), 1.0);
}

#[test]
fn mid_show_the_next_episode_plays() {
    assert_eq!(next(Some(5.0), Some(12)), 6.0);
    assert_eq!(next(Some(1.0), Some(24)), 2.0);
}

#[test]
fn past_the_cap_the_last_episode_plays_again() {
    assert_eq!(next(Some(12.0), Some(12)), 12.0);
    // A film, or a finished show of one episode.
    assert_eq!(next(Some(1.0), Some(1)), 1.0);
}

#[test]
fn with_no_cap_the_next_episode_plays() {
    assert_eq!(next(Some(5.0), None), 6.0);
}

#[test]
fn an_episode_left_part_way_plays_again() {
    assert_eq!(resume(Some(5.0), Some(12), true), 5.0);
    assert_eq!(resume(Some(5.0), Some(12), false), 6.0);
    assert_eq!(resume(Some(12.0), Some(12), true), 12.0);
}

#[test]
fn without_history_nothing_was_left_part_way() {
    assert_eq!(resume(None, Some(12), true), 1.0);
    assert_eq!(resume(Some(f64::NAN), Some(12), true), 1.0);
    assert_eq!(resume(Some(0.0), Some(12), true), 1.0);
}

#[test]
fn a_recap_goes_on_to_the_whole_episode_after_it() {
    assert_eq!(next(Some(7.5), Some(12)), 8.0);
    assert_eq!(next(Some(7.5), None), 8.0);
    // Past the last episode it plays again, as the last episode does.
    assert_eq!(next(Some(12.5), Some(12)), 12.5);
    assert_eq!(resume(Some(7.5), Some(12), true), 7.5);
}

#[test]
fn a_recap_before_episode_one_goes_on_to_episode_one() {
    assert_eq!(next(Some(0.5), Some(12)), 1.0);
    assert_eq!(resume(Some(0.5), Some(12), true), 0.5);
}

#[test]
fn a_history_row_is_read_by_the_episode_it_starts_with() {
    assert_eq!(history_episode("7.5"), Some(7.5));
    assert_eq!(history_episode("12"), Some(12.0));
    // A range-shaped row is its first episode.
    assert_eq!(history_episode("1-12"), Some(1.0));
    assert_eq!(history_episode("  3"), Some(3.0));
    assert_eq!(history_episode("7.5.1"), Some(7.5));
    assert_eq!(history_episode("7."), Some(7.0));
    assert_eq!(history_episode("  12 extra"), Some(12.0));
    // The vectors `episode-number.test.ts` holds the renderer to.
    assert_eq!(history_episode("6"), Some(6.0));
    assert_eq!(history_episode("7.5.3"), Some(7.5));
    assert_eq!(history_episode("6."), Some(6.0));
    for none in ["abc", "0", "", "-3", ".5", "0.0", "x7", "x"] {
        assert_eq!(history_episode(none), None, "{none:?}");
    }
}

#[test]
fn a_history_row_skips_the_space_the_renderers_reading_skips() {
    // `\s`: a byte-order mark and the wide spaces lead a number, a
    // next-line control does not.
    assert_eq!(history_episode("\u{feff}7"), Some(7.0));
    assert_eq!(history_episode("\u{a0}\u{3000}7"), Some(7.0));
    assert_eq!(history_episode("\u{85}7"), None);
}

#[test]
fn the_row_a_continue_card_reads_gives_the_episode_it_plays() {
    let card = |row: &str, left: bool| resume(history_episode(row), Some(12), left);
    assert_eq!(card("7.5", true), 7.5);
    assert_eq!(card("7.5", false), 8.0);
    assert_eq!(card("1-12", false), 2.0);
    assert_eq!(card("abc", false), 1.0);
    assert_eq!(card("0", false), 1.0);
}

#[test]
fn an_extra_steps_to_the_next_extra_beside_the_same_episode() {
    assert_eq!(next_episode(12.1, &SATSURIKU), 12.2);
    assert_eq!(next_episode(12.3, &SATSURIKU), 12.4);
    assert_eq!(previous_episode(12.2, &SATSURIKU), 12.1);
    assert_eq!(previous_episode(12.4, &SATSURIKU), 12.3);
}

#[test]
fn the_run_of_extras_ends_at_the_whole_episodes_either_side() {
    assert_eq!(next_episode(12.4, &SATSURIKU), 13.0);
    assert_eq!(previous_episode(12.1, &SATSURIKU), 12.0);
    assert_eq!(next_episode(7.5, &[7.5]), 8.0);
    assert_eq!(previous_episode(7.5, &[7.5]), 7.0);
    // Extras beside another episode are not this run.
    assert_eq!(next_episode(7.5, &[7.5, 8.5]), 8.0);
}

#[test]
fn a_whole_episode_steps_by_one() {
    assert_eq!(next_episode(12.0, &SATSURIKU), 13.0);
    assert_eq!(previous_episode(13.0, &SATSURIKU), 12.0);
    assert_eq!(next_episode(7.0, &[7.5]), 8.0);
}

#[test]
fn a_step_past_the_cap_lands_on_a_listed_extra_and_nowhere_else() {
    assert!(step_allowed(12.2, Some(12), &SATSURIKU));
    assert!(!step_allowed(13.0, Some(12), &SATSURIKU));
    assert!(step_allowed(12.0, Some(12), &SATSURIKU));
    assert!(step_allowed(99.0, None, &[]));
}

#[test]
fn listed_tags_are_read_as_numbers() {
    let tags: Vec<String> = ["12.1", "12.2", "x", "", "0"]
        .iter()
        .map(ToString::to_string)
        .collect();
    assert_eq!(extra_numbers(&tags), [12.1, 12.2]);
}

/// Spellings JavaScript's `Number` read otherwise, each read this way
/// on purpose and so deliberately unlike v0.19.0, whose renderer read
/// tags with `Number`. A provider writing `0x10`, `0b1` or `0o7`, or
/// wrapping a number in a byte-order mark, means no episode by it:
/// v0.19.0 reading `0x10` as episode 16 was JavaScript's leniency, not
/// a rule. U+0085 is a line break, space around the number like a
/// newline, so the tag still means 7.5, where v0.19.0 dropped it.
#[test]
fn tags_javascript_read_otherwise_are_read_as_decided() {
    for (tag, v0_19_0) in [
        ("0x10", 16.0),
        ("0X10", 16.0),
        ("0b1", 1.0),
        ("0B1", 1.0),
        ("0o7", 7.0),
        ("0O7", 7.0),
        ("\u{feff}7.5", 7.5),
        ("7.5\u{feff}", 7.5),
    ] {
        assert!(
            extra_numbers(&[tag.to_string()]).is_empty(),
            "{tag:?} names no episode (v0.19.0 read {v0_19_0})"
        );
    }
    for tag in ["\u{85}7.5", "7.5\u{85}"] {
        assert_eq!(
            extra_numbers(&[tag.to_string()]),
            [7.5],
            "{tag:?} names 7.5 (v0.19.0 dropped it)"
        );
    }
    // Where it shows: v0.19.0 opened Next from 15 onto 16 past a cap of
    // 12 beside the tag `0x10`; it stays shut.
    let hex = extra_numbers(&["0x10".to_string()]);
    assert_eq!(offered(around(15.0, Some(12), &hex).next), None);
    // Beside the tag `7.5` and a line break, Next from 7.2 goes to 7.5,
    // where v0.19.0 went to 8.
    let nel = extra_numbers(&["7.5\u{85}".to_string()]);
    assert_eq!(offered(around(7.2, None, &nel).next), Some(7.5));
}

/// The episode a step goes to, when it may be taken.
fn offered(step: Step) -> Option<f64> {
    step.open.then_some(step.episode)
}

#[test]
fn around_an_episode_are_the_steps_the_player_offers() {
    // Mid-show: both ways.
    let mid = around(5.0, Some(12), &[]);
    assert_eq!(
        (offered(mid.previous), offered(mid.next)),
        (Some(4.0), Some(6.0))
    );
    // The first episode has none before it, the last none after; each
    // is named all the same, as the player names a button it disables.
    assert_eq!(
        around(1.0, Some(12), &[]).previous,
        Step {
            episode: 0.0,
            open: false
        }
    );
    assert_eq!(
        around(12.0, Some(12), &[]).next,
        Step {
            episode: 13.0,
            open: false
        }
    );
    // Through the run of extras, and stopping at its end.
    assert_eq!(offered(around(12.0, Some(12), &SATSURIKU).next), None);
    assert_eq!(offered(around(12.1, Some(12), &SATSURIKU).next), Some(12.2));
    assert_eq!(offered(around(12.4, Some(12), &SATSURIKU).next), None);
    assert_eq!(
        offered(around(12.1, Some(12), &SATSURIKU).previous),
        Some(12.0)
    );
    // With no cap the next step is offered.
    assert_eq!(offered(around(40.0, None, &[]).next), Some(41.0));
    // A recap before episode 1 has nothing before it.
    assert_eq!(offered(around(0.5, Some(12), &[0.5]).previous), None);
    assert_eq!(offered(around(0.5, Some(12), &[0.5]).next), Some(1.0));
}

#[test]
fn the_default_download_range_is_the_whole_show() {
    assert_eq!(download(Some(13)), Span { from: 1, to: 13 });
    assert_eq!(download(Some(1)), Span { from: 1, to: 1 });
    // Unknown: a short range, so a stray count starts no long run.
    assert_eq!(
        download(None),
        Span {
            from: 1,
            to: DOWNLOAD_FALLBACK_END
        }
    );
    assert_eq!(DOWNLOAD_FALLBACK_END, 10);
    assert_eq!(download(Some(0)), Span { from: 1, to: 1 });
}

fn other(available: bool, count: Option<u32>) -> Option<Other> {
    Some(Other { available, count })
}

#[test]
fn the_other_audio_has_an_episode_only_on_a_count_that_covers_it() {
    let has = |standing, episode| other_audio(standing, episode).episode;
    assert_eq!(has(other(true, Some(12)), Some(12.0)), Some(true));
    // Carried, with no count: the show is proven, the episode is not.
    assert_eq!(has(other(true, None), Some(30.0)), None);
    assert_eq!(has(other(true, Some(3)), Some(5.0)), Some(false));
    assert_eq!(has(other(false, None), Some(1.0)), Some(false));
    assert_eq!(has(None, Some(1.0)), None);
    // A count covers whole episodes only.
    assert_eq!(has(other(true, Some(12)), Some(7.5)), None);
    assert_eq!(has(other(true, Some(12)), Some(7.0)), Some(true));
    assert_eq!(has(other(false, None), Some(7.5)), Some(false));
    // No episode named.
    assert_eq!(has(other(true, Some(12)), None), None);
    assert_eq!(has(other(false, None), None), Some(false));
}

#[test]
fn the_other_audio_has_the_show_on_any_positive_answer_but_a_count_of_zero() {
    let has = |standing| other_audio(standing, None).show;
    assert_eq!(has(other(true, Some(12))), Some(true));
    assert_eq!(has(other(true, None)), Some(true));
    assert_eq!(has(other(true, Some(0))), None);
    assert_eq!(has(other(false, None)), Some(false));
    assert_eq!(has(None), None);
}

/// The shared tag vectors (`tests/fixtures/tag-numbers/vectors.json`):
/// each tag names the episode the vector says, as this reads it. The
/// renderer's reader of a listed extra's tag (`tagEpisode`,
/// frontend/src/lib/play/episode-number.ts) is held to the same
/// vectors, so the two read every tag alike.
#[test]
fn every_shared_tag_vector_names_the_episode_it_says() {
    const VECTORS: &str = include_str!("../../../tests/fixtures/tag-numbers/vectors.json");
    let vectors: Vec<serde_json::Value> = serde_json::from_str(VECTORS).expect("the vectors read");
    assert!(vectors.len() >= 40, "the vectors are all there");
    for vector in vectors {
        let tag = vector["tag"].as_str().expect("a tag");
        let said: Vec<f64> = vector["episode"].as_f64().into_iter().collect();
        assert_eq!(extra_numbers(&[tag.to_string()]), said, "{tag:?}");
    }
}
