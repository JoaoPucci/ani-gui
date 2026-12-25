//! The facts a source asked by number keeps of a show: how far it was
//! seen going ([`Reach`]), and whether it carries the show at all.
//!
//! Both are kept per source, show, audio and the show's place on its
//! MyAnimeList entry ([`ShowScope`] and the [`Place`]), so a show
//! Kitsu maps to another entry, or files at another place on the same
//! one, starts afresh.
//!
//! "Carried or not" lasts as master's availability answer does:
//! thirty days for a finished show, a day for one on air, and a week
//! for "not carried". Each fact carries its own moment and lifetime,
//! read against the moment it is asked at, and its row is kept no
//! longer than the fact.

use serde::{Deserialize, Serialize};

use crate::cache::{meta_cache_get, meta_cache_put, SqlitePool};
use crate::sources::by_number::reach::Reach;
use crate::sources::facts::ShowScope;

/// How long "carried" lasts for a finished show.
pub const CARRIED_FINISHED_SECS: u64 = 30 * 24 * 60 * 60;
/// How long "carried" lasts for a show on air, or one whose state is
/// not known.
pub const CARRIED_ON_AIR_SECS: u64 = 24 * 60 * 60;
/// How long "not carried" lasts.
pub const NOT_CARRIED_SECS: u64 = 7 * 24 * 60 * 60;

/// How long a reach row is kept: what a source was seen carrying it
/// goes on carrying, for as long as a filing is kept.
const REACH_KEPT_SECS: u64 = crate::cache::ttl::TRACKER_MAP_TTL.as_secs();

/// Whether the source carries the show, as kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
struct Carried {
    carried: bool,
    /// When it was heard, in seconds since 1970-01-01.
    at: u64,
    /// How long it lasts from then.
    lasts: u64,
}

/// Where a show stands on its MyAnimeList entry: the entry, and the
/// entry's number for the show's first episode. The show's numbering,
/// which its facts are kept in, means the entry's episodes only from
/// there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    /// The MyAnimeList entry.
    pub entry: u32,
    /// The entry's episode that is the show's first.
    pub first: u32,
}

/// Test-only, so that no production call can key a shared show's
/// facts by its entry alone.
#[cfg(test)]
impl From<u32> for Place {
    /// A show alone on `entry`: its first episode is the entry's.
    fn from(entry: u32) -> Self {
        Self { entry, first: 1 }
    }
}

impl Place {
    /// The place in a key: `m<entry>`, and `@<first>` past the
    /// entry's first episode.
    #[must_use]
    pub fn named(self) -> String {
        match self.first {
            1 => format!("m{}", self.entry),
            first => format!("m{}@{first}", self.entry),
        }
    }
}

fn reach_key(scope: &ShowScope<'_>, place: Place) -> String {
    format!(
        "{}{}",
        crate::cache::families::SOURCE_REACH,
        scope.named_with(&place.named())
    )
}

fn carried_key(scope: &ShowScope<'_>, place: Place) -> String {
    format!(
        "{}{}",
        crate::cache::families::SOURCE_CARRIED,
        scope.named_with(&place.named())
    )
}

fn read<T: serde::de::DeserializeOwned>(pool: &SqlitePool, key: &str) -> Option<T> {
    let body = meta_cache_get(pool, key).ok()??;
    serde_json::from_str(&body).ok()
}

fn write<T: Serialize>(pool: &SqlitePool, key: &str, value: &T, secs: u64) {
    let written = serde_json::to_string(value)
        .ok()
        .is_some_and(|body| meta_cache_put(pool, key, &body, secs).is_ok());
    if !written {
        tracing::debug!(key, "sources: a fact not kept");
    }
}

/// The reach kept for `scope` at `place`, or `None` when none is.
#[must_use]
pub fn reach(pool: &SqlitePool, scope: &ShowScope<'_>, place: impl Into<Place>) -> Option<Reach> {
    read(pool, &reach_key(scope, place.into()))
}

/// One change to what a source keeps of a show at a time in this
/// process: a widening and a "no" read what is kept before they write,
/// and keeping "carried" waits its turn so it lands before or after
/// them, never between.
static KEEPING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Widen the kept reach for `scope` at `place` to `seen`, stamped as
/// a walk that ended when `settled` ([`Reach::widened`]). Nothing is
/// written when nothing changes.
pub fn widen(
    pool: &SqlitePool,
    scope: &ShowScope<'_>,
    place: impl Into<Place>,
    seen: u32,
    settled: Option<(u32, u64)>,
) {
    let place = place.into();
    // The read and the write are one step, so a narrower widening
    // that runs at the same moment cannot land last and lose a wider.
    let _turn = KEEPING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let stood = reach(pool, scope, place);
    let next = stood.unwrap_or_default().widened(seen, settled);
    if stood != Some(next) && next != Reach::default() {
        write(pool, &reach_key(scope, place), &next, REACH_KEPT_SECS);
    }
}

/// Whether `scope`'s source carries the show at `place`, as kept and
/// still standing at `now`; `None` when nothing stands.
#[must_use]
pub fn carried(
    pool: &SqlitePool,
    scope: &ShowScope<'_>,
    place: impl Into<Place>,
    now: u64,
) -> Option<bool> {
    let kept: Carried = read(pool, &carried_key(scope, place.into()))?;
    (kept.at <= now && now - kept.at < kept.lasts).then_some(kept.carried)
}

/// Keep that `scope`'s source carries the show at `place`, heard at
/// `now`, for a show that is `finished` or not. "Not carried" has its
/// own writer, [`keep_not_carried`], which looks first.
pub fn keep_carried(
    pool: &SqlitePool,
    scope: &ShowScope<'_>,
    place: impl Into<Place>,
    finished: bool,
    now: u64,
) {
    let lasts = if finished {
        CARRIED_FINISHED_SECS
    } else {
        CARRIED_ON_AIR_SECS
    };
    let fact = Carried {
        carried: true,
        at: now,
        lasts,
    };
    // Taken without a read, so that it cannot land between the look
    // and the write of a "no" kept at the same moment.
    let _turn = KEEPING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    write(pool, &carried_key(scope, place.into()), &fact, lasts);
}

/// Keep that `scope`'s source does not carry the show at `place`,
/// heard at `now`, unless it was seen with an episode of it there: a
/// reach is kept, or "carried" stands. The look and the write are one
/// step, so a check that sees an episode at the same moment is not
/// overwritten.
pub fn keep_not_carried(
    pool: &SqlitePool,
    scope: &ShowScope<'_>,
    place: impl Into<Place>,
    now: u64,
) {
    let place = place.into();
    let _turn = KEEPING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let seen = reach(pool, scope, place).is_some_and(|r| r.through > 0)
        || carried(pool, scope, place, now) == Some(true);
    if !seen {
        let fact = Carried {
            carried: false,
            at: now,
            lasts: NOT_CARRIED_SECS,
        };
        write(pool, &carried_key(scope, place), &fact, NOT_CARRIED_SECS);
    }
}

#[cfg(test)]
#[path = "kept_test.rs"]
mod tests;
