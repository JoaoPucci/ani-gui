//! A yes from a source with a list of its own, read against what the
//! same check heard the sources asked by number say.
//!
//! The server rows of a source with a list of its own embed other
//! sites' pages, and many are a source asked by number's page by
//! number. When every source asked by number has said it does not
//! have a show and the listing source says it does, that yes often
//! stands on one of their pages: a film whose two rows both embed the
//! page by number of a source that has just said it lacks it. A play
//! of it can only fail. So every check that hears that (a card's, the
//! batch, the show page's, a check again) reads the pages the listing
//! source's rows embed for the show's first episode
//! ([`crate::sources::Source::embeds`]), and when every one is the page
//! by number of a source the check heard say it lacks the show in that
//! audio ([`crate::sources::registry::embeds`]), the yes is a no, drawn
//! as any no.
//!
//! - **Only a show known to have finished** ([`notes::holds_for`]): one
//!   still airing, or whose status is not known, keeps its yes, and its
//!   rows are not read.
//! - **Only where the listing source alone claims it**: every source
//!   asked by number that addresses the show said no. One that did not
//!   answer leaves the yes.
//! - **A row in any other form keeps the yes**: a site's own numbering,
//!   another host, or no row read at all.
//! - **A series a source asked by number carries** and lacks only the
//!   episode the rows were read for has that episode held from the
//!   listing source too, and nothing more.
//!
//! Nothing is kept here: the verdict is read afresh each time from the
//! rows the listing source kept and from what the sources asked by
//! number kept, so it holds exactly as long as their "not carried"
//! does. The listing source reads the rows from what it remembers
//! before it asks its site, and asks at most once for the one episode.

use crate::cache::SqlitePool;
use crate::offer::card::Said;
use crate::offer::merge::{Facts, SourceView};
use crate::offer::standing::Seated;
use crate::sources::registry::embeds::{stands_on_lack, Lacking};
use crate::sources::{notes, Addressing, Audio, Cx, Numbered, ShowQuery, SourceId};

/// The episode whose embedded pages a check reads: the show's first,
/// the one a list numbers first. No check asks about an episode of its
/// own.
pub(crate) const FIRST: u32 = 1;

/// What the source at `seat`, with a list of its own, `said` to a
/// card about `show` in `audio`, as the card is told it, `denied` being
/// the sources asked by number that the same check heard say no, when
/// every one that addresses the show did; empty otherwise. A yes whose
/// pages all stand on their lack is a no.
pub(crate) async fn told(
    pool: &SqlitePool,
    cx: &Cx,
    seat: &Seated,
    (show, audio): (&ShowQuery, Audio),
    said: Said,
    denied: &[SourceId],
) -> Said {
    if said != Said::Yes || denied.is_empty() || !notes::holds_for(pool, show) {
        return said;
    }
    let lacking: Vec<Lacking> = denied
        .iter()
        .filter_map(|id| lacking(show, *id, None))
        .collect();
    if stands(cx, seat, (show, audio), &lacking).await {
        Said::No
    } else {
        said
    }
}

/// `views`, what each of `seats` says of `show` in `audio`, with the
/// view of a source with a list of its own read against the others':
/// not carried where its pages all stand on a lack of the show by
/// every source asked by number, and without the first episode where
/// they stand on a lack of that episode alone. Its site is asked as
/// `cx` says, and only when every source asked by number lacks that
/// episode.
pub(crate) async fn heeded(
    pool: &SqlitePool,
    cx: &Cx,
    (show, audio): (&ShowQuery, Audio),
    seats: &[&Seated],
    views: &mut [SourceView],
) {
    let Some(read) = to_read(pool, show, seats, views) else {
        return;
    };
    if !stands(cx, seats[read.listed], (show, audio), &read.lacking).await {
        return;
    }
    let view = &mut views[read.listed];
    view.facts = match std::mem::replace(&mut view.facts, Facts::Unknown) {
        _ if read.whole => Facts::NotCarried,
        Facts::Carried(held) => Facts::Carried(held.taken_out(&[FIRST])),
        other => other,
    };
}

/// What [`heeded`] reads the pages against.
struct ToRead {
    /// Which of the views is the source with a list of its own.
    listed: usize,
    /// Whether every source asked by number lacks the whole show.
    whole: bool,
    /// What each of them lacks.
    lacking: Vec<Lacking>,
}

/// What `views`, what each of `seats` says of `show`, leave to read:
/// `None` unless a source with a list of its own holds something, every
/// source asked by number (one at least) lacks the first episode, and
/// the show is known to have finished.
fn to_read(
    pool: &SqlitePool,
    show: &ShowQuery,
    seats: &[&Seated],
    views: &[SourceView],
) -> Option<ToRead> {
    let listed = seats
        .iter()
        .zip(views)
        .position(|(seat, view)| listing(seat) && view.facts.held().is_some())?;
    let mut lacks = Vec::new();
    for (seat, view) in seats.iter().zip(views) {
        if !listing(seat) {
            lacks.push((seat.source.descriptor().id, lack_of(&view.facts)?));
        }
    }
    if lacks.is_empty() || !notes::holds_for(pool, show) {
        return None;
    }
    let whole = lacks.iter().all(|(_, whole)| *whole);
    let lacking = lacks
        .iter()
        .filter_map(|(id, whole)| lacking(show, *id, (!whole).then_some(FIRST)))
        .collect();
    Some(ToRead {
        listed,
        whole,
        lacking,
    })
}

/// Whether `seat` is a source with a list of its own.
fn listing(seat: &Seated) -> bool {
    seat.source.descriptor().addressing == Addressing::ByOwnListing
}

/// What a source asked by number that says `facts` lacks of the first
/// episode: the whole show (`Some(true)`), that episode alone
/// (`Some(false)`: it holds the show and, as far as it read, not that
/// episode), or nothing (`None`).
fn lack_of(facts: &Facts) -> Option<bool> {
    match facts {
        Facts::NotCarried => Some(true),
        Facts::Carried(held) if held.reach.is_some() && !held.holds(FIRST) => Some(false),
        _ => None,
    }
}

/// What `id`, asked by number, lacks of `show`: the entry it asks the
/// show by, and of it the show's episode `episode` alone, or every
/// episode. `None` for a show it asks by no entry.
fn lacking(show: &ShowQuery, id: SourceId, episode: Option<u32>) -> Option<Lacking> {
    match show.numbered(episode.unwrap_or(FIRST)) {
        Numbered::At { entry, episode: at } => Some(Lacking {
            source: id,
            entry,
            episode: episode.map(|_| at),
        }),
        _ => None,
    }
}

/// Whether the pages `seat` names for the first episode of `show` in
/// `audio`, asked as `cx` says, all stand on `lacking`. Nothing is
/// asked when nothing is lacking.
async fn stands(
    cx: &Cx,
    seat: &Seated,
    (show, audio): (&ShowQuery, Audio),
    lacking: &[Lacking],
) -> bool {
    if lacking.is_empty() {
        return false;
    }
    seat.source
        .embeds(cx, show, audio, FIRST)
        .await
        .is_some_and(|pages| stands_on_lack(&pages, audio, lacking))
}
