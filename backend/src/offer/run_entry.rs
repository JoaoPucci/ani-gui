//! The walk's entry points for a play that began at a given moment:
//! with or without the install's dub self-check, and the walk down its
//! steps. Split from `run.rs` for the per-file complexity bar.

use super::sample::Install;
use super::{run_on, Asked, Played, Seat, Since, Unserved, Walk};
use crate::cache::SqlitePool;
use crate::sources::SourceId;

/// [`run`](super::run), for a play that began at `since`.
///
/// # Errors
/// As [`run`](super::run).
pub async fn run_since(
    pool: &SqlitePool,
    seats: &[Seat],
    asked: &Asked<'_>,
    since: Since,
    on_still: &mut (dyn FnMut(SourceId) + Send),
) -> Result<Played, Unserved> {
    run_on(pool, seats, asked, since, on_still, Install::NONE)
        .await
        .map(|(played, _)| played)
}

/// [`run_since`], on an install whose dub self-check keeps its record
/// in `install` ([`crate::sources::dub::install`]): a source the
/// self-check caught is judged as checked, and a silent dub from a
/// trusted source that plays unchecked, and was never counted, is
/// answered beside the play, for the self-check to count once a player
/// is served it.
///
/// # Errors
/// As [`run`](super::run).
pub async fn run_sampling(
    pool: &SqlitePool,
    seats: &[Seat],
    asked: &Asked<'_>,
    since: Since,
    on_still: &mut (dyn FnMut(SourceId) + Send),
    install: &std::path::Path,
) -> Result<(Played, Option<crate::sources::dub::Sample>), Unserved> {
    run_on(
        pool,
        seats,
        asked,
        since,
        on_still,
        Install::sampling(install),
    )
    .await
}

/// [`run_since`], on an install whose dub self-check keeps its record
/// in `install`, for a play the self-check does not sample (a download,
/// the external player, Syncplay): a source the self-check caught is
/// judged as checked, as in the player's play.
///
/// # Errors
/// As [`run`](super::run).
pub async fn run_reading(
    pool: &SqlitePool,
    seats: &[Seat],
    asked: &Asked<'_>,
    since: Since,
    on_still: &mut (dyn FnMut(SourceId) + Send),
    install: &std::path::Path,
) -> Result<Played, Unserved> {
    run_on(
        pool,
        seats,
        asked,
        since,
        on_still,
        Install::reading(install),
    )
    .await
    .map(|(played, _)| played)
}

impl Walk<'_, '_> {
    /// Each step in turn until one serves: the file the play takes,
    /// past its checks, or why nothing was served.
    pub(super) async fn through(
        &mut self,
    ) -> Result<(Played, Option<crate::sources::dub::Sample>), Unserved> {
        for i in 0..self.steps.len() {
            if let Some(served) = self.served(i).await {
                let (i, served) = self.taken(i, served).await;
                let sample = self.sampled(i, &served);
                return Ok((
                    Played {
                        source: self.steps[i].source,
                        which: self.steps[i].which,
                        served,
                        alone: self.judged == Some((i, true)),
                    },
                    sample,
                ));
            }
        }
        Err(self.unserved())
    }
}
