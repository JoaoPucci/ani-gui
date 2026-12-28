//! Every key family the app keeps in `meta_cache`, declared once.
//!
//! A family is the prefix every key of one kind starts with, its
//! version included: `availability:v26:` names this build's
//! availability verdicts, and a row under `availability:v25:` is one
//! no build of this version reads. Each key builder in the app takes
//! its prefix from here, so a version bump moves the builder and the
//! registry together, and the version before it stops being declared
//! the moment the bump lands.
//!
//! What the registry is for: [`super::reclaim`] deletes, at launch,
//! every row whose key no family declares, and every row past its
//! lifetime in a family nothing reads past its lifetime. Without it,
//! a re-keyed family's old rows and every expired row stayed in the
//! file for good, since nothing else deletes a row once it expires.
//!
//! A family is read after expiry when some reader takes its rows
//! whatever their age, and those rows are kept until they are written
//! again or the history removal takes them:
//!
//! - the availability verdicts, whose window a reschedule rewrites in
//!   place, whose served mode a replay merges into an expired row,
//!   and whose "the show is there" a viewer's check again reads past
//!   its window for a source closed to it (`availability_reschedule`,
//!   `availability_served_mode`, `availability_kept::seen_row`);
//! - AniList's trending list, served stale while AniList is down
//!   (`kitsu_trending_anilist`);
//! - the reverse mappings and the title matches, which a history
//!   removal reads to find the Kitsu ids a show was known by
//!   (`history_forget*`), and which the detail page's lookup reads for
//!   a row whose recorded entry Kitsu answered gone
//!   (`history_forget_titles::current_title_match_id`).
//!
//! The removal also reads the versions before the current one, by
//! prefix; the detail page's lookup reads the current version alone.
//! The earlier versions' rows are not declared: the reclaim deletes
//! them at the first launch after each version bump, so the removal
//! finds them only until then. What that costs:
//!
//! - a removal finds fewer Kitsu ids for a show known only by an old
//!   mapping or match. Skip times and stream addresses under those ids
//!   wait out their own lifetimes, which the reclaim then ends; a note
//!   that Kitsu answered such an id gone stays for its year; and the
//!   numbering of a key a page of the show resolved under another key
//!   stays, as a rowless key's does, until the history is cleared;
//! - a row whose recorded entry Kitsu answered gone, matched only under
//!   an old version, is matched again only if the home page's next load
//!   matches it under the current rules; one it cannot match stays
//!   unmatched, and the detail page no longer resumes it under the old
//!   match. (On the measured install no history row's recorded entry
//!   was marked gone, so no row was in that case.)
//!
//! The retired-provider sweep runs after the reclaim, so its evidence
//! is what the reclaim leaves: what the surfaces can still read.

/// One key family: the prefix its keys start with, or the one key it
/// is when it is a single row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Family {
    /// The prefix, or the whole key when [`Self::whole_key`] holds.
    pub prefix: String,
    /// Whether the family is one row, keyed by exactly the prefix.
    pub whole_key: bool,
    /// Whether some reader takes the family's rows past their lifetime.
    pub read_after_expiry: bool,
}

impl Family {
    fn prefix(prefix: impl Into<String>) -> Self {
        Self {
            prefix: prefix.into(),
            whole_key: false,
            read_after_expiry: false,
        }
    }

    fn key(key: impl Into<String>) -> Self {
        Self {
            whole_key: true,
            ..Self::prefix(key)
        }
    }

    fn read_after_expiry(self) -> Self {
        Self {
            read_after_expiry: true,
            ..self
        }
    }

    /// Whether `key` is one of this family's.
    #[must_use]
    pub fn holds(&self, key: &str) -> bool {
        if self.whole_key {
            key == self.prefix
        } else {
            key.starts_with(&self.prefix)
        }
    }
}

// The prefixes of the families whose builders take them from here.
// Each ends where the key's own part starts.

/// Kitsu's trending list for the discovery row.
pub(crate) const KITSU_TRENDING: &str = "kitsu:v2:trending";
/// Kitsu's top-rated list for the discovery row.
pub(crate) const KITSU_TOP_RATED: &str = "kitsu:v2:top_rated";
/// AniList's trending list, bridged to Kitsu.
pub(crate) const ANILIST_TRENDING: &str = "kitsu:v6:trending_anilist";
/// A Kitsu entry's episode pages.
pub(crate) const KITSU_EPISODES: &str = "kitsu:episodes:";
/// A Kitsu entry's relations.
pub(crate) const KITSU_RELATIONS: &str = "kitsu:relations:v3:";
/// A Kitsu entry's relations as the franchise walk reads them: every
/// page, with titles and artwork. v2: each related anime's cover and
/// poster are kept in every size, for the franchise page's banner; a
/// v1 row holds one cover and one poster each.
pub(crate) const KITSU_FRANCHISE_RELATIONS: &str = "kitsu:franchise-rel:v2:";
/// A Kitsu entry looked up by its slug.
pub(crate) const KITSU_ANIME_SLUG: &str = "kitsu:v2:anime-slug:";
/// A Kitsu entry's detail.
pub(crate) const KITSU_ANIME: &str = "kitsu:v5:anime:";
/// A page of Kitsu's search.
pub(crate) const KITSU_SEARCH: &str = "kitsu:v4:search:";
/// A Kitsu entry the detail fetch found gone.
pub(crate) const KITSU_GONE: &str = "kitsu:dead:";
/// A Kitsu entry's ids on other databases.
pub(crate) const KITSU_EXTERNAL_IDS: &str = "kitsu:external-ids:v3:k";
/// A MyAnimeList id's Kitsu entry.
pub(crate) const KITSU_MAL_MAP: &str = "kitsu:mal-map:v1:";
/// A show's watched-at stamp.
pub(crate) const WATCHED_AT: &str = "watched-at:v1:";
/// The Continue card a row's play came from, when it landed on another
/// listing (`commands::guessed_from`).
pub(crate) const GUESSED_FROM: &str = "guessed-from:v1:";
/// The Kitsu id the user linked a row to (`commands::linked_note`).
pub(crate) const LINKED: &str = "history-linked:v1:";
/// The mark a play leaves beside the reverse mapping it stored.
pub(crate) const MAPPING_PLAYED: &str = "allmanga2kitsu:played:v1:";
/// An airing show's status.
pub(crate) const AIRING: &str = "airing:v2:";
/// An episode's skip times.
pub(crate) const ANISKIP: &str = "aniskip:v2:";
/// The reading an entry's appended extras were proved to have.
pub(crate) const APPENDED: &str = "appended:v2:";
/// AniList's banner for a Kitsu entry.
pub(crate) const ANILIST_BANNER: &str = "anilist:banner:v1:k";
/// AniList's banner for a Kitsu entry, as a Continue strip's warm found
/// it: read only where the entry's detail has no cover of its own.
pub(crate) const ANILIST_STRIP_BANNER: &str = "anilist:strip-banner:v1:k";
/// AniList's episode thumbnails for a Kitsu entry.
pub(crate) const ANILIST_EPS_THUMBS: &str = "anilist:eps-thumbs:v2:k";
/// A MyAnimeList id's AniList media id.
pub(crate) const ANILIST_MEDIA_FOR_MAL: &str = "anilist:media-id-for-mal:v1:";
/// An AniList media id's MyAnimeList id.
pub(crate) const ANILIST_MAL_FOR_MEDIA: &str = "anilist:mal-id-for-media:v1:";
/// The AniList media recording one MyAnimeList id.
pub(crate) const ANILIST_MEDIA_RECORDING_MAL: &str = "anilist:media-ids-recording-mal:v1:";
/// The extra tags a show's listing carried, per show key.
pub(crate) const LISTING_TAGS: &str = "listing-tags:v3:";
/// An image the proxy found gone.
pub(crate) const IMAGE_DEAD: &str = "image:dead:v1:";
/// A tracker's mapping of a Kitsu entry.
pub(crate) const TRACKER_MAP: &str = "tracker-map:v3:";
/// Where a Kitsu entry's episodes sit on its MyAnimeList entry, for
/// the video sources asked by tracker number. Written only in the
/// video sources' mode ([`crate::offer::mode`]).
pub(crate) const FOUNDATION_FILING: &str = "foundation:filing:v1:";
/// How many rows Kitsu served on a page of a show's episodes the
/// catalogue's read fetched, beside the page it counts. Written only
/// in the video sources' mode ([`crate::offer::mode`]).
pub(crate) const FOUNDATION_EPISODE_PAGE: &str = "foundation:episode-page:v1:";
/// Kitsu's entry for a show whose page has not kept it: one with no
/// cover, kept by the page only with AniList's answer. Written only
/// in the video sources' mode ([`crate::offer::mode`]).
pub(crate) const FOUNDATION_ENTRY: &str = "foundation:entry:v1:";
/// Who is filed on a MyAnimeList entry, as the catalogue's read of a
/// show's filing read it of Kitsu (and AniList), per entry, kept
/// thirty days once it is settled and a day before; and, beside it,
/// that a card check's read was refused, kept as long as the refusal
/// said to stay away. Written only in the video sources' mode
/// ([`crate::offer::mode`]).
pub(crate) const FOUNDATION_SHARING: &str = "foundation:sharing:v1:";
/// A video source's health: whether it answers, and when it is next
/// tried if it does not, one row per source. Written only in the
/// video sources' mode ([`crate::offer::mode`]).
pub(crate) const SOURCE_HEALTH: &str = "source-health:v1:";
/// How far a video source asked by number was seen carrying a show in
/// one audio, per source, show, audio and the show's place on its
/// MyAnimeList entry. Written only in the video sources' mode.
pub(crate) const SOURCE_REACH: &str = "source-reach:v1:";
/// Whether a video source asked by number carries a show in one
/// audio, per source, show, audio and the show's place on its
/// MyAnimeList entry, with when it was heard. Written only in the
/// video sources' mode.
pub(crate) const SOURCE_CARRIED: &str = "source-carried:v1:";
/// What a video source was seen doing with one episode of a show in
/// one audio: its episode notes, kept by a source asked by number at
/// the show's place on its MyAnimeList entry. Written only in the
/// video sources' mode.
pub(crate) const SOURCE_NOTE: &str = "source-note:v1:";
/// What the length check of plays found of a video source's files,
/// counted for Diagnostics, one row per source; beside it, under
/// `dub:` and `card:`, what the dub check found of its files and what
/// card checks heard from it (`sources::verdicts`). Written only in
/// the video sources' mode.
pub(crate) const SOURCE_COUNT: &str = "source-count:v1:";
/// A show a play could not ask the sources asked by number for, and
/// why, one row per show, for Diagnostics (`sources::unasked`).
/// Written only in the video sources' mode.
pub(crate) const SOURCE_UNASKED: &str = "source-unasked:v1:";
/// What the dub check found of a file a video source served for a
/// dub, per source, show, episode and file: a dub, the source's sub
/// served as a dub, or a file played unchecked from a source whose dub
/// is trusted; beside each, the dub self-check's mark that a watched
/// play of the file was counted. And, per source, show and episode as
/// the source numbers it, the mark saying why a file was found to hold
/// no dub. Kept thirty days. Written only in the video sources' mode.
pub(crate) const SOURCE_DUB: &str = "source-dub:v1:";
/// The files of a video source that hold two of Kitsu's episodes, per
/// source, show and audio: each file's first and last episode, its
/// length and where its second episode begins. Kept thirty days.
/// Written only in the video sources' mode.
pub(crate) const SOURCE_JOINED: &str = "source-joined:v1:";
/// The name a download in the video sources found a show filed under
/// by a released version, per Kitsu entry and download folder, so the
/// show's later episodes keep its folder. Written only in the video
/// sources' mode.
pub(crate) const DOWNLOAD_FILED: &str = "download-filed:v1:";
/// The episodes a file a range download in the video sources fetched
/// holds when it holds more than its own, per file, so a later range
/// that finds the file there knows what it holds. Written only in the
/// video sources' mode.
pub(crate) const DOWNLOAD_HELD: &str = "download-held:v1:";
/// What a video source with a list of its own remembers of a show's
/// listing, per source and Kitsu entry: its copies, its extras and
/// where each sits, and how its numbering counts past them. Kept with
/// no time limit, written only by that source, and only in the video
/// sources' mode.
///
/// Learned from the listing the season picker chose, so its version
/// moves with every change to which listing the picker matches a title
/// to, as the availability verdicts', the play rows' and the reverse
/// mappings' do: a read that picks nothing teaches the memory nothing,
/// so a listing the picker now refuses would otherwise be played for
/// good. `tests/arch/picker_cache_stamp.sh` holds this line and the
/// rows' below to the picker's recorded answers. The launch's reclaim
/// deletes the old version's rows, and the next read learns the show
/// again; with the source down until then, what it taught is lost.
///
/// - v1: the memory as first kept.
/// - v2: the picker after 0.19.0 reads a three-digit counter as an
///   ordinal, and a kanji number glued to a digit as no number.
pub(crate) const SOURCE_MEMORY: &str = "source-memory:v2:";
/// The server rows such a source listed for one episode of one copy of
/// a show, per source, Kitsu entry, copy and episode. Kept with no
/// time limit, written only by that source, and only in the video
/// sources' mode. Its version moves with the listing's above, which
/// says which copies are the entry's.
pub(crate) const SOURCE_MEMORY_ROWS: &str = "source-memory-rows:v2:";
/// That a check asked a video source with a list of its own for the
/// server rows of one episode of a show, in one audio, and read none,
/// per source, Kitsu entry, copy, episode and audio: kept an hour, so
/// the next check does not ask again. Written only in the video
/// sources' mode.
pub(crate) const SOURCE_EMBEDS_ASKED: &str = "source-embeds-asked:v1:";
/// That every server row a video source with a list of its own named
/// for one episode of one copy of a show, in one audio, was tried by a
/// play wanting a caption language, none passed over, and answered,
/// some with a file without the language and the rest gone, per source,
/// Kitsu entry, copy, episode, audio, the language last picked for the
/// show, the app's language and the rows' pages: kept a week, as a
/// noted subtitle list is, so the next play does not try the rows
/// again. Written only in the video sources' mode.
pub(crate) const SOURCE_CAPTIONS_NONE: &str = "source-captions-none:v1:";

/// The reverse mappings, at the version this build reads.
#[must_use]
pub(crate) fn mapping() -> String {
    format!(
        "allmanga2kitsu:v{}:",
        crate::commands::kitsu::ALLMANGA_KITSU_VERSION
    )
}

/// The title matches, at the version this build reads.
#[must_use]
pub(crate) fn title_match() -> String {
    title_match_at(crate::commands::kitsu::TITLE_MATCH_VERSION)
}

/// The title matches as `version` keyed them: [`title_match`] for the
/// current one, and the prefix a reader of an earlier version's rows
/// asks for until the launch reclaims them.
#[must_use]
pub(crate) fn title_match_at(version: u32) -> String {
    format!("title-match:v{version}:")
}

/// The play resolutions, at the schema this build reads.
#[must_use]
pub(crate) fn play() -> String {
    format!("play:{}:", crate::commands::play_resolution_cache::SCHEMA)
}

/// The availability verdicts, at the version this build reads.
#[must_use]
pub(crate) fn availability() -> String {
    format!(
        "availability:v{}:",
        crate::commands::availability::CACHE_VERSION
    )
}

/// Every family this build reads or writes.
#[must_use]
pub fn live() -> Vec<Family> {
    let mut families: Vec<Family> = [
        KITSU_EPISODES,
        KITSU_RELATIONS,
        KITSU_FRANCHISE_RELATIONS,
        KITSU_ANIME_SLUG,
        KITSU_ANIME,
        KITSU_SEARCH,
        KITSU_GONE,
        KITSU_EXTERNAL_IDS,
        KITSU_MAL_MAP,
        WATCHED_AT,
        GUESSED_FROM,
        LINKED,
        MAPPING_PLAYED,
        AIRING,
        ANISKIP,
        APPENDED,
        ANILIST_BANNER,
        ANILIST_STRIP_BANNER,
        ANILIST_EPS_THUMBS,
        ANILIST_MEDIA_FOR_MAL,
        ANILIST_MAL_FOR_MEDIA,
        ANILIST_MEDIA_RECORDING_MAL,
        IMAGE_DEAD,
        TRACKER_MAP,
        FOUNDATION_FILING,
        FOUNDATION_EPISODE_PAGE,
        FOUNDATION_ENTRY,
        FOUNDATION_SHARING,
        SOURCE_HEALTH,
        SOURCE_REACH,
        SOURCE_CARRIED,
        SOURCE_NOTE,
        SOURCE_COUNT,
        SOURCE_UNASKED,
        SOURCE_DUB,
        SOURCE_JOINED,
        DOWNLOAD_FILED,
        DOWNLOAD_HELD,
        SOURCE_MEMORY,
        SOURCE_MEMORY_ROWS,
        SOURCE_EMBEDS_ASKED,
        SOURCE_CAPTIONS_NONE,
        LISTING_TAGS,
    ]
    .into_iter()
    .map(Family::prefix)
    .collect();
    families.push(Family::prefix(play()));
    families.extend([
        Family::key(KITSU_TRENDING),
        Family::key(KITSU_TOP_RATED),
        Family::key(ANILIST_TRENDING).read_after_expiry(),
        Family::prefix(availability()).read_after_expiry(),
        Family::prefix(mapping()).read_after_expiry(),
        Family::prefix(title_match()).read_after_expiry(),
    ]);
    families
}

/// What becomes of a row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fate {
    /// A family reads it.
    Keep,
    /// No family declares its key: no reader of this build asks for it.
    Undeclared,
    /// Past its lifetime, in a family nothing reads past it.
    Expired,
}

/// The fate of the row under `key`, `expired` or not, among `families`.
#[must_use]
pub fn fate(key: &str, expired: bool, families: &[Family]) -> Fate {
    let mut holding = families.iter().filter(|f| f.holds(key)).peekable();
    if holding.peek().is_none() {
        return Fate::Undeclared;
    }
    if expired && !holding.any(|f| f.read_after_expiry) {
        return Fate::Expired;
    }
    Fate::Keep
}

/// Whether some family of this build declares `key`.
#[must_use]
pub fn declared(key: &str) -> bool {
    live().iter().any(|f| f.holds(key))
}

#[cfg(test)]
#[path = "families_test.rs"]
mod tests;

// The test-build guard that holds the app's own cache reads and writes
// to the registry — beside this file for the per-file complexity bar.
#[cfg(test)]
#[path = "families_guard.rs"]
mod guard;
#[cfg(test)]
pub(crate) use guard::{allow_undeclared_on_this_thread, check, undeclared_allowed};
