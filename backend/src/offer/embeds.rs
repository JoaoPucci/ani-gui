//! A yes from a source with a list of its own, read against what the
//! same check heard the sources asked by number say.
//!
//! hianime's server rows embed other sites' pages. When megaplay and
//! zokoanime have both said they do not have a show and hianime says
//! it does, hianime's yes often stands on one of their pages: Pokemon
//! Black and White 2's film lists two rows, both embedding zokoanime's
//! page by number for it, which zokoanime has just said it lacks. A
//! play of it fails at once. So every check that hears that (a card's,
//! the batch, the show page's, a check again) reads the pages hianime's
//! rows embed for the show's first episode ([`crate::sources::Source::embeds`]),
//! and when every one is a page by number of a site the check heard say
//! it lacks the show in that audio ([`super::embeds_rule`]), hianime's
//! yes is a no, drawn as any no.
//!
//! - **Only a show known to have finished** ([`notes::holds_for`]): one
//!   still airing, or whose status is not known, keeps its yes, and its
//!   rows are not read.
//! - **Only where hianime alone claims it**: every source asked by
//!   number that addresses the show said no. One that did not answer
//!   leaves the yes.
//! - **A row in any other form keeps the yes**: megaplay's own
//!   numbering (`/stream/s-2/<id>/<audio>`), another host, or no row
//!   read at all.
//! - **A series whose site asked by number carries it** and lacks only
//!   the episode the rows were read for has that episode held from
//!   hianime too, and nothing more.
//!
//! Nothing is kept here: the verdict is read afresh each time from the
//! rows hianime kept and from what the sources asked by number kept,
//! so it holds exactly as long as their "not carried" does. hianime
//! reads the rows from what it remembers before it asks its site, and
//! asks at most once for the one episode.

use crate::cache::SqlitePool;
use crate::offer::card::Said;
use crate::offer::embeds_rule::{stands_on_lack, Lacking};
use crate::offer::merge::{Facts, SourceView};
use crate::offer::standing::Seated;
use crate::sources::registry::clients::direct_site;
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
/// episode. `None` for a source not asked by number, or a show it
/// asks by no entry.
fn lacking(show: &ShowQuery, id: SourceId, episode: Option<u32>) -> Option<Lacking> {
    let site = direct_site(id)?;
    match show.numbered(episode.unwrap_or(FIRST)) {
        Numbered::At { entry, episode: at } => Some(Lacking {
            site,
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
