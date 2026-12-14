//! The Settings list's two routes, in the video sources' mode: the
//! sources as the Streaming sources list draws them
//! ([`crate::sources::listed`]), and "Check now"
//! ([`crate::sources::registry::check`]). With the switch off both
//! answer an empty list, read nothing of the sources and ask nobody,
//! and the page does not draw the list.
//!
//! What tells one source from another travels as data the registry
//! gives: a source's name and sites from its descriptor, the key of
//! the line saying what it brings and the name that line speaks of,
//! and the names of the sources whose servers its own list points at.
//! The page holds no source's name (AGENTS §4).

use std::sync::Arc;

use axum::extract::State;
use axum::Json;
use serde::{Deserialize, Serialize};

use crate::app::AppState;
use crate::error::AniError;
use crate::offer::{self, Mode};
use crate::sources::health::{self, Health};
use crate::sources::listed::{listed, usable_here, Listed};
use crate::sources::registry::{check, settings, SourceId};

/// The sources, in the order they are asked in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SourcesList {
    /// One row per source; empty with the switch off.
    pub sources: Vec<SourceRow>,
}

/// A source as the Streaming sources list draws it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SourceRow {
    /// The source's stable label: what the settings file lists it by
    /// when it is switched off, and what "Check now" names it by.
    pub id: String,
    /// Its name, a brand, never translated.
    pub name: String,
    /// Switched on, kept on by the rule that some source stays on
    /// included.
    pub on: bool,
    /// Its switch cannot be turned off: the one source on that this
    /// build can use.
    pub locked: bool,
    /// This build can use it.
    pub usable_here: bool,
    /// It answers, as its health has it, whether or not it is switched
    /// on.
    pub reachable: bool,
    /// Down: since when. Up: since when it came back, absent when it
    /// was never down. Seconds since 1970-01-01.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub since: Option<u64>,
    /// Down: how many times it failed since it went down. Up: zero.
    pub strikes: u32,
    /// Down: when it may be tried again, in seconds since 1970-01-01.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_trial_at: Option<u64>,
    /// The sites its own requests start at, as hosts.
    pub sites: Vec<String>,
    /// The names of the sources whose video servers its own list
    /// points at.
    pub servers_of: Vec<String>,
    /// The line saying what it brings.
    pub line: SourceLine,
    /// Switched off: the names of the sources switched on that still
    /// play video kept on its servers. Empty while it is on.
    pub still_served_by: Vec<String>,
}

/// The line under a source's name, as a message key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SourceLine {
    /// The message key.
    pub key: String,
    /// The name of the source the line speaks of, when it speaks of
    /// one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub about: Option<String>,
}

/// What "Check now" is sent: the source, by its label.
#[derive(Debug, Clone, Deserialize)]
pub struct CheckBody {
    /// The source's label.
    pub source: String,
}

/// `GET /api/sources`.
pub(super) async fn list(State(state): State<Arc<AppState>>) -> Json<SourcesList> {
    Json(match offer::mode::of(&state).await {
        Mode::Legacy => SourcesList {
            sources: Vec::new(),
        },
        Mode::Sources(_) => rows(&state),
    })
}

/// `POST /api/sources/check`: one request to the source's site, its
/// health recorded from the answer, and the list as it then stands.
///
/// # Errors
/// [`AniError::InvalidRequestBody`] for a label this build does not
/// know.
pub(super) async fn check(
    State(state): State<Arc<AppState>>,
    Json(body): Json<CheckBody>,
) -> Result<Json<SourcesList>, AniError> {
    if offer::mode::of(&state).await == Mode::Legacy {
        return Ok(Json(SourcesList {
            sources: Vec::new(),
        }));
    }
    let id = SourceId::from_label(&body.source).ok_or(AniError::InvalidRequestBody)?;
    check::check_now(&state, id).await;
    Ok(Json(rows(&state)))
}

/// The list as it stands: the settings file's switches and each
/// source's health.
fn rows(state: &Arc<AppState>) -> SourcesList {
    let off = crate::config::read_config(&state.config_path)
        .map(|config| config.sources_off)
        .unwrap_or_default();
    SourcesList {
        sources: listed(&off, usable_here(state))
            .into_iter()
            .map(|listed| {
                let health = health::kept(&state.cache_pool, listed.id);
                row(listed, health)
            })
            .collect(),
    }
}

/// The wire's row for `listed`, whose health is `health`.
fn row(listed: Listed, health: Health) -> SourceRow {
    let descriptor = listed.id.descriptor();
    let names = |ids: &[SourceId]| -> Vec<String> {
        ids.iter()
            .map(|id| id.descriptor().name.to_string())
            .collect()
    };
    let line = settings::line(listed.id);
    let (reachable, since, strikes, next_trial_at) = match health {
        Health::Up { since, .. } => (true, (since > 0).then_some(since), 0, None),
        Health::Down {
            since,
            strikes,
            next_trial_at,
        } => (false, Some(since), strikes, Some(next_trial_at)),
    };
    SourceRow {
        id: listed.id.label().to_string(),
        name: descriptor.name.to_string(),
        on: listed.on,
        locked: listed.locked,
        usable_here: listed.usable_here,
        reachable,
        since,
        strikes,
        next_trial_at,
        sites: descriptor.sites.iter().map(|s| (*s).to_string()).collect(),
        servers_of: names(settings::servers_listed(listed.id)),
        line: SourceLine {
            key: line.key.to_string(),
            about: line.about.map(|id| id.descriptor().name.to_string()),
        },
        still_served_by: names(&listed.still_served_by),
    }
}
