//! The answer to "what of this show can be played, and how far", put
//! together from the sources.
//!
//! [`offer`] reads what the catalogue knows of the show, asks each
//! source that is switched on what it holds, and hands what they said
//! to [`super::merge::merge`]. It decides only who is asked, and how:
//!
//! - **Kept facts first.** A check nobody waits on (a card's, in the
//!   background) and the batch read ([`kept_verdicts`]) ask no site:
//!   every source answers from what it has kept. A check a viewer
//!   waits on asks a site only where what is kept does not settle the
//!   question. A viewer's ask to check again is the exception: what
//!   is kept is the claim being questioned, and every source that can
//!   be asked is.
//! - **Lazily across the sources asked by number.** They are asked in
//!   their order, and one is asked only while those before it do not
//!   reach as far as the catalogue says the show goes, or cannot be
//!   asked. The count offered is the largest among them all the same,
//!   since every source's kept facts are read.
//! - **A source with a list of its own is slower**, and is not waited
//!   for when something can already be played: the answer goes out
//!   marked `pending`, carrying a ticket, and the page reads once
//!   more when the reading lands. When nothing can be played yet the
//!   reading is waited for, as the released check waits for it.
//!
//! A source that cannot be asked is still read for what it has kept:
//! what it holds exists, and is withheld.

use std::sync::Arc;

use serde::Deserialize;

use super::merge::{self, Asked, Facts, Place, ShowOffer, SourceView, Standing};
use super::resume;
use super::standing::{self, Seated};
use super::SourcesOn;
use crate::app::AppState;
use crate::commands::availability::{
    AvailabilityArgs, AvailabilityBatchArgs, AvailabilityBatchResponse,
};
use crate::commands::held_fill;
use crate::foundation::{self, Ask, Show};
use crate::sources::{Addressing, Audio, Ceiling, Cx, RequestClass, ShowQuery, SiteAccess};

/// What the check is asked in the video sources' mode: the released
/// check's question, and where the viewer stands in the show.
#[derive(Debug, Clone, Deserialize)]
pub struct Question {
    /// The released check's question, field for field.
    #[serde(flatten)]
    pub released: AvailabilityArgs,
    /// Where the viewer stands in the show.
    #[serde(flatten)]
    pub viewer: Viewer,
}

/// Where the viewer stands in the show asked about. Every field may
/// be left out: a question that says nothing of the viewer is one
/// from a viewer with no history, on a page that plays no episode.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Viewer {
    /// The episode the viewer's history names for the show, as the
    /// history row writes it. Absent with no history.
    #[serde(default)]
    pub last_watched: Option<String>,
    /// Whether that episode was left part-way.
    #[serde(default)]
    pub left_part_way: bool,
    /// The episode being played, as the page's address names it.
    /// Absent on a page that plays none.
    #[serde(default)]
    pub playing: Option<String>,
}

impl Question {
    /// The audio asked about: `dub` when the question says so, else
    /// `sub`, as the released check reads it.
    fn audio(&self) -> Audio {
        Audio::for_mode(&self.released.mode)
            .filter(|audio| *audio == Audio::Dub)
            .unwrap_or(Audio::Sub)
    }

    /// What the request is for.
    const fn class(&self) -> RequestClass {
        if self.released.bypass_cache {
            RequestClass::Recheck
        } else if self.released.background {
            RequestClass::CardCheck
        } else {
            RequestClass::ShowPage
        }
    }

    /// Where the viewer stands in the show.
    fn place(&self) -> Place {
        let episode =
            |written: &Option<String>| written.as_deref().and_then(resume::history_episode);
        Place {
            last_watched: episode(&self.viewer.last_watched),
            left_part_way: self.viewer.left_part_way,
            playing: episode(&self.viewer.playing),
        }
    }
}

/// The other audio.
const fn other(audio: Audio) -> Audio {
    match audio {
        Audio::Sub => Audio::Dub,
        Audio::Dub => Audio::Sub,
    }
}

/// What the catalogue knows of the show asked about, with what the
/// page was handed where the catalogue read nothing: a read that did
/// not answer leaves the show found by the page's own title, year,
/// kind and count, as the released check finds it.
async fn show_asked(state: &Arc<AppState>, on: SourcesOn, asked: &Question) -> Show {
    let args = &asked.released;
    let ask = Ask {
        kitsu_id: args.kitsu_id.as_deref().unwrap_or_default(),
        title: &args.title,
        aliases: &args.alt_titles,
        episode: None,
    };
    let mut show = if ask.kitsu_id.is_empty() {
        // A question that names no Kitsu entry has no catalogue to
        // read: only a source with a list of its own can be asked.
        Show {
            query: ShowQuery {
                filing: crate::sources::Filing::NoEntry,
                ..Show::unread(&ask).query
            },
            ..Show::unread(&ask)
        }
    } else {
        let cx = Cx {
            class: asked.class(),
            site: SiteAccess::Open,
        };
        foundation::show(state, on, &ask, &cx, &[]).await
    };
    let query = &mut show.query;
    query.year = query.year.or(args.year);
    query.subtype = query.subtype.take().or_else(|| args.subtype.clone());
    query.episode_count = query.episode_count.or(args.episode_count);
    show
}

/// Whether the sources read so far reach as far as the show is said
/// to go, so that the next source asked by number need not be: up to
/// the catalogue's count or hint, or, with neither, at all.
fn far_enough(views: &[SourceView], ceiling: Ceiling) -> bool {
    let reach = merge::reach_together(views);
    match ceiling {
        Ceiling::Count(n) | Ceiling::Hint(n) => reach.is_some_and(|reach| reach >= n),
        Ceiling::Unknown => reach.is_some_and(|reach| reach > 0),
    }
}

/// Whether what a source has kept settles what it holds: a count, or
/// that it does not have the show. A show held with its extent
/// unread, a refusal by name and silence are each asked again.
const fn settles(facts: &Facts) -> bool {
    match facts {
        Facts::Carried(held) => held.reach.is_some(),
        Facts::NotCarried => true,
        Facts::NothingNamed | Facts::Unknown => false,
    }
}

/// One reading of the sources for one show in one audio.
struct Reading<'a> {
    state: &'a Arc<AppState>,
    show: &'a Show,
    audio: Audio,
    class: RequestClass,
}

impl Reading<'_> {
    /// What `seat` says with its site `site`.
    async fn said(&self, seat: &Seated, site: SiteAccess) -> Facts {
        let cx = Cx {
            class: self.class,
            site,
        };
        let answer = seat
            .source
            .survey(&cx, &self.show.query, self.audio, self.show.ceiling)
            .await;
        Facts::of(&answer)
    }

    /// Whether a viewer waits on this reading: a card's check does
    /// not, and asks no site.
    fn waited_on(&self) -> bool {
        self.class != RequestClass::CardCheck
    }

    /// What every source has kept, with no site asked.
    async fn kept(&self, seated: &[Seated]) -> Vec<SourceView> {
        let mut views = Vec::new();
        for seat in seated.iter().filter(|seat| self.addresses(seat)) {
            views.push(SourceView {
                standing: seat.standing,
                facts: self.said(seat, SiteAccess::Closed).await,
                pending: false,
            });
        }
        views
    }

    fn addresses(&self, seat: &Seated) -> bool {
        seat.source
            .descriptor()
            .addressing
            .addresses(&self.show.query)
    }

    /// What every source says, asking a site where the module's rules
    /// allow it.
    async fn asked(&self, seated: &[Seated]) -> Vec<SourceView> {
        let mut views: Vec<SourceView> = Vec::new();
        for seat in seated.iter().filter(|seat| self.addresses(seat)) {
            let view = match seat.source.descriptor().addressing {
                Addressing::ByTrackerNumber => self.by_number(seat, &views).await,
                Addressing::ByOwnListing => self.by_listing(seat, &views).await,
            };
            views.push(view);
        }
        views
    }

    /// Whether `seat`'s site may be asked at all: a viewer waits, and
    /// the source can be asked.
    fn may_ask(&self, seat: &Seated) -> bool {
        self.waited_on() && seat.standing == Standing::Usable
    }

    async fn by_number(&self, seat: &Seated, before: &[SourceView]) -> SourceView {
        let again = !self.class.kept_answers();
        let live = self.may_ask(seat) && (again || !far_enough(before, self.show.ceiling));
        let site = if live {
            SiteAccess::Open
        } else {
            SiteAccess::Closed
        };
        SourceView {
            standing: seat.standing,
            facts: self.said(seat, site).await,
            pending: false,
        }
    }

    async fn by_listing(&self, seat: &Seated, before: &[SourceView]) -> SourceView {
        let view = |facts, pending| SourceView {
            standing: seat.standing,
            facts,
            pending,
        };
        let kept = if self.class.kept_answers() {
            self.said(seat, SiteAccess::Closed).await
        } else {
            Facts::Unknown
        };
        if settles(&kept) || !self.may_ask(seat) {
            return view(kept, false);
        }
        if !merge::anything_playable(before) {
            // Nothing to show yet: the reading is waited for.
            return view(self.said(seat, SiteAccess::Open).await, false);
        }
        if self.read_behind(seat) {
            view(kept, true)
        } else {
            view(self.said(seat, SiteAccess::Open).await, false)
        }
    }

    /// Start `seat`'s reading behind the answer, under a ticket the
    /// read being served carries, or join the one already running.
    /// `false` when no ticket could be had: the reading is then the
    /// caller's to wait for.
    fn read_behind(&self, seat: &Seated) -> bool {
        let name = format!(
            "survey\u{0}{}\u{0}{}\u{0}{}",
            seat.source.descriptor().id.label(),
            self.show.query.kitsu_id,
            self.audio.mode()
        );
        let Some(held) = held_fill::work::hold(self.state, &name) else {
            return false;
        };
        tracing::debug!(
            ticket = held.ticket,
            kitsu_id = %self.show.query.kitsu_id,
            "offer: a reading is behind the answer"
        );
        if let Some(running) = held.started {
            let source = Arc::clone(&seat.source);
            let (query, ceiling, audio) = (self.show.query.clone(), self.show.ceiling, self.audio);
            let cx = Cx {
                class: self.class,
                site: SiteAccess::Open,
            };
            tokio::spawn(async move {
                let said = Facts::of(&source.survey(&cx, &query, audio, ceiling).await);
                // Landed when the source kept what it said, so the
                // page's next read is served it.
                if settles(&said) || matches!(said, Facts::Carried(_)) {
                    running.landed();
                }
            });
        }
        true
    }
}

/// What of the show `asked` names can be played, and how far, from
/// the sources `seated`.
pub(crate) async fn answer(
    state: &Arc<AppState>,
    asked: &Question,
    show: &Show,
    seated: &[Seated],
) -> ShowOffer {
    let audio = asked.audio();
    let reading = Reading {
        state,
        show,
        audio,
        class: asked.class(),
    };
    let views = reading.asked(seated).await;
    // The other audio is read from what is kept: nobody asked about
    // it, and what is known of it is a hint beside this answer.
    let beside = Reading {
        audio: other(audio),
        class: RequestClass::CardCheck,
        ..reading
    };
    let kept_beside = beside.kept(seated).await;
    let unplaced = Asked {
        place: Place::default(),
        kitsu_count: show.query.episode_count,
        ceiling: show.ceiling,
        other_audio: None,
    };
    let other_audio = merge::merge(&unplaced, &kept_beside).as_other();
    merge::merge(
        &Asked {
            place: asked.place(),
            other_audio,
            ..unplaced
        },
        &views,
    )
}

/// The check's answer in the video sources' mode: what of the show
/// `asked` names can be played, and how far, from every source that
/// is switched on. A reading left running behind the answer notes
/// its ticket on the read being served.
pub async fn offer(state: &Arc<AppState>, on: SourcesOn, asked: &Question) -> ShowOffer {
    let seated = standing::seated(state, on);
    let show = show_asked(state, on, asked).await;
    answer(state, asked, &show, &seated).await
}

/// The batch read's answer in the video sources' mode, from what the
/// sources have kept: no site is asked, and neither is the
/// catalogue. A show is listed only when what is kept is a verdict,
/// and counted only when it can be played and a count is kept.
///
/// A source asked by tracker number is not read here: its facts are
/// kept by the number the catalogue gives the show, and the batch
/// asks the catalogue nothing. It counts as not having answered, so
/// while one is switched on a show is never listed as unplayable on
/// the word of the others alone.
pub async fn kept_verdicts(
    state: &Arc<AppState>,
    on: SourcesOn,
    args: &AvailabilityBatchArgs,
) -> AvailabilityBatchResponse {
    let seated = standing::seated(state, on);
    kept_verdicts_of(state, args, &seated).await
}

/// [`kept_verdicts`] of the sources `seated`.
pub(crate) async fn kept_verdicts_of(
    state: &Arc<AppState>,
    args: &AvailabilityBatchArgs,
    seated: &[Seated],
) -> AvailabilityBatchResponse {
    let audio = Audio::for_mode(&args.mode)
        .filter(|audio| *audio == Audio::Dub)
        .unwrap_or(Audio::Sub);
    let mut answer = AvailabilityBatchResponse {
        cached: std::collections::HashMap::new(),
        playable_episode_counts: std::collections::HashMap::new(),
    };
    for id in args.kitsu_ids.iter().filter(|id| !id.is_empty()) {
        let show = Show::unread(&Ask {
            kitsu_id: id,
            title: "",
            aliases: &[],
            episode: None,
        });
        let reading = Reading {
            state,
            show: &show,
            audio,
            class: RequestClass::CardCheck,
        };
        let views = reading.kept(seated).await;
        let unplaced = Asked {
            place: Place::default(),
            kitsu_count: None,
            ceiling: Ceiling::Unknown,
            other_audio: None,
        };
        let Some(kept) = merge::merge(&unplaced, &views).as_other() else {
            continue;
        };
        answer.cached.insert(id.clone(), kept.available);
        if let Some(count) = kept.count {
            answer.playable_episode_counts.insert(id.clone(), count);
        }
    }
    answer
}

#[cfg(test)]
#[path = "answer_test.rs"]
pub(crate) mod tests;
