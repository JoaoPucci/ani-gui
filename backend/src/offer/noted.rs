//! What a play found missing, read into what the check offers and
//! what a card is told.
//!
//! A source that answered a play "not there" for an episode keeps
//! that as its note of the episode ([`crate::sources::notes`]), and the
//! note answers for an hour ([`crate::sources::notes::NOT_THERE_SECS`]).
//! The play's plan passes the source over while it does
//! ([`super::plan`]). The check reads it the same way: an episode a
//! source noted is not among what that source holds, so an episode
//! every source that holds it noted is held back rather than offered,
//! and a card's yes from a source left with nothing to play is a no.
//! Nothing here asks a site: the notes, and what a source has kept,
//! are read as they are. Once a note runs out the episode is offered
//! again, and the next play asks the sites afresh. Only a show known
//! to have finished is held so ([`notes::holds_for`]): an episode of
//! one still airing, or whose status is not known, is offered whatever
//! was noted. The batch, where it has no status or no count for the
//! show, lists such a yes only when it would also be one with what is
//! missing read as finished, or as one episode
//! ([`crate::offer::answer::kept_verdicts`]).

use crate::cache::SqlitePool;
use crate::offer::card::Said;
use crate::offer::merge::Facts;
use crate::offer::standing::Seated;
use crate::sources::facts::{now, ShowScope};
use crate::sources::{notes, Audio, Ceiling, Cx, RequestClass, ShowQuery, SiteAccess, SourceId};

/// `facts`, what `source` says of `show` in `audio`, with the episodes
/// it still has nothing for at `now`, as it noted them, taken out of
/// what it holds: for a show known to have finished alone
/// ([`notes::holds_for`]).
#[must_use]
pub fn heeded(
    pool: &SqlitePool,
    source: SourceId,
    show: &ShowQuery,
    audio: Audio,
    facts: Facts,
    now: u64,
) -> Facts {
    let Facts::Carried(held) = facts else {
        return facts;
    };
    if !notes::holds_for(pool, show) {
        return Facts::Carried(held);
    }
    let Some(reach) = held.reach.filter(|reach| *reach >= 1) else {
        return Facts::Carried(held);
    };
    let scope = ShowScope::new(source, &show.kitsu_id, audio);
    Facts::Carried(held.taken_out(&notes::not_there_upto(pool, &scope, reach, now)))
}

/// What the source at `seat` `said` to a card about `show` in
/// `audio`, as the card is told it: a yes from a source whose every
/// episode it holds, as it kept them, is noted as not there is a no.
/// A source that noted nothing of the show is read for nothing more.
pub async fn told(
    pool: &SqlitePool,
    seat: &Seated,
    show: &ShowQuery,
    audio: Audio,
    said: Said,
) -> Said {
    if said != Said::Yes {
        return said;
    }
    let (source, now) = (seat.source.descriptor().id, now());
    let scope = ShowScope::new(source, &show.kitsu_id, audio);
    if !notes::holds_for(pool, show)
        || notes::not_there_upto(pool, &scope, u32::MAX, now).is_empty()
    {
        return said;
    }
    let cx = Cx {
        class: RequestClass::CardCheck,
        site: SiteAccess::Closed,
    };
    // The show is known to have finished, so Kitsu's count is its
    // ceiling: a reach kept by a play rather than a walk vouches for
    // that count alone.
    let ceiling = show.episode_count.map_or(Ceiling::Unknown, Ceiling::Count);
    let kept = Facts::of(&seat.source.survey(&cx, show, audio, ceiling).await);
    match heeded(pool, source, show, audio, kept, now) {
        Facts::Carried(held) if held.noted_out() => Said::No,
        _ => said,
    }
}
