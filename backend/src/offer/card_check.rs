//! A card's check: the sources asked in their order, each for its own
//! "carried" fact, until one has the show.

use std::sync::Arc;

use super::{verdict, Said, Verdict};
use crate::app::AppState;
use crate::cache::SqlitePool;
use crate::commands::availability::AvailabilityArgs;
use crate::foundation::witness::Witness;
use crate::foundation::{placing, Ask, Show};
use crate::offer::merge::Standing;
use crate::offer::standing::{self, Seated};
use crate::offer::SourcesOn;
use crate::sources::{Audio, Cx, Filing, RequestClass, ShowQuery, SiteAccess, SourceId};

/// The verdict on the show `args` names, in the audio it names, from
/// the sources switched on: where the show is asked for by number is
/// read as a card reads it ([`placing::for_card`]), and each source
/// asked by number is asked at its site's pace for cards.
///
/// Nobody waits on a card, so everything the check sends counts as
/// background with AniList's gate, whichever route asked it, and its
/// read of where the show is filed takes the gate's spare turns
/// ([`crate::meta::anilist_gate::Class::Spare`]), cut short at the
/// card's budget.
pub async fn check(state: &Arc<AppState>, on: SourcesOn, args: &AvailabilityArgs) -> Verdict {
    crate::meta::anilist_gate::in_background(async {
        let seated = standing::seated_for_cards(state, on);
        let show = placed(state, on, args).await;
        let (verdict, heard) = heard(&state.cache_pool, &show.query, audio_of(args), &seated).await;
        for (id, said) in heard {
            crate::sources::verdicts::count_card(&state.cache_pool, id, card_of(said));
        }
        verdict
    })
    .await
}

/// The audio `args` asks about: `dub` when it says so, else `sub`,
/// as the released check reads it.
fn audio_of(args: &AvailabilityArgs) -> Audio {
    Audio::for_mode(&args.mode)
        .filter(|audio| *audio == Audio::Dub)
        .unwrap_or(Audio::Sub)
}

/// The show `args` names, placed for a card, with what the card was
/// handed where nothing was read.
async fn placed(state: &Arc<AppState>, on: SourcesOn, args: &AvailabilityArgs) -> Show {
    let ask = Ask {
        kitsu_id: args.kitsu_id.as_deref().unwrap_or_default(),
        title: &args.title,
        aliases: &args.alt_titles,
        episode: None,
    };
    let show = if ask.kitsu_id.is_empty() {
        // Nothing to read: only a source with a list of its own can
        // be asked about it.
        let unread = Show::unread(&ask);
        Show {
            query: ShowQuery {
                filing: Filing::NoEntry,
                ..unread.query
            },
            ..unread
        }
    } else {
        let cx = Cx {
            class: RequestClass::CardCheck,
            site: SiteAccess::Open,
        };
        let witnesses = standing::card_witnesses(state, on);
        let witnesses: Vec<&dyn Witness> = witnesses.iter().map(AsRef::as_ref).collect();
        placing::for_card(state, on, &ask, &cx, &witnesses).await
    };
    handed(show, args)
}

/// `show` with what the card was handed where nothing was read of it.
fn handed(mut show: Show, args: &AvailabilityArgs) -> Show {
    let query = &mut show.query;
    query.year = query.year.or(args.year);
    query.subtype = query.subtype.take().or_else(|| args.subtype.clone());
    query.status = query.status.take().or_else(|| args.status.clone());
    query.episode_count = query.episode_count.or(args.episode_count);
    show
}

/// [`heard`]'s verdict alone, over a cache with no notes in it.
#[cfg(test)]
pub(crate) async fn traverse(show: &ShowQuery, audio: Audio, seated: &[Seated]) -> Verdict {
    let pool = crate::cache::open_in_memory().expect("in-memory cache");
    traverse_in(&pool, show, audio, seated).await
}

/// [`heard`]'s verdict alone, reading the notes in `pool`.
#[cfg(test)]
pub(crate) async fn traverse_in(
    pool: &SqlitePool,
    show: &ShowQuery,
    audio: Audio,
    seated: &[Seated],
) -> Verdict {
    heard(pool, show, audio, seated).await.0
}

/// The verdict on `show` in `audio` from the sources `seated`, asked
/// in their order: a source that can be asked is asked, answering
/// from what it kept where that settles it; one that cannot is read
/// for what it kept. The first yes ends it, but for one from a source
/// left with nothing to play by what plays found missing, read from
/// `pool` ([`crate::offer::noted::told`]), which is a no. With the
/// verdict, what each source asked told the card, as it said it.
async fn heard(
    pool: &SqlitePool,
    show: &ShowQuery,
    audio: Audio,
    seated: &[Seated],
) -> (Verdict, Vec<(SourceId, Said)>) {
    let mut said = Vec::new();
    let mut heard = Vec::new();
    let mut denied = Denied::default();
    for seat in seated
        .iter()
        .filter(|seat| seat.source.descriptor().addressing.addresses(show))
    {
        let usable = seat.standing == Standing::Usable;
        let cx = Cx {
            class: RequestClass::CardCheck,
            site: if usable {
                SiteAccess::Open
            } else {
                SiteAccess::Closed
            },
        };
        let answer = seat.source.carries(&cx, show, audio).await;
        let one = Said::of(&answer, usable);
        heard.push((seat.source.descriptor().id, one));
        let one = crate::offer::noted::told(pool, seat, show, audio, one).await;
        let one = denied.told(pool, &cx, seat, (show, audio), one).await;
        said.push(one);
        if one == Said::Yes {
            break;
        }
    }
    (verdict(&said), heard)
}

/// The sources asked by number a check heard say no, as it heard them
/// in their order, and whether every one it asked did.
#[derive(Default)]
pub(crate) struct Denied {
    asked: usize,
    said_no: Vec<crate::sources::SourceId>,
}

impl Denied {
    /// What `seat` said, `said`, as the check reads it: a source asked
    /// by number is counted, and one with a list of its own is read
    /// against what those before it said ([`crate::offer::embeds::told`]).
    pub(crate) async fn told(
        &mut self,
        pool: &SqlitePool,
        cx: &Cx,
        seat: &Seated,
        asked: (&ShowQuery, Audio),
        said: Said,
    ) -> Said {
        use crate::sources::Addressing;
        match seat.source.descriptor().addressing {
            Addressing::ByTrackerNumber => {
                self.asked += 1;
                if said == Said::No {
                    self.said_no.push(seat.source.descriptor().id);
                }
                said
            }
            Addressing::ByOwnListing => {
                let every = if self.said_no.len() == self.asked {
                    self.said_no.as_slice()
                } else {
                    &[]
                };
                crate::offer::embeds::told(pool, cx, seat, asked, said, every).await
            }
        }
    }
}

/// What Diagnostics counts of `said`.
const fn card_of(said: Said) -> crate::sources::verdicts::Card {
    use crate::sources::verdicts::Card;
    match said {
        Said::Yes => Card::Yes,
        Said::No => Card::No,
        Said::NotKnown | Said::Unreached | Said::Unasked => Card::NotKnown,
    }
}

#[cfg(test)]
#[path = "card_check_test.rs"]
mod tests;

#[cfg(test)]
#[path = "card_noted_test.rs"]
mod noted_tests;

#[cfg(test)]
#[path = "card_embeds_test.rs"]
mod embeds_tests;
