//! The check's question in the video sources' mode, and the show it
//! asks about as the catalogue knows it.

use std::sync::Arc;

use serde::Deserialize;

use crate::app::AppState;
use crate::commands::availability::AvailabilityArgs;
use crate::foundation::witness::Witness;
use crate::foundation::{self, Ask, Show};
use crate::offer::merge::Place;
use crate::offer::{resume, SourcesOn};
use crate::sources::{Audio, Cx, RequestClass, ShowQuery, SiteAccess};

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
    pub(super) fn audio(&self) -> Audio {
        Audio::for_mode(&self.released.mode)
            .filter(|audio| *audio == Audio::Dub)
            .unwrap_or(Audio::Sub)
    }

    /// What the request is for.
    pub(super) const fn class(&self) -> RequestClass {
        if self.released.bypass_cache {
            RequestClass::Recheck
        } else if self.released.background {
            RequestClass::CardCheck
        } else {
            RequestClass::ShowPage
        }
    }

    /// Where the viewer stands in the show. The last episode watched
    /// is read as a history row is, by the number it starts with; the
    /// episode playing as the page reads its own address, whole.
    pub(super) fn place(&self) -> Place {
        let viewer = &self.viewer;
        Place {
            last_watched: viewer
                .last_watched
                .as_deref()
                .and_then(resume::history_episode),
            left_part_way: viewer.left_part_way,
            playing: viewer.playing.as_deref().and_then(resume::named_episode),
        }
    }
}

/// The other audio.
pub(super) const fn other(audio: Audio) -> Audio {
    match audio {
        Audio::Sub => Audio::Dub,
        Audio::Dub => Audio::Sub,
    }
}

/// What the catalogue knows of the show asked about, with what the
/// page was handed where the catalogue read nothing: a read that did
/// not answer leaves the show found by the page's own title, year,
/// kind, count and status, as the released check finds it. A check nobody
/// waits on reads no catalogue at all, and is found that way.
pub(super) async fn show_asked(state: &Arc<AppState>, on: SourcesOn, asked: &Question) -> Show {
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
    } else if asked.class() == RequestClass::CardCheck {
        // Nobody waits on a card's check, and it asks nobody: the
        // sources are read for what they kept of the show as the
        // card names it. One asked by tracker number keeps its facts
        // by a number only the catalogue gives, so it settles
        // nothing here, as in the batch read.
        Show::unread(&ask)
    } else {
        let cx = Cx {
            class: asked.class(),
            site: SiteAccess::Open,
        };
        let witnesses = super::standing::witnesses(state, on);
        let witnesses: Vec<&dyn Witness> = witnesses.iter().map(AsRef::as_ref).collect();
        foundation::show(state, on, &ask, &cx, &witnesses).await
    };
    let query = &mut show.query;
    query.year = query.year.or(args.year);
    query.subtype = query.subtype.take().or_else(|| args.subtype.clone());
    query.status = query.status.take().or_else(|| args.status.clone());
    query.episode_count = query.episode_count.or(args.episode_count);
    show
}
