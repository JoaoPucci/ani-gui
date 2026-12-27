//! One resolution for every play in the video sources: the embedded
//! player, the next episode it prepares, a download (one episode or
//! each of a range), the external player and Syncplay all ask here.
//!
//! The show is read from the catalogue ([`crate::foundation::show`]),
//! with what the caller was handed where the catalogue read nothing;
//! the sources are seated as the settings and their health leave them
//! ([`super::standing::seats`]); and the plan is run over them
//! ([`super::run`]). Nothing served is one of three errors:
//! [`AniError::NotPlayableNow`] when a source that might have served
//! did not answer or could not be asked; for a dub,
//! [`AniError::NoDub`] when a source's file was found to hold no dub;
//! and [`AniError::EpisodeUnavailable`] when every source asked said it
//! does not have the episode.
//!
//! What a source with a list of its own remembers of a show there is
//! read inside that source, behind [`crate::sources::Source`]: nothing
//! here reads it.

use std::path::Path;
use std::sync::Arc;

use super::plan::Copies;
use super::run::{self, Played, Seat, Unserved};
use super::SourcesOn;
use crate::app::AppState;
use crate::cache::SqlitePool;
use crate::error::AniError;
use crate::foundation::{self, witness::Witness, Ask};
use crate::sources::dub::Sample;
use crate::sources::{Cx, EpisodeAsk, RequestClass, ShowQuery, SiteAccess, SourceId};

/// What a play asks of the video sources.
#[derive(Debug, Clone)]
pub struct Wanted<'a> {
    /// The show, as the catalogue is asked for it.
    pub show: Ask<'a>,
    /// What the caller was handed of the show, for a catalogue that
    /// read nothing: its year, kind and episode count.
    pub year: Option<u32>,
    /// See [`Self::year`].
    pub subtype: Option<&'a str>,
    /// See [`Self::year`].
    pub episode_count: Option<u32>,
    /// The episode, its audio and copy, and the viewer's captions.
    pub ask: EpisodeAsk,
    /// The copies the play takes: whether a named copy falls back to
    /// the numbered one, and whether the numbered copy may be served in
    /// another.
    pub copies: Copies,
    /// What the play is for: a viewer waiting on it, or the app
    /// preparing it.
    pub class: RequestClass,
    /// When the play was asked for: its minute counts from then
    /// ([`run::DEADLINE`]).
    pub began: tokio::time::Instant,
}

/// What a play was served, and the show as it was asked for.
#[derive(Debug, Clone)]
pub struct Resolved {
    /// The show the sources were asked for.
    pub show: ShowQuery,
    /// What served it.
    pub played: Played,
}

/// Resolve `wanted`, telling `on_still` which source is being asked
/// once the play has run [`run::WATCHDOG`] with nothing served.
///
/// # Errors
/// [`AniError::NotPlayableNow`], [`AniError::EpisodeUnavailable`] or,
/// for a dub, [`AniError::NoDub`] when nothing served the episode.
pub async fn resolve(
    state: &Arc<AppState>,
    on: SourcesOn,
    wanted: &Wanted<'_>,
    on_still: &mut (dyn FnMut(SourceId) + Send),
) -> Result<Resolved, AniError> {
    resolve_on(state, on, wanted, on_still, false)
        .await
        .map(|(resolved, _)| resolved)
}

/// [`resolve`] for the player: a silent dub from a trusted source that
/// plays unchecked, never counted before, is answered beside the play,
/// for the self-check to count once a player is served it
/// ([`run::run_sampling`]).
///
/// # Errors
/// As [`resolve`].
pub async fn resolve_sampling(
    state: &Arc<AppState>,
    on: SourcesOn,
    wanted: &Wanted<'_>,
    on_still: &mut (dyn FnMut(SourceId) + Send),
) -> Result<(Resolved, Option<Sample>), AniError> {
    resolve_on(state, on, wanted, on_still, true).await
}

/// [`resolve`], the self-check's record read in every play, and the
/// play sampled when `sampling`.
async fn resolve_on(
    state: &Arc<AppState>,
    on: SourcesOn,
    wanted: &Wanted<'_>,
    on_still: &mut (dyn FnMut(SourceId) + Send),
    sampling: bool,
) -> Result<(Resolved, Option<Sample>), AniError> {
    let mut since = run::Since::began(wanted.began);
    let seats = super::standing::seats(state, on);
    // The catalogue's read comes first, and counts toward the
    // watchdog: past it, `on_still` hears of the first source that can
    // be asked. The plan, read only once the show is known, may pass
    // that source over; `on_still` then hears of the one it asks. What
    // the page is shown of it names no site.
    let first = seats
        .iter()
        .find(|seat| seat.usable)
        .map(|seat| seat.source.descriptor().id);
    let deadline = since.deadline();
    let reading = run::before(show_for(state, on, wanted), &mut since, first, on_still);
    let Ok(show) = tokio::time::timeout_at(deadline, reading).await else {
        return Err(AniError::NotPlayableNow);
    };
    let (pool, asking) = (
        &state.cache_pool,
        (&wanted.ask, wanted.copies, wanted.class),
    );
    let install = Some((state.state_dir.as_path(), sampling));
    played_on(pool, show, &seats, asking, (since, install), on_still).await
}

/// [`resolve`] over `seats` for `show`, for a play of `class` that
/// began at `since`, on an install with no self-check record: the plan
/// run, and its outcome as the play's.
#[cfg(test)]
pub(crate) async fn played_since(
    pool: &SqlitePool,
    show: ShowQuery,
    seats: &[Seat],
    asking: (&EpisodeAsk, Copies, RequestClass),
    since: run::Since,
    on_still: &mut (dyn FnMut(SourceId) + Send),
) -> Result<Resolved, AniError> {
    played_on(pool, show, seats, asking, (since, None), on_still)
        .await
        .map(|(resolved, _)| resolved)
}

/// The plan run over `seats` for `show`, with the self-check's record
/// read from the state directory `install` names, and the play sampled
/// when it says so; with none, every source trusted as declared.
async fn played_on(
    pool: &SqlitePool,
    show: ShowQuery,
    seats: &[Seat],
    (ask, copies, class): (&EpisodeAsk, Copies, RequestClass),
    (since, install): (run::Since, Option<(&Path, bool)>),
    on_still: &mut (dyn FnMut(SourceId) + Send),
) -> Result<(Resolved, Option<Sample>), AniError> {
    let asked = run::Asked {
        show: &show,
        ask,
        cx: Cx {
            class,
            site: SiteAccess::Open,
        },
        copies,
    };
    let ran = match install {
        Some((dir, true)) => run::run_sampling(pool, seats, &asked, since, on_still, dir).await,
        Some((dir, false)) => run::run_reading(pool, seats, &asked, since, on_still, dir)
            .await
            .map(|played| (played, None)),
        None => run::run_since(pool, seats, &asked, since, on_still)
            .await
            .map(|played| (played, None)),
    };
    match ran {
        Ok((played, sample)) => Ok((Resolved { show, played }, sample)),
        Err(Unserved::NotNow) => Err(AniError::NotPlayableNow),
        Err(Unserved::Unavailable) => Err(AniError::EpisodeUnavailable),
        Err(Unserved::NoDub { sub_served }) => Err(AniError::NoDub { sub_served }),
    }
}

/// The show `wanted` names, as the catalogue reads it, with what the
/// caller was handed where it read nothing.
async fn show_for(state: &Arc<AppState>, on: SourcesOn, wanted: &Wanted<'_>) -> ShowQuery {
    let cx = Cx {
        class: wanted.class,
        site: SiteAccess::Open,
    };
    let witnesses = super::standing::witnesses(state, on);
    let witnesses: Vec<&dyn Witness> = witnesses.iter().map(AsRef::as_ref).collect();
    let mut query = foundation::show(state, on, &wanted.show, &cx, &witnesses)
        .await
        .query;
    crate::sources::unasked::noted(&state.cache_pool, &query, wanted.show.episode);
    query.year = query.year.or(wanted.year);
    query.subtype = query
        .subtype
        .take()
        .or_else(|| wanted.subtype.map(str::to_string));
    query.episode_count = query.episode_count.or(wanted.episode_count);
    query
}
