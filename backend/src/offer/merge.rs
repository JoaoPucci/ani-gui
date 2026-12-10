//! What of a show can be played, and how far, from every source's
//! own facts.
//!
//! Each video source says what it holds of a show in one audio, and
//! [`merge`] unites those sayings into one answer, the [`ShowOffer`]
//! the pages read. Nothing in it is one source's saved answer: an
//! episode is offered when any source that can be asked now holds
//! it, and the count offered is as far as those sources reach
//! together.
//!
//! A source arrives here as a [`SourceView`]: whether it can be
//! asked now, and what it says. It arrives without a name. The merge
//! cannot tell a source that is down from any other that cannot be
//! asked, and a source that is switched off is not among the views
//! at all. A source asked for this answer whose site did not answer,
//! and on a check again one that cannot be asked whose kept facts
//! hold the show, arrives [`Standing::Silent`], with what it kept
//! from before: that is withheld, and may not be all it holds. So no field of the
//! answer, and no reason in it, names a source. A copy's key is the
//! one thing a source wrote that is passed on: the address the source
//! that lists the copy gave it, unread here, for a play to hand back.
//!
//! [`merge`] is a pure reading of what it is handed. It reads no
//! clock: how long a source's fact stays good is that source's own
//! rule, settled before its view is built.

use crate::sources::Ceiling;

#[path = "merge_class.rs"]
mod class;
#[path = "merge_facts.rs"]
mod facts;
#[path = "merge_gathered.rs"]
mod gathered;
#[path = "merge_kept.rs"]
mod kept;
#[path = "merge_told.rs"]
mod told;
#[path = "merge_view.rs"]
mod view;

use class::{Class, United};
pub use facts::{Facts, Holdings};
pub use kept::with_kept;
use told::revision;
pub use told::{OfferedVersion, Reason, ShowOffer, Unsettled, Withheld};
pub use view::{anything_playable, reach_together, SourceView, Standing};

/// What the answer is asked with, beside the sources' views.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Asked {
    /// How far the catalogue says the show goes.
    pub ceiling: Ceiling,
}

/// How far the catalogue says the show goes, when it says.
const fn counted(ceiling: Ceiling) -> Option<u32> {
    match ceiling {
        Ceiling::Count(n) | Ceiling::Hint(n) => Some(n),
        Ceiling::Unknown => None,
    }
}

/// What of a show can be played, and how far, from `views`: every
/// source that is switched on and can address the show, each with
/// what it says in the audio asked.
///
/// - An episode can be played when a source that can be asked holds
///   it. The count is the end of the unbroken run of such episodes
///   from 1, and playable episodes past a gap are listed apart.
/// - An episode that exists and cannot be played is withheld, with
///   the reason: a source that cannot be asked holds it or may, or
///   every source answered and none holds it. Nothing is withheld
///   past what a source reaches or the catalogue counts, so a show
///   on air with no hint of how far it has got withholds nothing
///   ahead. Nothing is withheld that a source may yet say it holds:
///   one whose reading is still out, or one that can be asked and
///   has not read how far it goes.
/// - Extras and copies are those of the sources that can be asked.
///   An extra nobody can play is left out.
/// - With nothing to play, the answer is a verdict only when every
///   source denied the show.
#[must_use]
pub fn merge(asked: &Asked, views: &[SourceView]) -> ShowOffer {
    merged(asked, views)
}

/// `offer`, its mark made again for what it now says.
#[must_use]
pub fn remarked(mut offer: ShowOffer) -> ShowOffer {
    offer.revision = revision(&offer);
    offer
}

fn merged(asked: &Asked, views: &[SourceView]) -> ShowOffer {
    let united = United { views };
    let available = united.held(Standing::Usable).next().is_some();
    let known_upto = united.top().max(counted(asked.ceiling));
    let runs = known_upto.map_or_else(Vec::new, |upto| united.runs(upto));
    let playable = || {
        runs.iter()
            .filter(|(_, class)| *class == Class::Playable)
            .map(|(span, _)| *span)
    };
    let run = playable()
        .next()
        .filter(|span| span.from == 1)
        .map_or(0, |span| span.to);
    // A count is stated only when a source that can be asked read
    // how far it goes.
    let counts = united
        .held(Standing::Usable)
        .any(|held| held.reach.is_some());
    let episode_count = counts.then_some(run);

    let extra_episodes = united.extras();

    let mut offer = ShowOffer {
        available,
        episode_count,
        unsettled: if available { None } else { united.unsettled() },
        versions: united
            .held(Standing::Usable)
            .flat_map(|held| held.versions.iter().map(OfferedVersion::from))
            .collect(),
        known_upto,
        also_playable: playable().filter(|span| span.from > run).collect(),
        withheld: runs
            .iter()
            .filter_map(|(span, class)| {
                class.withheld().map(|reason| Withheld {
                    from: span.from,
                    to: span.to,
                    reason,
                })
            })
            .collect(),
        extra_episodes,
        joined: Vec::new(),
        pending: views.iter().any(|view| view.pending),
        revision: String::new(),
    };
    offer.revision = revision(&offer);
    offer
}

#[cfg(test)]
#[path = "merge_test.rs"]
mod tests;

#[cfg(test)]
#[path = "merge_prop_test.rs"]
mod prop_tests;
