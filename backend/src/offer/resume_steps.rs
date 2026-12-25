//! The episode before and after another, among the extras listed
//! beside whole episodes.

use super::number::whole;

/// The listed extras beside the same whole episode as `extra`.
fn siblings(extra: f64, extras: &[f64]) -> impl Iterator<Item = f64> + '_ {
    let anchor = extra.floor();
    extras
        .iter()
        .copied()
        .filter(move |e| !whole(*e) && e.floor() == anchor)
}

/// The episode after `episode`: one more for a whole episode; for a
/// fractional extra, the listed extra after it beside the same
/// episode, else the whole episode above.
#[must_use]
pub fn next_episode(episode: f64, extras: &[f64]) -> f64 {
    if whole(episode) {
        return episode + 1.0;
    }
    siblings(episode, extras)
        .filter(|e| *e > episode)
        .fold(None, |least: Option<f64>, e| {
            Some(least.map_or(e, |l| l.min(e)))
        })
        .unwrap_or_else(|| episode.ceil())
}

/// The episode before `episode`: one less for a whole episode; for a
/// fractional extra, the listed extra before it beside the same
/// episode, else the whole episode below. May be zero, which is no
/// episode.
#[must_use]
pub fn previous_episode(episode: f64, extras: &[f64]) -> f64 {
    if whole(episode) {
        return episode - 1.0;
    }
    siblings(episode, extras)
        .filter(|e| *e < episode)
        .fold(None, |most: Option<f64>, e| {
            Some(most.map_or(e, |m| m.max(e)))
        })
        .unwrap_or_else(|| episode.floor())
}

/// Whether a step to `target` stays among what can be played: up to
/// `cap` (no cap is no bound), or onto one of the listed `extras`.
#[must_use]
pub fn step_allowed(target: f64, cap: Option<u32>, extras: &[f64]) -> bool {
    cap.is_none_or(|cap| target <= f64::from(cap)) || extras.contains(&target)
}
