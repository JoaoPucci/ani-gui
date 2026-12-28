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
use crate::sources::dub::install::{self, Watched};
use crate::sources::dub::sample::RECHECK;
use crate::sources::health::{self, Health};
use crate::sources::listed::{listed, usable_here, Listed};
use crate::sources::registry::{self, check, settings, SourceId};
use crate::sources::trusts::expiry::{expiry, Expiry};
use crate::sources::trusts::Trust;
use crate::sources::{counts, unasked, verdicts, Addressing};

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
    /// The stamp of the reading its health was taken from
    /// ([`health::kept_stamped`]): of two rows of one source, the one
    /// with the later stamp was read after every record the other
    /// carries, so the page never draws an older one over it.
    pub health_stamp: u64,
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

/// What "Check now" answers: the list as it then stands, and whether
/// the source's site said anything. A source this build cannot make is
/// asked nothing, and a request the app itself held back, or an answer
/// that says nothing of the site, says nothing: either way the list is
/// the one before the check.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CheckAnswer {
    /// Every source, in the order they are asked.
    pub sources: Vec<SourceRow>,
    /// The site answered or failed, and what it said was read against
    /// its health, which a failure before a resting source's trial is
    /// due leaves as it was ([`crate::sources::health::after`]).
    pub checked: bool,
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
) -> Result<Json<CheckAnswer>, AniError> {
    if offer::mode::of(&state).await == Mode::Legacy {
        return Ok(Json(CheckAnswer {
            sources: Vec::new(),
            checked: false,
        }));
    }
    let id = SourceId::from_label(&body.source).ok_or(AniError::InvalidRequestBody)?;
    let checked = check::check_now(&state, id).await;
    Ok(Json(CheckAnswer {
        sources: rows(&state).sources,
        checked,
    }))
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
                let (health, stamp) = health::kept_stamped(&state.cache_pool, listed.id, now_ms());
                row(listed, health, stamp)
            })
            .collect(),
    }
}

/// The present moment, in wall-clock milliseconds since 1970-01-01.
fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// The wire's row for `listed`, whose health is `health`, read at
/// `health_stamp`.
fn row(listed: Listed, health: Health, health_stamp: u64) -> SourceRow {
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
        health_stamp,
        sites: descriptor.sites.iter().map(|s| (*s).to_string()).collect(),
        servers_of: names(settings::servers_listed(listed.id)),
        line: SourceLine {
            key: line.key.to_string(),
            about: line.about.map(|id| id.descriptor().name.to_string()),
        },
        still_served_by: names(&listed.still_served_by),
    }
}

/// What Diagnostics shows of the video sources
/// (`GET /api/sources/diagnostics`). Empty with the switch off.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SourcesDiagnostics {
    /// Each source, in the order they are asked in.
    pub sources: Vec<SourceDiagnostics>,
    /// The trusts the order itself rests on.
    pub order: Vec<TrustRow>,
    /// Whether the dub self-check's record could be read. While it
    /// cannot, every source is under the full check since a moment
    /// unknown, and no source's entry is shown.
    pub self_check_readable: bool,
    /// How many clean checks a source rechecked after its record was
    /// set aside needs before it is sampled again.
    pub recheck_of: u64,
    /// Shows a play could not ask the sources asked by number for, and
    /// why, newest first.
    pub unasked: Vec<crate::sources::unasked::Unasked>,
}

/// One source in Diagnostics.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SourceDiagnostics {
    /// Its label.
    pub id: String,
    /// Its name.
    pub name: String,
    /// Switched on, kept on included.
    pub on: bool,
    /// This build can make it. One it cannot is never asked, and its
    /// health says nothing.
    pub usable_here: bool,
    /// It answers, as its health has it.
    pub reachable: bool,
    /// Down: since when; up: since it came back, absent when never down.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub since: Option<u64>,
    /// Down: failures since it went down.
    pub strikes: u32,
    /// Down: when it may be tried again.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_trial_at: Option<u64>,
    /// It is asked by MyAnimeList number.
    pub by_number: bool,
    /// Each check's trust, in the listing's order.
    pub trusts: Vec<TrustRow>,
    /// What the dub check found of its files.
    pub dub: crate::sources::verdicts::DubCounts,
    /// What the length check found of its files.
    pub length: crate::sources::counts::LengthCounts,
    /// What card checks heard from it.
    pub cards: crate::sources::verdicts::CardCounts,
    /// Its entry in the dub self-check's record, where it has one and
    /// the record could be read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub self_check: Option<SelfCheckRow>,
}

/// One trust, with how long its evidence holds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TrustRow {
    /// The check's name.
    pub check: String,
    /// `checked` or `trusted`.
    pub standing: String,
    /// The measurement's name.
    pub study: String,
    /// What it found.
    pub sample: String,
    /// The day it was measured, `YYYY-MM-DD`.
    pub measured_on: String,
    /// Trusted: the last day the release gate passes it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub good_through: Option<String>,
    /// Trusted: days to that day, below zero once past it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub days_left: Option<i64>,
    /// Trusted and past its last good day, or dated after today: the
    /// gate refuses a release.
    pub expired: bool,
}

/// A source's entry in the dub self-check's record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SelfCheckRow {
    /// First dub plays counted.
    pub seen: u64,
    /// Of those, sampled.
    pub sampled: u64,
    /// Checks that found a dub.
    pub clean: u64,
    /// Checks that could not say.
    pub unknown: u64,
    /// Checks that found the sub served as a dub.
    pub hits: Vec<crate::sources::dub::install::Hit>,
    /// Under the full check since, in seconds since 1970-01-01; 0 when
    /// the moment is unknown.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub full_check_since: Option<u64>,
    /// Rechecking: the clean checks so far.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rechecking: Option<u64>,
}

/// `GET /api/sources/diagnostics`.
pub(super) async fn diagnostics(State(state): State<Arc<AppState>>) -> Json<SourcesDiagnostics> {
    if offer::mode::of(&state).await == Mode::Legacy {
        return Json(SourcesDiagnostics {
            sources: Vec::new(),
            order: Vec::new(),
            self_check_readable: true,
            recheck_of: RECHECK,
            unasked: Vec::new(),
        });
    }
    let dir = state.state_dir.clone();
    let record = tokio::task::spawn_blocking(move || install::shown(&dir))
        .await
        .unwrap_or_default();
    let today = crate::foundation::ceiling::today_in_japan(crate::sources::facts::now());
    let pool = &state.cache_pool;
    let sources = rows(&state)
        .sources
        .into_iter()
        .zip(registry::ORDER.iter().copied())
        .map(|(row, id)| SourceDiagnostics {
            by_number: id.descriptor().addressing == Addressing::ByTrackerNumber,
            trusts: id
                .descriptor()
                .trusts
                .checks()
                .iter()
                .map(|(check, trust)| trust_row(check, trust, today))
                .collect(),
            dub: verdicts::dub_kept(pool, id),
            length: counts::kept(pool, id),
            cards: verdicts::cards_kept(pool, id),
            self_check: record
                .as_ref()
                .and_then(|record| record.sources.get(id.label()))
                .map(self_check_row),
            id: row.id,
            name: row.name,
            on: row.on,
            usable_here: row.usable_here,
            reachable: row.reachable,
            since: row.since,
            strikes: row.strikes,
            next_trial_at: row.next_trial_at,
        })
        .collect();
    Json(SourcesDiagnostics {
        sources,
        order: registry::own_trusts()
            .iter()
            .map(|(check, trust)| trust_row(check, trust, today))
            .collect(),
        self_check_readable: record.is_some(),
        recheck_of: RECHECK,
        unasked: unasked::kept(pool),
    })
}

/// The row `trust`, the trust for `check`, is shown as on `today`.
fn trust_row(check: &str, trust: &Trust, today: i64) -> TrustRow {
    let because = trust.because();
    let expiry = trust
        .is_trusted()
        .then(|| expiry(because.measured_on, today))
        .flatten();
    TrustRow {
        check: check.to_string(),
        standing: trust.standing().to_string(),
        study: because.study.to_string(),
        sample: because.sample.to_string(),
        measured_on: because.measured_on.to_string(),
        expired: expiry.as_ref().is_some_and(Expiry::expired),
        days_left: expiry.as_ref().map(|e| e.days_left),
        good_through: expiry.map(|e| e.good_through),
    }
}

/// A source's entry in the self-check's record, as shown.
fn self_check_row(watched: &Watched) -> SelfCheckRow {
    SelfCheckRow {
        seen: watched.seen,
        sampled: watched.sampled,
        clean: watched.clean,
        unknown: watched.unknown,
        hits: watched.hits.clone(),
        full_check_since: watched.full_check_since,
        rechecking: watched.rechecking,
    }
}
