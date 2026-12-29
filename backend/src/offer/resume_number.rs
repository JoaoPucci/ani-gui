//! An episode's number, read from how it is written: a history row,
//! a listed extra's tag.

/// Whether `episode` is a whole episode.
pub(super) fn whole(episode: f64) -> bool {
    episode.fract() == 0.0
}

/// Whether `episode` is an episode at all: a number past zero.
pub(super) fn names_an_episode(episode: f64) -> bool {
    episode.is_finite() && episode > 0.0
}

/// The episode a history row names, read by the number it starts
/// with: a recap's `7.5` is 7.5, and a range-shaped row (`1-12`) is
/// its first episode. `None` when the row opens with no number past
/// zero.
#[must_use]
pub fn history_episode(raw: &str) -> Option<f64> {
    // Past the space the renderer's `\s` skips.
    let text = raw.trim_start_matches(crate::watch_order::js_text::is_js_space);
    let digits = |s: &str| s.bytes().take_while(u8::is_ascii_digit).count();
    let lead = digits(text);
    if lead == 0 {
        return None;
    }
    // A fraction counts only with a digit after the point.
    let fraction = text[lead..]
        .strip_prefix('.')
        .map(digits)
        .filter(|n| *n > 0)
        .map_or(0, |n| n + 1);
    text[..lead + fraction]
        .parse::<f64>()
        .ok()
        .filter(|episode| names_an_episode(*episode))
}

/// The episode `raw` names when the whole of it is one number past
/// zero: a listed extra's tag. The renderer reads it this way
/// (`tagEpisode`), held to it by the shared vectors in
/// `tests/fixtures/tag-numbers`. Where JavaScript's `Number` reads a
/// tag otherwise (`0x10`, a byte-order mark, U+0085), this reading is
/// the decided one, not a slip to bring in line with `Number`.
#[must_use]
pub(super) fn named_episode(raw: &str) -> Option<f64> {
    raw.trim()
        .parse::<f64>()
        .ok()
        .filter(|episode| names_an_episode(*episode))
}

/// The listed extra tags as numbers, dropping any that names no
/// episode.
#[must_use]
pub fn extra_numbers(tags: &[String]) -> Vec<f64> {
    tags.iter().filter_map(|tag| named_episode(tag)).collect()
}
