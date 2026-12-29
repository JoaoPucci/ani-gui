//! Property coverage for where a viewer goes next in a show.

use proptest::prelude::*;

use super::number::named_episode;
use super::*;

/// An episode as a history row can name it: whole, or an extra a
/// tenth to nine tenths past a whole one.
fn episode() -> impl Strategy<Value = f64> {
    (0u32..400, 0u32..10)
        .prop_map(|(whole, tenths)| f64::from(whole) + f64::from(tenths) / 10.0)
        .prop_filter("an episode is past zero", |e| *e > 0.0)
}

/// JavaScript's `\s`, listed here from the ECMAScript grammar
/// (WhiteSpace and LineTerminator) rather than read from the code
/// under test.
const JS_SPACE: &[char] = &[
    '\t', '\n', '\u{b}', '\u{c}', '\r', ' ', '\u{a0}', '\u{1680}', '\u{2000}', '\u{2001}',
    '\u{2002}', '\u{2003}', '\u{2004}', '\u{2005}', '\u{2006}', '\u{2007}', '\u{2008}', '\u{2009}',
    '\u{200a}', '\u{2028}', '\u{2029}', '\u{202f}', '\u{205f}', '\u{3000}', '\u{feff}',
];

/// The renderer's `parseHistoryEpisode`, `/^\s*(\d+(?:\.\d+)?)/`,
/// by hand: JavaScript's `\s` ([`JS_SPACE`]), the leading digits,
/// then a dot and digits when both follow. For the digits it is
/// written apart from `history_episode` but by the same reading, so
/// no independent oracle there: what holds both to the renderer is
/// the fixed cases, which `episode-number.test.ts` runs through
/// `parseHistoryEpisode` too.
fn parse_history_episode(raw: &str) -> Option<f64> {
    let t = raw.trim_start_matches(JS_SPACE);
    let whole: String = t.chars().take_while(char::is_ascii_digit).collect();
    if whole.is_empty() {
        return None;
    }
    let frac: String = t[whole.len()..]
        .strip_prefix('.')
        .map(|r| r.chars().take_while(char::is_ascii_digit).collect())
        .unwrap_or_default();
    let text = if frac.is_empty() {
        whole
    } else {
        format!("{whole}.{frac}")
    };
    text.parse::<f64>().ok().filter(|n| *n > 0.0)
}

fn extras() -> impl Strategy<Value = Vec<f64>> {
    proptest::collection::vec(
        episode().prop_filter("an extra", |e| e.fract() != 0.0),
        0..6,
    )
}

proptest! {
    /// Continue never substitutes: it plays episode 1, the last
    /// watched episode, or the one after it, and nothing else.
    #[test]
    fn resume_is_one_the_last_episode_or_the_one_after_it(
        last in proptest::option::of(episode()),
        cap in proptest::option::of(0u32..400),
        left in any::<bool>(),
    ) {
        let target = resume(last, cap, left);
        match last {
            None => prop_assert_eq!(target, 1.0),
            Some(last) => prop_assert!(
                target == last || target == next_episode(last, &[]),
                "{} from {}", target, last
            ),
        }
    }

    /// An episode left part-way is the one that plays, whatever the
    /// cap says.
    #[test]
    fn an_episode_left_part_way_is_the_target(
        last in episode(),
        cap in proptest::option::of(0u32..400),
    ) {
        prop_assert_eq!(resume(Some(last), cap, true), last);
    }

    /// Not left part-way, the target moves on exactly when the cap
    /// allows the next episode, and never past the cap.
    #[test]
    fn the_target_moves_on_only_inside_the_cap(
        last in episode(),
        cap in proptest::option::of(0u32..400),
    ) {
        let target = resume(Some(last), cap, false);
        let after = next_episode(last, &[]);
        match cap {
            None => prop_assert_eq!(target, after),
            Some(cap) if after <= f64::from(cap) => prop_assert_eq!(target, after),
            Some(_) => prop_assert_eq!(target, last),
        }
    }

    /// A step forward lands past the episode and a step back before
    /// it, and each stays beside the same whole episode or moves to
    /// the next one.
    #[test]
    fn a_step_moves_one_way_and_no_further_than_the_next_whole_episode(
        from in episode(),
        extras in extras(),
    ) {
        let after = next_episode(from, &extras);
        let before = previous_episode(from, &extras);
        prop_assert!(after > from);
        prop_assert!(before < from);
        prop_assert!(after <= from.floor() + 1.0);
        prop_assert!(before >= from.ceil() - 1.0);
        // A step between extras lands on a listed one.
        if after.fract() != 0.0 {
            prop_assert!(extras.contains(&after));
        }
        if before.fract() != 0.0 {
            prop_assert!(extras.contains(&before));
        }
    }

    /// What is offered around an episode is what a step reaches and
    /// may land on.
    #[test]
    fn around_offers_exactly_the_steps_that_are_allowed(
        playing in episode(),
        cap in proptest::option::of(0u32..400),
        extras in extras(),
    ) {
        let offered = around(playing, cap, &extras);
        let after = next_episode(playing, &extras);
        let before = previous_episode(playing, &extras);
        prop_assert_eq!(
            offered.next,
            Step { episode: after, open: step_allowed(after, cap, &extras) }
        );
        prop_assert_eq!(offered.previous, Step { episode: before, open: before >= 1.0 });
    }

    /// A history row that opens with a number names it, and nothing
    /// panics on any text.
    #[test]
    fn a_row_names_the_number_it_opens_with(
        whole in 1u32..5000,
        fraction in proptest::option::of(1u32..10),
        rest in "(-[0-9]{1,4})?",
        junk in "\\PC{0,8}",
    ) {
        let written = fraction.map_or_else(|| whole.to_string(), |f| format!("{whole}.{f}"));
        let named: f64 = written.parse().expect("a number");
        prop_assert_eq!(history_episode(&format!("{written}{rest}")), Some(named));
        let _ = history_episode(&junk);
    }

    /// A history row reads exactly as the renderer reads it, past any
    /// leading space, JavaScript's or not.
    #[test]
    fn a_row_reads_as_the_renderer_reads_it(
        lead in "[ \t\u{a0}\u{1680}\u{2028}\u{3000}\u{feff}\u{85}\u{180e}\u{200b}]{0,2}",
        raw in "[0-9]{0,3}(\\.[0-9]{0,2}){0,2}[-a-z ]{0,3}",
    ) {
        let row = format!("{lead}{raw}");
        prop_assert_eq!(history_episode(&row), parse_history_episode(&row));
    }

    /// A label that is one plain number past zero names it, with or
    /// without space around it. The same number with anything after
    /// it names nothing, a range included, which is where this reader
    /// parts from a history row's. Whatever it names is a number past
    /// zero, on any text.
    #[test]
    fn a_label_names_an_episode_only_when_all_of_it_is_one_number(
        whole in 1u32..5000,
        fraction in proptest::option::of(1u32..10),
        tail in "(-[0-9]{1,4}|[a-z]{1,3}|\\.[a-z])",
        (before, after) in ("[ \\t]{0,2}", "[ \\t]{0,2}"),
        junk in "\\PC{0,8}",
        odd in "(-?[0-9]{1,3}(\\.[0-9])?|inf|-inf|nan|NaN|infinity|0|0\\.0|-0)",
    ) {
        let written = fraction.map_or_else(|| whole.to_string(), |f| format!("{whole}.{f}"));
        let named: f64 = written.parse().expect("a number");
        prop_assert_eq!(named_episode(&written), Some(named));
        prop_assert_eq!(named_episode(&format!("{before}{written}{after}")), Some(named));
        prop_assert_eq!(named_episode(&format!("{written}{tail}")), None);
        // The lenient reader takes the same text by its first number.
        prop_assert_eq!(history_episode(&format!("{written}{tail}")), Some(named));
        for text in [&junk, &odd] {
            if let Some(episode) = named_episode(text) {
                prop_assert!(episode.is_finite() && episode > 0.0, "{text:?}");
            }
        }
        // A number that is not past zero, or is no number an episode
        // has, names nothing, and one that is names itself.
        let read = odd.parse::<f64>().ok().filter(|n| n.is_finite() && *n > 0.0);
        prop_assert_eq!(named_episode(&odd), read);
        // Every tag `extra_numbers` keeps is one this reader names.
        let tags = vec![written.clone(), format!("{written}{tail}"), junk.clone(), odd.clone()];
        let kept: Vec<f64> = tags.iter().filter_map(|tag| named_episode(tag)).collect();
        prop_assert_eq!(extra_numbers(&tags), kept);
    }

    /// The default range starts at 1 and never ends before it.
    #[test]
    fn the_default_range_is_never_empty(max in proptest::option::of(any::<u32>())) {
        let span = download(max);
        prop_assert_eq!(span.from, 1);
        prop_assert!(span.to >= 1);
        if let Some(max) = max.filter(|m| *m >= 1) {
            prop_assert_eq!(span.to, max);
        }
    }

    /// The other audio is never said to have an episode its count
    /// does not cover, and never said to have a show it lacks.
    #[test]
    fn the_other_audio_is_claimed_only_on_evidence(
        available in any::<bool>(),
        count in proptest::option::of(0u32..400),
        episode in proptest::option::of(episode()),
    ) {
        let said = other_audio(Some(Other { available, count }), episode);
        if said.episode == Some(true) {
            let (count, episode) = (count.expect("a count"), episode.expect("an episode"));
            prop_assert!(available && episode.fract() == 0.0 && episode <= f64::from(count));
        }
        if !available {
            prop_assert_eq!(said.show, Some(false));
            prop_assert_eq!(said.episode, Some(false));
        }
        if said.show == Some(true) {
            prop_assert!(available && count != Some(0));
        }
    }

    /// Every shared tag vector (`tests/fixtures/tag-numbers`), in any
    /// of Unicode's space, names the episode it says: the backend's half
    /// of the agreement the renderer's `tagEpisode` is held to by the
    /// same property (`frontend/src/lib/play/tag-episode.test.ts`).
    #[test]
    fn a_shared_tag_vector_in_unicode_space_names_the_episode_it_says(
        pick in any::<prop::sample::Index>(),
        before in prop::collection::vec(prop::sample::select(UNICODE_SPACE), 0..3),
        after in prop::collection::vec(prop::sample::select(UNICODE_SPACE), 0..3),
    ) {
        let vectors = tag_vectors();
        let (tag, episode) = &vectors[pick.index(vectors.len())];
        let padded: String = before.iter().copied().chain(tag.chars()).chain(after.iter().copied()).collect();
        prop_assert_eq!(named_episode(&padded), *episode, "{:?}", padded);
    }
}

/// Unicode's White_Space, listed here from the Unicode property rather
/// than read from `str::trim`.
const UNICODE_SPACE: &[char] = &[
    '\t', '\n', '\u{b}', '\u{c}', '\r', ' ', '\u{85}', '\u{a0}', '\u{1680}', '\u{2000}',
    '\u{2001}', '\u{2002}', '\u{2003}', '\u{2004}', '\u{2005}', '\u{2006}', '\u{2007}', '\u{2008}',
    '\u{2009}', '\u{200a}', '\u{2028}', '\u{2029}', '\u{202f}', '\u{205f}', '\u{3000}',
];

/// The shared tag vectors, each tag with the episode it names.
fn tag_vectors() -> Vec<(String, Option<f64>)> {
    const VECTORS: &str = include_str!("../../../tests/fixtures/tag-numbers/vectors.json");
    let vectors: Vec<serde_json::Value> = serde_json::from_str(VECTORS).expect("the vectors read");
    vectors
        .iter()
        .map(|v| {
            (
                v["tag"].as_str().expect("a tag").to_owned(),
                v["episode"].as_f64(),
            )
        })
        .collect()
}
