//! Whether a "not there" holds an episode back ([`super`]). Split from
//! the notes so each file stays inside the complexity ratchet's
//! per-file bar.
//!
//! Sites list an episode shortly after it airs, and can list it
//! before its stream works. So a "not there" holds an episode back,
//! from the pages and from the next play, only for a show known to
//! have finished: Kitsu calls it finished, and no schedule at hand
//! names a next episode. Anything else is not held, a status that is
//! not known included: missing a hold costs one failed play, and a
//! wrong one hides a new episode.

use crate::cache::as_of::Reading;
use crate::cache::SqlitePool;
use crate::sources::ShowQuery;

use super::{read, Notes, Spot};

/// What the source noted at `spot`, its "not there" dropped unless
/// it `held` ([`holds_for`]): a show not known to have finished is
/// asked again whatever was noted of the episode.
#[must_use]
pub fn read_held(pool: &SqlitePool, spot: &Spot, held: bool) -> Notes {
    let mut noted = read(pool, spot);
    if !held {
        noted.not_there_at = None;
    }
    noted
}

/// Whether a "not there" holds for a show whose Kitsu status is
/// `status` and whose schedule names `next` as the next episode to
/// air.
#[must_use]
pub fn holds(status: Option<&str>, next: Option<u32>) -> bool {
    status == Some("finished") && next.is_none()
}

/// Whether a "not there" holds for `show`: the status it was placed
/// with (by the catalogue read, Kitsu's kept entry or what a page sent,
/// as its reader places it), else the status in the show page's kept
/// row of Kitsu's entry, and AniList's schedule as the app keeps it.
/// The catalogue's own copy of the entry is not read here. Nothing is
/// asked for.
#[must_use]
pub fn holds_for(pool: &SqlitePool, show: &ShowQuery) -> bool {
    holds_kept(pool, &show.kitsu_id, show.status.as_deref())
}

/// [`holds_for`] for the show `kitsu_id` names, whose status is
/// `status` when it was read, else the status in the show page's kept
/// row of Kitsu's entry.
#[must_use]
pub fn holds_kept(pool: &SqlitePool, kitsu_id: &str, status: Option<&str>) -> bool {
    holds_kept_in(&Reading::now(pool), kitsu_id, status)
}

/// [`holds_kept`], the rows read as `reading` reads them: the show
/// page's row of Kitsu's entry and the airing row, each lapsing at its
/// own end, which a reader asking when its answer stops standing
/// learns from `reading` ([`crate::cache::as_of`]).
#[must_use]
pub fn holds_kept_in(reading: &Reading<'_>, kitsu_id: &str, status: Option<&str>) -> bool {
    let status = status.map(str::to_string).or_else(|| {
        kept_field(
            reading,
            &crate::commands::kitsu::anime_detail_key(kitsu_id),
            "status",
        )
        .and_then(|status| status.as_str().map(str::to_string))
    });
    let next = kept_field(
        reading,
        &format!("{}{kitsu_id}", crate::cache::families::AIRING),
        "next_episode",
    )
    .and_then(|next| next.as_u64())
    .and_then(|next| u32::try_from(next).ok());
    holds(status.as_deref(), next)
}

/// Run `write`, a write of what [`holds_kept`] reads for `kitsu_id`
/// (the show page's row of Kitsu's entry, the airing row), and count
/// it as a change of what the steps route reads
/// ([`crate::sources::kept_revision`]) when it changed whether a note
/// holds there: a steps answer kept before it would go on reading the
/// hold as it was.
pub fn writing_hold(pool: &SqlitePool, kitsu_id: &str, write: impl FnOnce()) {
    let was = holds_kept(pool, kitsu_id, None);
    write();
    crate::sources::kept_revision::moved_if(holds_kept(pool, kitsu_id, None) != was);
}

/// The field `field` of the row kept at `key`, when there is one and
/// it reads.
fn kept_field(reading: &Reading<'_>, key: &str, field: &str) -> Option<serde_json::Value> {
    let body = reading.get(key)?;
    let row: serde_json::Value = serde_json::from_str(&body).ok()?;
    row.get(field).filter(|value| !value.is_null()).cloned()
}
