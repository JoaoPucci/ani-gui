//! Long-term cache for play resolutions.
//!
//! Caches the *result* of a resolve (upstream URL, referer,
//! media kind) keyed by `(canonical_title, mode, episode)` and the
//! entry's year, count and subtype. A subsequent click on the same
//! episode skips the provider walk entirely — we just register a fresh
//! proxy session around the cached upstream and return immediately.
//!
//! What the walk actually costs (measured 2026-09-01 against the
//! live provider, debug build, one residential connection): a clean
//! resolve is ~4.7s over 7 requests, a franchise-heavy title needing
//! sibling probes ~6.8s over 10, and a cache hit ~0.5s (HEAD
//! validation plus session registration). The dominant share is
//! candidate disambiguation (search + per-candidate detail pages,
//! ~2–3s); the episode leg after the pick (listing, languages,
//! embed, master validation) is ~1.8–2.4s. The 30-second figure the
//! cache was originally sized for belonged to the previous
//! provider's walk and no longer describes this one.
//!
//! Two safeties:
//! 1. **TTL**: 7 days ([`PLAY_RESOLUTION_TTL`]) — an absolute bound,
//!    checked before any HEAD: reads do not renew it, so a row
//!    expires seven days after it was written however often it is
//!    replayed.
//! 2. **HEAD validation on read** — a quick HEAD with the captured
//!    Referer confirms the upstream is still alive before we serve it.
//!    On any failure (network / 4xx / 5xx) we evict the entry and let
//!    the caller resolve afresh.
//!
//! ### Why we don't cache pre-session
//!
//! `session_id` is generated per-call and lives in the proxy's
//! [`SessionTable`]. Caching the session itself would require
//! invalidating sessions on cache eviction and ensuring TTLs match.
//! Easier to cache the raw resolution (the data the walk produced) and
//! rebuild the session on every play. The session's own TTL (4h)
//! handles GC of the proxy table.
//!
//! ### Why this doesn't cover the first-visit slow click
//!
//! The cache only helps subsequent plays of the same episode — first
//! play is still a full resolve (~5–7s, measured above). The prefetch in
//! `play-cache.ts` warms the cache for nearby episodes in the
//! background; this cache then makes the *next* visit to the same
//! show instant.

use serde::{Deserialize, Serialize};

use crate::cache::ttl::PLAY_RESOLUTION_TTL;
use crate::cache::{meta_cache_delete, meta_cache_get, meta_cache_put, SqlitePool};
use crate::proxy::MediaKind;

/// Schema version for cached play resolutions. Bump when the struct
/// gains a field consumers depend on, or when the picker's recorded
/// answers change (`tests/arch/picker_cache_stamp.sh` holds the
/// latter); old keys become misses on first access and re-fetch with
/// the new schema.
///
/// Bump history:
/// - v1: original (upstream_url, referer, subtitle_url, media_kind).
/// - v2: added `show_id` + `show_title` so cache hits can also update
///   the history file / Continue Watching. v1 rows had no metadata to write
///   the history line with — bumping forces a re-resolve so the new
///   fields populate naturally.
/// - v3: disambiguator started using allmanga's `airedStart.year` as a
///   primary tie-break and added an ep-count distance threshold. The
///   poisoned `play:v2:Mobile Suit Gundam:*` rows (which mapped to
///   Gundam Wing's allmanga id because v2's picker silently picked
///   the closest sibling on ep-count) must NOT survive into v3 —
///   bumping evicts them and forces a re-resolve through the new
///   layered picker.
/// - v4: `cache_key` now includes `year` + `episode_count` so two
///   Kitsu entries with the same canonical title (different release
///   years) can't poison each other's cache row. v3 rows were keyed only by
///   `(title, mode, quality, episode)`, so a single "Mobile Suit
///   Gundam" cache row applied to every Gundam re-cut sharing that
///   canonical — bumping evicts them.
/// - v5: picker now reads allmanga's `type`/`status`/`episodeCount`
///   (b629127) and hard-rejects same-year
///   OVA/Movie/Special candidates and planned-count divergence. A
///   v4 row whose stream_url came from one of those OVA picks would
///   stay served on cache hit even though the new picker would now
///   resolve to a different show (or to NoResults). Bumping evicts
///   them so the next play re-resolves through the disambiguator.
/// - v6: picker gained a year-closeness tie-break so same-episode-count
///   sibling cours (Stone Ocean Part 1 & Part 2, both 12 eps) resolve
///   by Kitsu's per-cour year instead of allmanga's result order. A v5
///   row warmed by the old order-dependent pick (e.g. Part 1's key
///   pointing at Part 2's stream) would keep serving the wrong cour on
///   a HEAD-passing hit; bumping evicts those so the new tie-break runs.
// v8: the picker gained the year identity filter for cour and
// franchise siblings. A v7 row resolved without it can hold the
// wrong part's stream (the TYBW Part-1-for-Part-4 mispick) and a
// HEAD-passing hit would keep serving it; bumping re-resolves.
// v7: the provider moved to anidb — upstream URLs, show ids (now
// slugs) and titles from the allanime era are all unreplayable, so
// every v6 row becomes an unreachable miss.
// v12: subtype joined the key axes. v11 rows were keyed subtype-blind
// while the picker consumed it, so two one-video entries differing
// only by Kitsu format shared a row and the second served the first's
// stream with no disproof run.
// v11: the picker gained the subtype disproof — Kitsu's subtype now
// rejects format-mismatched candidates (a movie badge against a
// non-movie subtype). A v10 row resolved by the subtype-blind picker
// can hold such a candidate's stream (the Konoha Gakuen
// movie-for-special row) and a HEAD-passing hit keeps serving it.
// v10: the countless pick gained the year-evidence gate. A v9 row
// resolved with a null Kitsu count in a token-garbage pool holds
// the wrong show's stream (the frontend's Tai-Ari key cached the
// Ninjaboy movie) and a HEAD-passing hit would keep serving it.
// v9: the picker was reworked live against the provider: episode
// numbers map through the continuation-numbering offset, the year
// filter rejects all-mismatched pools and lone wrong-year
// candidates, and queries are properly urlencoded. A v8 row
// resolved by the old picker can hold a different show's stream
// (the Tai-Ari-for-Ninjaboy mispick) and a HEAD-passing hit would
// keep serving it instantly; bumping re-resolves.
// v13: rows carry the resolve's sidecar subtitle tracks. A v12 row
// has none, and replaying it would play a provider's sub stream as
// raw video; bumping re-resolves.
// v14: the show id a row carries gained its provider — a show key,
// printed bare for anidb and `<provider>:<slug>` for anyone else.
// A v13 row holds the slug alone whichever provider produced it, so
// nothing in it says whose id it is, while every reader of a served
// row now takes a bare id for anidb's: the cache hit, the hand-off
// and the mark-watched would write that row's history, watched-at
// stamp, reverse mapping and title match into anidb's namespace and
// could alias a real anidb row. Bumping re-resolves, and the fresh
// row stamps the qualified identity.
// v15: an entry the provider splits into several shows (Steel Ball
// Run's premiere and its 2nd Stage) resolves against all of them,
// stitched in Kitsu's numbering. A v14 row was resolved against one
// part alone and can hold the stream of a different episode than its
// key names — Kitsu's episode 1 cached as the 2nd Stage's first — and
// nothing in a row says whether its pick was split; bumping
// re-resolves.
// v16: the entry's titles rule the pick — a candidate named for a
// season or part the entry is not is never picked, a listing that
// spans two entries is cut to the first's episodes, a part marker
// that agrees breaks a tie, and TV and ONA no longer disprove each
// other. A v15 row can hold a sibling's stream under the entry's key
// (Attack on Titan Season 3's episode 1 cached as Season 3 Part 2's);
// bumping re-resolves.
// v17: names vouch for a countless or single-video pick — an entry
// with no count or year takes only a hit named as it, and a single
// video only one named as the entry or from its year. A v16 row can
// hold another show's stream under the entry's key (Dragon Ball
// Super's episode 1 cached as Ginga Patrol's); bumping re-resolves.
// v18: a countless entry with a year takes only a hit its year or its
// name vouches for, and the probe head's evidence reaches as far as
// its five. A v17 row can hold the series' stream under a subtitled
// sequel's key — taken without a count on a year the filter only
// tolerated — or an uncut pool's pick; bumping re-resolves.
// v19: an entry with a count and no year takes only a hit the title
// searched or one of its own names vouches for. A v18 row for such an
// entry can hold another show's stream — one whose count merely fit —
// under the entry's key, and a HEAD-passing hit would keep serving it;
// bumping re-resolves.
// v20: a dated entry with a count takes only a hit a name vouches for,
// and a dated entry's hit its own page files under Hentai is never a
// pick. A v19 row for such an entry can hold a same-year show's stream
// under the entry's key — HenSemi (TV) playing Medaka Box Abnormal —
// and a HEAD-passing hit would keep serving it; bumping re-resolves.
// v21: the extras a provider appends after a show's last episode are
// read as extras beside it. A v20 row for such a show's episode 13
// holds an OAD's stream under a whole episode's number (Noragami's
// first OAD), and a HEAD-passing hit would keep playing and recording
// it as that episode; bumping re-resolves.
// v22: a stitched recap before a cumulatively numbered part is tagged
// a part earlier ("12.5", not "24.5"), and a second recap between the
// same episodes has a tag of its own ("12.75"). A row from before
// replays without the resolve that puts a history row's stamp from
// then right, and records no `played` episode for the session to name;
// bumping makes the first play of each episode a fresh resolve.
// v23: a season the provider lists twice — an "(Uncensored)" copy and
// a plain one — is one pick with two versions, the uncensored one
// playing unless the request names another, and a request naming a
// version keys its own row. A row from before holds whichever copy the
// pool's tie happened to pick, under the key a request naming no
// version reads, and a HEAD-passing hit would keep serving it; bumping
// re-resolves. Keyed past the v21 and v22 above, whose rows name no
// versions either.
// v24: the appended-extras rule checks the rows past the count against
// every aired TV entry Kitsu relates the show to, whatever the role,
// refuses an entry of any role airing now, and never reads a stitched
// listing. A v23 row for an extra the narrower rule read can hold a
// stream this one reads as a whole episode, under the extra's number,
// and a HEAD-passing hit for a request naming that extra — a history
// row's Continue, a link — would keep playing and recording it as the
// extra; bumping re-resolves.
// v25: a row records whether its episode is a row past Kitsu's count
// no reading reached (episode_unverified), which a replay hands the
// renderer so it writes nothing to the trackers. A v24 row reads as
// verified whatever its reading was; bumping re-resolves.
// v26: an undated entry's pick reads the entry page of each listing it
// would serve and never takes one filed under Hentai or rated Rx, nor
// one whose page lists no genre and no ordinary rating; a dated entry's
// year filter drops the latter too. A v25 row for an undated entry can hold a hentai's stream — one
// listed under one of the entry's own names — under the entry's key,
// and a HEAD-passing hit would keep serving it; bumping re-resolves.
// v27: the language reader learned the `<code>-<n>.vtt` naming, and a
// megaplay track's language became a BCP 47 tag read from its file
// name or its label (`eng` is now `en`, `Portuguese (- Brazil)` is
// `pt-BR`). A v26 row from that CDN holds each track's label as its
// language (`lang: "Portuguese (- Brazil)"`), which a replay hands
// the player as the track's srclang and a download names its sidecar
// by, and every v26 megaplay row holds the old codes; bumping
// re-resolves.
// v28: the accept cap rose from 16 tracks to 64, and a cut keeps the
// user's most wanted rather than the listing's first. A v27 row holds
// the first sixteen of a listing the provider orders alphabetically —
// Steel Ball Run's first episode cached without Portuguese, Spanish,
// Russian or Japanese — and a replay would keep offering that cut for
// the row's whole life; bumping re-resolves. A row now holds each file
// once. Past sixty-four tracks the cut follows the remembered language
// and the locale of the play that wrote the row, which neither the key
// nor the row names, so a row holding the cap's worth of tracks is
// never replayed (`play_cache::cached_row_may_be_cut`) — no listing
// seen comes near the cap.
// v29: the quality left the key. Every play — the built-in player, a
// hand-off, Syncplay — resolves the master, so a row is the same answer
// whatever quality a request names. The v28 rows kept for `best` were
// carried to their v29 key when the cache opened, until v30; the rest
// held one rendition each and were left to the launch's reclaim.
// v30: a number of up to three digits before a Japanese counter ("Show
// 100期") and a marker's number glued to the Japanese after it are read
// as ordinals, and a kanji number glued to a digit is no number ("Show
// 2八号" is no 28, so "Show 28号" is no pick for it). A v29 row for such
// an entry can hold another show's stream under the entry's key, and a
// HEAD-passing hit would keep serving it; bumping re-resolves. No row
// is carried across the bump: the v28 carry would bring an older
// picker's rows into v30, so it retired with it.
pub(crate) const SCHEMA: &str = "v30";

/// What the native resolve produced, frozen for replay. The session
/// layer rebuilds a fresh `StreamSession` from this on cache hit.
/// Rows written by earlier schemas may carry extra keys (the retired
/// `subtitle_url` sidecar) — serde ignores them on read.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CachedResolution {
    /// Final upstream URL the resolve selected.
    pub upstream_url: String,
    /// Referer header to send when fetching upstream. Empty string when
    /// no referer was captured / inferred.
    pub referer: String,
    /// Whether the proxy should serve this as HLS (manifest rewrite)
    /// or MP4 (byte-stream pass-through).
    pub media_kind: MediaKind,
    /// The show key of the chosen candidate. Captured
    /// during the fresh-fetch path so a subsequent cache-hit can write
    /// the same history row a fresh resolve would. Empty string on rows
    /// written before this field existed — callers fall back to
    /// skipping the history write.
    #[serde(default)]
    pub show_id: String,
    /// Provider title of the chosen candidate. Empty on legacy rows.
    #[serde(default)]
    pub show_title: String,
    /// The resolved row's provider slot. History no longer reads it —
    /// every writer records the app's own number for the episode — and
    /// it stays so rows read and written by earlier versions keep the
    /// same shape. `None` on rows written before the field existed.
    #[serde(default)]
    pub resolved_slot: Option<u32>,
    /// The app's own number for the episode the resolve matched, which
    /// a replay records. `None` on rows from before the field, whose
    /// replays record the request.
    #[serde(default)]
    pub played: Option<String>,
    /// The number an earlier version gave that episode, where the
    /// resolve's listing records one no row carries now — what a
    /// position kept from then is under, which a replay's session names.
    #[serde(default)]
    pub former_episode: Option<String>,
    /// The sidecar subtitle tracks the resolve listed, so a replay
    /// offers the same tracks a fresh resolve did.
    #[serde(default)]
    pub subtitles: Vec<crate::scraper::provider::SubtitleTrack>,
    /// The Kitsu id of the page the resolve was asked from, when the
    /// request named one. Absent on rows written before the field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kitsu_id: Option<String>,
    /// The resolve's versions, so a replay answers with them as the
    /// fresh resolve did — empty when the pick had one.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub versions: Vec<crate::commands::play_native_versions::VersionInfo>,
    /// The version the row plays, when the pick had several.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<crate::commands::play_native_versions::VersionKind>,
    /// Whether the episode the row plays is a row past Kitsu's count
    /// whose reading could not be read, which a replay's session says
    /// as the fresh resolve's did
    /// ([`crate::commands::session::CreateSessionResponse::episode_unverified`]).
    /// `false` on rows from before the field.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub episode_unverified: bool,
    /// Where the stream came from, which a replay's session names as
    /// the fresh resolve's did ([`crate::scraper::play_origin`]).
    /// `None` on rows from before the field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<crate::scraper::play_origin::PlayOrigin>,
}

/// Build the SQLite key for a play resolution. Keyed on what the
/// *frontend* asks for — `(title, mode, episode, year,
/// episode_count)`. The quality is not among them: every play resolves
/// the master. alt_titles are intentionally excluded because
/// the cache is keyed on the request shape, not the title that
/// ultimately matched the provider.
///
/// `year` + `episode_count` segments distinguish two Kitsu entries
/// sharing the same canonical title (e.g. franchise remakes); the
/// disambiguator now consumes both, so the cache must too — without
/// them, the first successful resolve poisons the row for every
/// other Kitsu entry with the same title. `None` segments emit a
/// `-` placeholder so the key shape stays uniform for ongoing shows
/// (Kitsu episode_count null) and pre-Kitsu legacy callers.
#[must_use]
pub fn cache_key(
    title: &str,
    mode: &str,
    episode: &str,
    year: Option<u32>,
    episode_count: Option<u32>,
    subtype: Option<&str>,
) -> String {
    // `:` is the table convention. The fields don't contain it
    // (mode is an enum, episode is digits, subtype is Kitsu's
    // enum). Title can contain `:` (Stone Ocean Part 2 canonical has
    // one). It's still unambiguous given the field count, and
    // serde_json never tries to parse this — it's only a SQLite text
    // key. Subtype is an axis for the same reason year and count are:
    // the picker consumes it, so entries differing by it must not
    // share a row.
    let y = year.map_or_else(|| "-".to_string(), |v| v.to_string());
    let e = episode_count.map_or_else(|| "-".to_string(), |v| v.to_string());
    let s = subtype.unwrap_or("-");
    format!(
        "{}{title}:{mode}:{episode}:{y}:{e}:{s}",
        crate::cache::families::play()
    )
}

/// [`cache_key`] for a request naming the version it plays
/// ([`crate::commands::play::PlayArgs::version`]).
#[must_use]
#[allow(clippy::too_many_arguments)]
pub fn cache_key_for_version(
    title: &str,
    mode: &str,
    episode: &str,
    year: Option<u32>,
    episode_count: Option<u32>,
    subtype: Option<&str>,
    version: Option<crate::commands::play_native_versions::VersionKind>,
) -> String {
    let key = cache_key(title, mode, episode, year, episode_count, subtype);
    match version {
        // A request naming no version keeps the key it had: a show with
        // one version is asked for that way, and its row is unchanged.
        None => key,
        Some(v) => format!("{key}:{}", v.as_str()),
    }
}

/// Look up a cached resolution. Returns `Ok(None)` on miss or expired.
/// The HEAD-validation step is the caller's responsibility — this
/// helper only handles the SQLite read + JSON parse.
///
/// # Errors
/// SQLite errors propagate; deserialization failures are treated as
/// misses (we don't want a corrupt row to permanently mask a show).
#[cfg_attr(test, track_caller)]
pub fn get(pool: &SqlitePool, key: &str) -> crate::error::Result<Option<CachedResolution>> {
    match meta_cache_get(pool, key)? {
        None => Ok(None),
        Some(body) => Ok(serde_json::from_str(&body).ok()),
    }
}

/// Persist a fresh resolution under [`PLAY_RESOLUTION_TTL`]. Errors
/// from SQLite or serialization are logged at warn level by the
/// caller; we don't propagate (a cache write failure shouldn't fail
/// the play).
#[cfg_attr(test, track_caller)]
pub fn put(pool: &SqlitePool, key: &str, value: &CachedResolution) {
    let Ok(body) = serde_json::to_string(value) else {
        return;
    };
    let _ = meta_cache_put(pool, key, &body, PLAY_RESOLUTION_TTL.as_secs());
}

/// Persist the resolution the play `asked` for produced, with the page
/// it was asked from — unless the show it names was removed from
/// history since the play began: the removal took the show's
/// resolution rows, and this one would outlive it
/// ([`crate::history::guard`]). The page is what lets a later removal
/// find the row when the resolve landed on another key than the show's
/// history row has.
pub(crate) fn store(
    state: &crate::app::AppState,
    asked: crate::history::guard::Asked<'_>,
    key: &str,
    value: &CachedResolution,
) {
    crate::history::guard::hold(&state.history_path, |held| {
        if !held.removed_since(asked, &value.show_id) {
            let mut value = value.clone();
            value.kitsu_id = asked.page.map(str::to_owned);
            put(&state.cache_pool, key, &value);
        }
    });
}

/// Drop a single cached resolution. Two callers feed this:
/// 1. The play flow's unservable-row branch — the row's provider is
///    no longer walked, its tracks may be a cut listing, or the cached
///    URL is dead — so the row should not linger if the fresh resolve
///    also fails.
/// 2. The frontend's player-error feedback path — the player tried
///    the cached upstream and got a 4xx/5xx, so the URL has rotated
///    even though our HEAD said it was alive.
///
/// Errors are swallowed (best-effort) for the same reason `put` does:
/// a delete failure shouldn't propagate to the user.
pub fn evict(pool: &SqlitePool, key: &str) {
    let _ = meta_cache_delete(pool, key);
}

#[cfg(test)]
#[path = "play_resolution_cache_subtitles_test.rs"]
mod subtitle_tests;

#[cfg(test)]
#[path = "play_resolution_cache_test.rs"]
mod tests;

#[cfg(test)]
#[path = "play_resolution_cache_e2e_row_test.rs"]
mod e2e_row_tests;
