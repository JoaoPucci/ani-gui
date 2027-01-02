//! Play action — bridges a Kitsu-resolved title to the actual stream.
//!
//! The renderer's detail page calls `POST /api/play` (or its sibling
//! `/api/play/external`) with the canonical title + episode + mode.
//! Resolution is native: the walked providers' clients search,
//! disambiguate by episode count, and walk episode → servers → embed
//! → master-playlist URL, which becomes a [`StreamSession`]. The
//! external and download siblings take the same walk and differ only
//! in what they do with the result.
//!
//! Resolved streams are cached. `play_with_progress` consults
//! `play_resolution_cache` first and returns a hit without touching
//! the provider; see that module for what the row holds and when it
//! is evicted.

use serde::Deserialize;

use crate::app::AppState;
use crate::commands::play_native_resolve::{NativeResolveRequest, NativeResolved};
use crate::commands::play_resolution_cache::{self, CachedResolution};
use crate::commands::progress::ProgressLine;
use crate::commands::session::{
    create_session_with_kind, CreateSessionArgs, CreateSessionResponse,
};
use crate::error::{AniError, Result};
use crate::proxy::MediaKind;

/// Frontend → backend payload for both play endpoints.
#[derive(Debug, Clone, Deserialize)]
pub struct PlayArgs {
    /// Canonical title from the Kitsu metadata. It is the search
    /// query: the resolver asks the provider with it first, and the
    /// hits that come back are what the candidate picker then
    /// disambiguates using the fields below. Nothing selects a
    /// candidate before the search.
    pub title: String,
    /// Episode number, as a string to match the CLI's positional arg
    /// shape (`-e 5` accepts `"5"` literally).
    pub episode: String,
    /// `"sub"` or `"dub"`.
    pub mode: String,
    /// Kitsu's authoritative episode count. Used to disambiguate
    /// the provider candidates that share a title (e.g. the 1-ep
    /// "Konoha Gakuen Den" side-story vs. the 500-ep main "Naruto:
    /// Shippuuden"). When `None`, we fall back to the legacy `-S 1`
    /// behaviour.
    #[serde(default)]
    pub episode_count: Option<u32>,
    /// Year the show first aired, parsed from Kitsu's `start_date`
    /// (`"1995-04-07"` → `1995`). The disambiguator uses it as the
    /// primary tie-break against the provider's `airedStart.year` — much
    /// more discriminative than ep-count for franchise-overlap cases
    /// (Mobile Suit Gundam 1979 vs Gundam Wing 1995). `None` when the
    /// caller doesn't know the year (legacy SSE path, prefetch
    /// without metadata, etc.); picker degrades gracefully to pure
    /// ep-count + threshold.
    #[serde(default)]
    pub year: Option<u32>,
    /// Kitsu's subtype (`TV`, `movie`, `special`, `OVA`, `ONA`).
    /// Format disproof against the provider's card badges — a Movie
    /// candidate cannot satisfy a special/TV entry. Optional so old
    /// clients keep working.
    #[serde(default)]
    pub subtype: Option<String>,
    /// Fallback titles to try when the canonical title returns no
    /// provider hits. Frontend feeds Kitsu's `titles.en_jp` /
    /// `titles.ja_jp` here so the play flow can recover when Kitsu's
    /// canonicalTitle is the English form (e.g. "JoJo's Bizarre
    /// Adventure: Stone Ocean") but the provider only indexes the
    /// romanized name. Tried in order.
    ///
    /// Wire formats accepted (driven by `deserialize_alt_titles`):
    /// - JSON array (POST /api/play body): `["a","b"]`
    /// - Newline-joined string (SSE GET /api/play/stream query): `"a\nb"`.
    ///   Required because EventSource is GET-only and serde_urlencoded
    ///   doesn't handle repeated keys.
    #[serde(
        default,
        deserialize_with = "crate::commands::play_args::deserialize_alt_titles"
    )]
    pub alt_titles: Vec<String>,
    /// `true` when this call is a background prefetch (warming the
    /// cache for an episode the user hasn't clicked yet). Prefetches
    /// must NOT touch the history file — the page-mount loop fires
    /// 12+ play calls in parallel and whichever resolves last would
    /// overwrite the user's actual click. The flag skips both the
    /// cache-hit and the fresh-resolve history writes.
    ///
    /// Frontend prefetch loops set it; click handlers leave it false.
    #[serde(
        default,
        deserialize_with = "crate::commands::play_args::deserialize_loose_bool"
    )]
    pub prefetch: bool,
    /// `true` when the caller records the watch itself once its player
    /// has opened on the stream (mark-watched), so this resolve writes
    /// no history row, fresh or replayed. Unlike [`Self::prefetch`] it
    /// is still a user waiting on a click, at interactive priority: every
    /// play the renderer opens its player on sets it, since a viewer may
    /// leave, or a player may fail to open, before anything was watched.
    #[serde(
        default,
        deserialize_with = "crate::commands::play_args::deserialize_loose_bool"
    )]
    pub record_later: bool,
    /// Kitsu id of the anime the user is playing. The frontend knows
    /// it (the user came from `/anime/[kitsu_id]`); we don't, until
    /// the user passes it in. Recording the
    /// (provider show_id → kitsu_id) pair on every successful play
    /// turns the home-page Continue Watching lookup from "fuzzy
    /// kitsuSearch on a possibly-typo'd provider title" into a
    /// deterministic id-keyed lookup. `None` when the caller has no
    /// kitsu_id available (a direct API user, or a caller with no Kitsu
    /// page behind it); an empty value, or one that is not an id
    /// ([`crate::kitsu_id`]), reads the same way.
    #[serde(default, deserialize_with = "crate::kitsu_id::deserialize_optional")]
    pub kitsu_id: Option<String>,
    /// The version of the show to play when the pick has several
    /// (`"uncensored"`, `"standard"` — see "Versions of one pick" in
    /// `docs/title-resolution.md`). `None`, or a version the pick does
    /// not carry, plays the pick's default.
    #[serde(default)]
    pub version: Option<crate::commands::play_native_versions::VersionKind>,
    /// The history row a Continue card whose show was only a guess
    /// opened this play from — its show key. The session says whether
    /// the play landed on that row's own listing
    /// ([`CreateSessionResponse::own_listing`]), which is what lets the
    /// guess become the row's Kitsu id. `None` for every other play.
    #[serde(default)]
    pub guess_row: Option<String>,
    /// The Kitsu id a guessed Continue card guessed for its row, sent
    /// with [`Self::guess_row`] in place of [`Self::kitsu_id`]: the
    /// play's record — its resolve's, or the mark-watched of a play
    /// recorded later — puts it on the row only when the play lands on
    /// that row's own listing ([`Self::resolve_kitsu_id`]). It is never
    /// the play's page — no availability stamp, page record or watch
    /// reads it. `None` for every other play; a value that is not an id
    /// reads the same way.
    #[serde(default, deserialize_with = "crate::kitsu_id::deserialize_optional")]
    pub guess_id: Option<String>,
    /// The Kitsu id of the show a guessed Continue card's session
    /// plays, sent with [`Self::guess_row`] once another show was picked
    /// for the card from that session while what plays stays the show
    /// before: [`Self::guess_id`] then names the pick. Only the video
    /// sources read it, for the show to stream; the released play reads
    /// the title. `None` for every other play.
    #[serde(default, deserialize_with = "crate::kitsu_id::deserialize_optional")]
    pub shown_id: Option<String>,
    /// The history row of a Continue card that opened this play with no
    /// guess: a line the user named, or one a play recorded. Its play
    /// never replaces the show that line records
    /// ([`crate::commands::guess_guard`]). `None` for a guessed card's
    /// play, which names [`Self::guess_row`], and for every other play.
    #[serde(default)]
    pub card_row: Option<String>,
    /// The captions choice remembered for the show in the play's audio
    /// (`$lib/play/caption-choice.ts`): a BCP 47 tag, or `off` — which a
    /// dub play names until the viewer turns captions on in one. `None`
    /// when none is.
    #[serde(default)]
    pub caption: Option<String>,
    /// The locale the renderer runs in, which the built-in player
    /// starts by. It wins over `config.toml`'s, which the renderer
    /// adopts only when it is one of the app's own locales. Empty when
    /// the renderer resolved none, which names no language, as the
    /// built-in player reads it. `None` from a caller that names none,
    /// which orders by the configured one.
    #[serde(default)]
    pub locale: Option<String>,
}

impl PlayArgs {
    /// Whether this play's resolve writes its history row: not a warm
    /// ([`Self::prefetch`]), nor a play its caller records once its
    /// player opened ([`Self::record_later`]).
    #[must_use]
    pub fn writes_history(&self) -> bool {
        !self.prefetch && !self.record_later
    }

    /// The Continue card this play was asked from: a guessed card's row
    /// ([`Self::guess_row`]), else the row of a card no guess opened
    /// ([`Self::card_row`]). `None` for a play no card asked for.
    #[must_use]
    pub fn card(&self) -> Option<&str> {
        self.guess_row.as_deref().or(self.card_row.as_deref())
    }

    /// Whether this play, asked from a guessed Continue card, landed
    /// on the card's own listing — the show key `played`
    /// ([`crate::scraper::provider::same_listing`]). False for a play
    /// no guessed card asked for.
    #[must_use]
    pub fn lands_on_guess_row(&self, played: &str) -> bool {
        self.guess_row
            .as_deref()
            .is_some_and(|row| crate::scraper::provider::same_listing(row, played))
    }

    /// The Kitsu id a watch of `played` may record: the request's, unless
    /// a guessed Continue card asked for it and `played` is not that
    /// card's own listing ([`Self::lands_on_guess_row`]).
    #[must_use]
    pub fn recordable_kitsu_id(&self, played: &str) -> Option<&str> {
        if self.guess_row.is_some() && !self.lands_on_guess_row(played) {
            return None;
        }
        self.kitsu_id.as_deref()
    }

    /// The Kitsu id the resolve of a play that landed on `played` may
    /// record on its row: what a watch of it may record
    /// ([`Self::recordable_kitsu_id`]), or for a play a guessed card
    /// asked for, the card's guess once the play landed on the card's
    /// own listing.
    #[must_use]
    pub fn resolve_kitsu_id(&self, played: &str) -> Option<&str> {
        self.recordable_kitsu_id(played).or_else(|| {
            self.guess_id
                .as_deref()
                .filter(|_| self.lands_on_guess_row(played))
        })
    }

    /// The Kitsu entry the video sources play for this request: the
    /// page's ([`Self::kitsu_id`]), or for a guessed Continue card's
    /// play the show its session streams ([`Self::shown_id`]), else its
    /// guess ([`Self::guess_id`]). `None` when it names none.
    #[must_use]
    pub fn sources_kitsu_id(&self) -> Option<&str> {
        let named = if self.guess_row.is_some() {
            self.shown_id.as_deref().or(self.guess_id.as_deref())
        } else {
            self.kitsu_id.as_deref()
        };
        named.and_then(crate::history::kitsu_id_in)
    }

    /// What the viewer wants of a listing: the renderer's locale, or
    /// `configured` (`config.toml`'s) when the request names none.
    #[must_use]
    pub fn wanted<'a>(
        &'a self,
        configured: &'a str,
    ) -> crate::scraper::track_preference::Wanted<'a> {
        crate::scraper::track_preference::Wanted {
            remembered: self.caption.as_deref().filter(|c| *c != "off"),
            locale: self.locale.as_deref().unwrap_or(configured),
        }
    }

    /// Whom a cached row's check reads tracks for
    /// ([`crate::commands::play_cache::Viewer`]).
    #[must_use]
    pub(crate) fn viewer(&self) -> crate::commands::play_cache::Viewer<'_> {
        crate::commands::play_cache::Viewer {
            remembered: self.caption.as_deref(),
            locale: self.locale.as_deref(),
            audio: crate::scraper::audio_track::Wanted::for_mode(&self.mode),
        }
    }

    /// Whether the captions choice the play names is Off.
    #[must_use]
    pub fn captions_off(&self) -> bool {
        self.caption.as_deref() == Some("off")
    }

    /// The resolution-cache key this play reads and writes: the
    /// request's own axes, its version among them.
    #[must_use]
    pub fn resolution_key(&self) -> String {
        play_resolution_cache::cache_key_for_version(
            &self.title,
            &self.mode,
            &self.episode,
            self.year,
            self.episode_count,
            self.subtype.as_deref(),
            self.version,
        )
    }

    /// The native resolve this play asks for: the master
    /// ([`crate::scraper::hls::MASTER`]), which the built-in player, the
    /// external players and Syncplay each choose a level of themselves.
    #[must_use]
    pub fn native_request<'a>(
        &'a self,
        locale: &'a str,
        stamps_beside: Option<&'a std::path::Path>,
        tail: Option<&'a dyn super::play_native_appended::TailSource>,
    ) -> NativeResolveRequest<'a> {
        NativeResolveRequest {
            title: &self.title,
            alt_titles: &self.alt_titles,
            episode: &self.episode,
            mode: &self.mode,
            quality: crate::scraper::hls::MASTER,
            wanted: self.wanted(locale),
            expected_count: self.episode_count,
            year: self.year,
            subtype: self.subtype.as_deref(),
            version: self.version,
            stamps_beside,
            tail,
            heard: None,
        }
    }
}

// `deserialize_alt_titles`, `deserialize_loose_bool`, and the

/// Update Continue Watching on a play-cache hit.
///
/// A cache miss records the row on its way through
/// `play_native_record::write_history_then`. A hit never reaches that
/// path, so the row is written here instead. No-op on prefetch calls
/// (the page-mount loop fires concurrently and whichever finishes
/// last would otherwise overwrite the user's real click), on plays
/// their caller records once the player opened (`record_later`), and on
/// legacy rows missing show_id.
fn write_history_on_cache_hit(
    state: &AppState,
    args: &PlayArgs,
    cached: &CachedResolution,
    asked: crate::history::guard::Asked<'_>,
) {
    if !args.writes_history() || cached.show_id.is_empty() {
        return;
    }
    let entry = crate::history::HistoryEntry {
        // The episode played, as the app numbers it — the one the
        // cached resolve matched, or the request on a row from before
        // that was recorded — marked as such: neither the cached slot
        // nor the sidecar's stamps decide what the row reads back as.
        ep_no: cached
            .played
            .clone()
            .unwrap_or_else(|| args.episode.trim().to_string()),
        id: cached.show_id.clone(),
        title: cached.show_title.clone(),
        watched_at: None,
        // The id the resolve may record (`resolve_kitsu_id`): the
        // page's, or a guessed card's guess on its own listing, when the
        // cache alone accepts it — as a fresh resolve records it.
        kitsu_id: crate::commands::play_native_record::resolved_id(
            state,
            &cached.show_title,
            crate::commands::guess_guard::guarded(
                state,
                args,
                &cached.show_id,
                args.resolve_kitsu_id(&cached.show_id),
            ),
        ),
        own_number: true,
    };
    // A show removed from history while the cached stream was being
    // checked, or watched since the play began, gets no row from it.
    let wrote = crate::history::guard::hold(&state.history_path, |held| {
        if held.overtaken_since(asked, &cached.show_id) {
            return Ok(());
        }
        held.upsert_resolved(entry)?;
        held.played_from(&cached.show_id, asked.page);
        // Which card the row's play came from, settled with the row: a
        // write the guard turns away settles none.
        crate::commands::guessed_from::record(state, args.card(), &cached.show_id);
        Ok::<_, AniError>(())
    });
    if let Err(e) = wrote {
        tracing::warn!(
            title = %args.title,
            episode = %args.episode,
            error = ?e,
            "play: history write failed on cache hit",
        );
    }
}

/// Stamp the availability cache with a native resolution's verdict —
/// the shared [`crate::commands::availability::stamp_after_native`],
/// keyed by the play's own show and mode. `count_unread` says the
/// listing's rows past Kitsu's count were not read
/// ([`crate::commands::availability::ResolveVerdict::count_unread`]).
#[allow(clippy::too_many_arguments)]
pub(super) async fn stamp_availability_after_native(
    state: &AppState,
    args: &PlayArgs,
    available: bool,
    provider: Option<crate::scraper::provider::ProviderId>,
    at_start: &crate::commands::availability::RowAtStart,
    episode_cap: Option<u32>,
    extra_tags: &[String],
    versions: &[crate::commands::play_native_versions::VersionInfo],
    played: Option<crate::commands::play_native_versions::VersionKind>,
    count_unread: bool,
) {
    crate::commands::availability::stamp_after_native(
        state,
        args.kitsu_id.as_deref(),
        args.mode.as_str(),
        at_start,
        crate::commands::availability::ResolveVerdict {
            available,
            provider,
            episode_cap,
            extra_tags,
            versions,
            played,
            count_unread,
        },
    )
    .await;
}

/// Scraper-gate priority for a play-shaped request: prefetches (and
/// availability probes flagged background, which arrive here with
/// `prefetch = true` on their synthesized view) are opportunistic;
/// everything else is a user waiting.
fn scrape_priority(args: &PlayArgs) -> crate::scraper::gate::ScrapePriority {
    if args.prefetch {
        crate::scraper::gate::ScrapePriority::Background
    } else {
        crate::scraper::gate::ScrapePriority::Interactive
    }
}

/// Resolve `args` against the provider, register a stream session for the
/// resulting upstream URL, and return the proxy URLs hls.js will
/// consume.
///
/// # Errors
/// Inherits from the native resolve (timeout, parse failure, provider
/// errors) and [`create_session_with_kind`] (URL-shape validation on the
/// resolved upstream).
pub async fn play(state: &AppState, args: &PlayArgs) -> Result<CreateSessionResponse> {
    play_with_progress(state, args, |_| {}).await
}

/// Like [`play`], but invokes `on_progress` once for every parsed
/// progress line as the resolution runs. Used by the SSE
/// `/api/play/stream` endpoint to forward incremental status to the
/// renderer's loading overlay.
///
/// The callback runs on the same async task as the resolution, and
/// there is no other task to absorb it: a slow callback stalls the
/// provider walk itself. SSE handlers should push events through an
/// `mpsc` channel inside the callback rather than do work inline.
///
/// # Errors
/// Same as [`play`].
pub async fn play_with_progress<F>(
    state: &AppState,
    args: &PlayArgs,
    mut on_progress: F,
) -> Result<CreateSessionResponse>
where
    F: FnMut(ProgressLine) + Send,
{
    // The play as it was asked for, for the writes it makes once the
    // stream is resolved.
    let asked = crate::history::guard::Asked::now(&state.history_path, args.kitsu_id.as_deref());
    // Resolution caching is the user's call (Config::cache_resolutions,
    // default off): a cached row can pin a day-one master URL — and so
    // its worse encode — for up to the TTL, so fresh-every-play is the
    // default and the ~0.5s replays are the opt-in. Read per call so a
    // settings flip applies without a restart. Off means rows are
    // neither read nor written; existing rows are left to age out so
    // opting back in loses nothing still inside the TTL.
    let cfg = crate::config::read_config(&state.config_path).unwrap_or_default();
    let cache_resolutions = cfg.cache_resolutions;

    // Long-term cache check. A successful prior resolution under the
    // same (title, mode, episode) tuple is replayable for up
    // to PLAY_RESOLUTION_TTL — we just have to confirm the upstream
    // URL is still alive (wixmp / sharepoint URLs rotate). HEAD is
    // ~50ms; a full resolve is ~5–7s. Worth the round-trip.
    let cache_key = args.resolution_key();
    // Read before any network work — the replay's liveness check
    // and the resolving alike — not before the write: the answer a
    // play stamps is the one it got here, and a refresh can land any
    // time between.
    let availability_at_start = crate::commands::play_cache::row_before_check(state, args).await;
    if cache_resolutions {
        if let Ok(Some(cached)) = play_resolution_cache::get(&state.cache_pool, &cache_key) {
            if let Some(mut resp) = try_serve_cached(state, &cached, args.viewer()).await {
                resp.own_listing =
                    crate::commands::guess_guard::own_listing(state, args, &cached.show_id);
                resp.line_kept =
                    crate::commands::guess_guard::line_kept(state, args, &cached.show_id);
                tracing::info!(
                    title = %args.title,
                    episode = %args.episode,
                    upstream = cached.upstream_url.as_str(),
                    "play: cache hit (HEAD ok)",
                );
                write_history_on_cache_hit(state, args, &cached, asked);
                crate::commands::play_cache::stamp_availability_on_cache_hit(
                    state,
                    args,
                    &cached,
                    &availability_at_start,
                )
                .await;
                return Ok(resp);
            }
            // The row is not served: its provider is no longer walked,
            // its tracks may be a listing cut for another choice, or
            // the check failed — a URL dead or refused, or one the
            // host's budget kept from being asked within the check's
            // deadline, which reads the same. Evict it and fall through
            // to a fresh resolve. Eviction is explicit (not just
            // overwrite-on-put) because if the fresh resolve ALSO fails,
            // we don't want the stale row to linger and bite the next
            // attempt.
            play_resolution_cache::evict(&state.cache_pool, &cache_key);
            tracing::info!(
                title = %args.title,
                episode = %args.episode,
                "play: cache row unservable (provider not walked, or its tracks may be a cut listing, or check failed or timed out), evicted, resolving afresh",
            );
        }
    }

    // Resolve natively against the walked providers: alias walk,
    // bounded probing, episode-to-master resolution. The subprocess never runs on the
    // play path — the -S index handoff it required is the coupling
    // the provider change broke.
    let tail = super::kitsu_tail::KitsuTail::for_entry(state, args.kitsu_id.as_deref());
    // Every listing the resolve picks is recorded, served or not.
    let recorder = crate::commands::listing_tags::Recorder::new(state);
    let mut request = args.native_request(
        &cfg.locale,
        Some(&state.history_path),
        tail.as_ref()
            .map(|t| t as &dyn super::play_native_appended::TailSource),
    );
    request.heard = Some(&recorder);
    // Against the providers in order — starting from the one a
    // positive availability row remembers — and bounded: a provider
    // that accepts connections but stalls every request must not
    // keep the play pending past the gate's half-open trial window,
    // and the next provider is asked when the one before it was
    // unreachable. Each attempt's outcome lands on its own provider's
    // breaker so background traffic backs off after provider-shaped
    // failures — and only those; the mapping is play_native_outcome's.
    let remembered = availability_at_start.remembered();
    let mut attempt = crate::commands::providers::ResolveAttempt {
        request,
        on_progress: &mut on_progress,
        answered_by: None,
    };
    let native = crate::commands::providers::run_from(
        state,
        remembered,
        scrape_priority(args),
        &mut attempt,
    )
    .await;
    let native = match native {
        Ok(attempted) => attempted.value,
        Err(ne) => {
            if ne.clean_miss {
                // The one verdict that proves absence — persist it,
                // guarded against a refresh that answered meanwhile.
                stamp_availability_after_native(
                    state,
                    args,
                    false,
                    attempt.answered_by,
                    &availability_at_start,
                    None,
                    &[],
                    &[],
                    None,
                    false,
                )
                .await;
            }
            // The error's own account, so a stream server that did
            // not serve names its stage and host here, where the
            // failed play is reported.
            tracing::info!(
                title = %args.title,
                episode = %args.episode,
                clean_miss = ne.clean_miss,
                error = %ne.error,
                "play: native resolution failed",
            );
            return Err(ne.error);
        }
    };
    // A prefetch, or a play its caller records later, stamps the
    // numbering and stays out of the user's history; a play records its
    // watch. Either puts the numbering right
    // before the rows this play caches: a probe that takes the fresh
    // availability row fetches no listing to repair it from.
    if !args.writes_history() {
        crate::commands::play_native_record::stamp_numbering(state, &native, asked);
    } else {
        crate::commands::play_native_record::record_fresh_watch(
            state,
            &native,
            &args.episode,
            asked,
            crate::commands::guess_guard::guarded(
                state,
                args,
                &native.slug,
                args.resolve_kitsu_id(&native.slug),
            ),
            args.card(),
        );
    }
    // A successful resolve is a positive availability fact, same
    // guard — carrying the episode cap the native episodes list
    // already paid for.
    crate::commands::availability::stamp_after_native(
        state,
        args.kitsu_id.as_deref(),
        args.mode.as_str(),
        &availability_at_start,
        crate::commands::availability::ResolveVerdict::served(
            native.provider,
            native.episode_cap,
            &native.extra_tags,
        )
        .with_versions(&native.versions)
        .with_played(native.version)
        .with_count_unread(native.unread_past.is_some()),
    )
    .await;

    let upstream_url = url::Url::parse(&native.master_url).map_err(|_| AniError::ParseFailed {
        detail: format!("upstream_url: {} is not a valid URL", native.master_url),
    })?;

    // The resolve already fetched this URL and accepted it only
    // because its body opens as #EXTM3U — it is definitively HLS,
    // whatever shape the URL takes and however the CDN answers HEAD.
    // Re-deriving the kind here misclassified opaque playlist URLs
    // as MP4 and probed the stream upstream through the metadata
    // client.
    let kind = MediaKind::Hls;
    let cached_resolution = cached_resolution_for(&native);
    tracing::info!(
        title = %args.title,
        episode = %args.episode,
        upstream = upstream_url.as_str(),
        referer = cached_resolution.referer.as_str(),
        kind = ?kind,
        "play: natively resolved upstream",
    );

    // Persist the resolution so the next play of the same episode
    // skips the provider round-trips (subject to TTL + HEAD
    // validation). show_id is the provider's slug, and storing it is
    // what lets a cache hit write the same history row a fresh
    // resolve would: `play_native_record::write_history_then` has the slug
    // in hand from the walk, `write_history_on_cache_hit` reads it
    // back from here. Nothing outside this app writes that file.
    // Written whatever cache_resolutions says: the row doubles as the
    // watch metadata /api/play/mark-watched reads back — under the
    // episode the session plays, which the renderer marks watched (show identity,
    // title, the numbering slot this resolve stamped) — only the
    // REPLAY reads are the user's cache_resolutions call. Every fresh
    // resolve overwriting the row also keeps that metadata current.
    // From here on, the one thing that withholds it is the show's
    // removal from history since this play began.
    //
    // The episode the session plays, and the number an earlier version
    // gave it: the player follows the one, a position kept from then
    // is under the other. A resolve the request named by a tag its row
    // no longer carries is kept under the episode it played, so the
    // tag answers for the row that carries it now.
    let episode = crate::commands::play_native_record::matched_episode(&native, &args.episode);
    let kept_under =
        if crate::commands::play_native_episode::tag_matches(&episode, args.episode.trim()) {
            cache_key
        } else {
            // The version the request named keys this row too: kept
            // under the key of a request naming none, it would answer
            // for whichever version that request plays.
            play_resolution_cache::cache_key_for_version(
                &args.title,
                &args.mode,
                &episode,
                args.year,
                args.episode_count,
                args.subtype.as_deref(),
                args.version,
            )
        };
    play_resolution_cache::store(state, asked, &kept_under, &cached_resolution);

    let former_episode = crate::commands::play_native_merge::former_number(&native);
    let session_args = CreateSessionArgs {
        audio: crate::scraper::audio_track::Wanted::for_mode(&args.mode),
        upstream_url: native.master_url,
        referer: cached_resolution.referer,
        subtitles: cached_resolution.subtitles,
        origin: cached_resolution.origin,
    };
    let mut resp = CreateSessionResponse {
        episode: Some(episode),
        former_episode,
        episode_unverified: cached_resolution.episode_unverified,
        own_listing: crate::commands::guess_guard::own_listing(
            state,
            args,
            &cached_resolution.show_id,
        ),
        line_kept: crate::commands::guess_guard::line_kept(state, args, &cached_resolution.show_id),
        ..create_session_with_kind(state, &session_args, kind)?
    };
    with_versions_of(&mut resp, &native.versions, native.version);
    Ok(resp)
}

/// `resp` naming the played show's `versions` and the `version` that
/// played.
pub(crate) fn with_versions_of(
    resp: &mut CreateSessionResponse,
    versions: &[crate::commands::play_native_versions::VersionInfo],
    version: Option<crate::commands::play_native_versions::VersionKind>,
) {
    resp.versions = versions.to_vec();
    resp.version = version;
}

/// The cache row a native resolve leaves behind: the stream, the
/// referer its provider named (the empty string being the proxy's and
/// the HEAD check's "none"), and the show identity the mark-watched
/// and cache-hit writers read back.
pub(crate) fn cached_resolution_for(native: &NativeResolved) -> CachedResolution {
    CachedResolution {
        upstream_url: native.master_url.clone(),
        referer: native.referer.clone().unwrap_or_default(),
        // The resolve already fetched this URL and accepted it only
        // because its body opens as #EXTM3U — it is definitively HLS.
        media_kind: MediaKind::Hls,
        show_id: native.slug.clone(),
        show_title: native.title.clone(),
        resolved_slot: Some(native.resolved_slot),
        played: Some(crate::commands::play_native_record::matched_episode(
            native, "",
        )),
        former_episode: crate::commands::play_native_merge::former_number(native),
        episode_unverified: crate::commands::play_native_appended::past_an_unread_count(
            native.unread_past,
            native.resolved_slot,
        ),
        subtitles: native.subtitles.clone(),
        kitsu_id: None,
        versions: native.versions.clone(),
        version: native.version,
        // Where the stream came from, which a replay names as this
        // play does.
        origin: Some(crate::scraper::play_origin::PlayOrigin::of(
            native.provider.label(),
            &native.read_from,
        )),
    }
}

// `upstream_head_ok`, `try_serve_cached`, and
// `try_launch_args_from_cache` live in `commands::play_cache` so
// this module's reported CCN stays under the CRAP ratchet's
// per-file limit. The tests in this file's `#[cfg(test)]` module
// still drive them via wiremock; they just import from the new
// module rather than calling sibling functions.
#[cfg(test)]
use crate::commands::play_cache::try_launch_args_from_cache;
use crate::commands::play_cache::try_serve_cached;

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    proptest::proptest! {
        // The gate's lane assignment is exactly the prefetch bit:
        // warms ride Background pacing, everything a user waits on
        // rides Interactive — no other PlayArgs field may influence
        // it.
        #[test]
        fn scrape_priority_maps_exactly_from_the_prefetch_bit(
            prefetch in proptest::bool::ANY,
            title in ".*",
            episode in "[0-9]{1,4}",
            mode in "(sub|dub|weird)",
            episode_count in proptest::option::of(proptest::num::u32::ANY),
            year in proptest::option::of(proptest::num::u32::ANY),
            kitsu_id in proptest::option::of("[a-z0-9-]{1,12}"),
        ) {
            let args = PlayArgs {
                locale: None,
                title,
                episode,
                mode,
                episode_count,
                subtype: None,
                year,
                alt_titles: vec![],
                prefetch,
                record_later: false,
                kitsu_id,
                version: None,
                guess_row: None,
                card_row: None,
                guess_id: None,
                shown_id: None,
                caption: None,
            };
            let got = scrape_priority(&args);
            let want = if prefetch {
                crate::scraper::gate::ScrapePriority::Background
            } else {
                crate::scraper::gate::ScrapePriority::Interactive
            };
            proptest::prop_assert_eq!(got, want);
        }
    }

    /// Build an `AppState` for the `try_serve_cached` tests. Mirrors
    /// `app::tests::fake_state` (private, unreachable from here) so the
    /// shape stays in lock-step.
    pub(crate) fn state_with_proxy_origin() -> crate::scratch::Scratch<AppState> {
        use crate::meta::kitsu::KitsuClient;
        use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
        let dirs = crate::scratch::dir();
        let state = AppState {
            // Unreachable: the fresh-resolve fallback must fail fast in
            // tests instead of walking a live provider.
            secret: AppSecret::random(),
            sessions: SessionTable::new(),
            proxy_http: crate::offline::client(),
            host_budget: crate::proxy::host_budget::HostBudget::fresh(),
            meta_http: crate::offline::client(),
            proxy_origin: ProxyOrigin::new("127.0.0.1", 12_345),
            bundled_bin: None,
            legacy_sweep: crate::legacy_script::SweepReport::default(),
            history_path: dirs.history(),
            providers: crate::provider_set::ProviderSet::for_tests().with_stub(
                std::sync::Arc::new(crate::scraper::table_provider::TableProvider::unreachable()),
            ),
            image_cache_dir: dirs.images(),
            cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
            kitsu: KitsuClient::new(crate::offline::client()),
            config_path: dirs.config(),
            state_dir: dirs.state(),
            internal_secret: crate::account::InternalSecret::random(),
            mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
            account_write_locks: crate::commands::account::AccountWriteLocks::new(),
            availability_refreshes:
                crate::commands::availability_refresh::AvailabilityRefreshes::new(),
            ids_reads: crate::commands::IdsReads::new(),
            detail_reads: crate::commands::DetailReads::new(),
            fill_lookups: crate::commands::FillLookups::new(),
            flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
        };
        dirs.hold(state)
    }

    /// Every test that plays records history through this state, and
    /// cargo runs them side by side. A history path two states share is
    /// one file those tests race on — one reads another's rows — and a
    /// fixed one outlives the run. Each state's files live in a
    /// directory of their own, gone once the state is.
    #[test]
    fn each_test_state_keeps_its_files_in_a_directory_of_its_own() {
        let a = state_with_proxy_origin();
        let b = state_with_proxy_origin();
        assert_ne!(
            a.history_path, b.history_path,
            "two test states share one history file"
        );
        let dir = a.history_path.parent().expect("parent").to_path_buf();
        for path in [&a.image_cache_dir, &a.config_path, &a.state_dir] {
            assert!(
                path.starts_with(&dir),
                "{} sits outside the state's own directory",
                path.display()
            );
        }
        std::fs::write(&a.history_path, "row\n").expect("the state's directory is writable");
        drop(a);
        assert!(
            !dir.exists(),
            "{} outlives the state that wrote it",
            dir.display()
        );
    }

    /// The gap this closes: when no availability row exists — the
    /// mount-time probe failed, or the show was never probed — a
    /// successful play stamped extra_episodes: [], hiding every
    /// decimal episode for the row's whole TTL. The resolve already
    /// paid for the provider's full listing, and its fractional
    /// display tags are exactly what the strip needs to advertise.
    #[tokio::test]
    async fn the_exact_cap_stamp_derives_extras_with_no_prior_row() {
        let state = state_with_proxy_origin();
        let args = PlayArgs {
            locale: None,
            title: "x".into(),
            episode: "3".into(),
            mode: "sub".into(),
            subtype: None,
            episode_count: None,
            year: None,
            alt_titles: vec![],
            prefetch: false,
            record_later: false,
            kitsu_id: Some("42".into()),
            version: None,
            guess_row: None,
            card_row: None,
            guess_id: None,
            shown_id: None,
            caption: None,
        };
        let at_start = crate::commands::availability::RowAtStart::read(
            &state,
            args.kitsu_id.as_deref(),
            args.mode.as_str(),
        )
        .await;
        stamp_availability_after_native(
            &state,
            &args,
            true,
            Some(crate::scraper::provider::ProviderId::TestA),
            &at_start,
            Some(1061),
            &["1061.5".to_string()],
            &[],
            None,
            false,
        )
        .await;
        let key = crate::commands::availability::cache_key("42", "sub");
        let body = crate::cache::meta_cache_get(&state.cache_pool, &key)
            .expect("cache read")
            .expect("row present");
        let row: crate::commands::availability::AvailabilityResponse =
            serde_json::from_str(&body).expect("row parses");
        assert_eq!(
            row.extra_episodes,
            vec!["1061.5".to_string()],
            "the stamp must advertise the listing's own fractional tags"
        );
        assert_eq!(row.episode_count, Some(1061));
    }

    /// The listing the stamp derives from is the same one fractional
    /// plays resolve against, so its tags outrank whatever an older
    /// probe stored: a stale extra the provider no longer lists is a
    /// dead tile at play time, and preserving it would keep the
    /// corpse alive for the row's TTL.
    #[tokio::test]
    async fn the_exact_cap_stamp_replaces_stale_extras_with_the_listings() {
        let state = state_with_proxy_origin();
        crate::commands::availability::write_cache_full(
            &state,
            "42",
            "sub",
            None,
            &crate::commands::availability::AvailabilityResponse {
                available: true,
                episode_count: Some(1060),
                extra_episodes: vec!["999.5".into()],
                episode_count_approximate: false,
                gate_refused: false,
                unsettled: None,
                provider: Some(crate::provider_set::ProviderSet::TEST_DEFAULT),
                versions: Vec::new(),
            },
        );
        let args = PlayArgs {
            locale: None,
            title: "x".into(),
            episode: "3".into(),
            mode: "sub".into(),
            subtype: None,
            episode_count: None,
            year: None,
            alt_titles: vec![],
            prefetch: false,
            record_later: false,
            kitsu_id: Some("42".into()),
            version: None,
            guess_row: None,
            card_row: None,
            guess_id: None,
            shown_id: None,
            caption: None,
        };
        let at_start = crate::commands::availability::RowAtStart::read(
            &state,
            args.kitsu_id.as_deref(),
            args.mode.as_str(),
        )
        .await;
        stamp_availability_after_native(
            &state,
            &args,
            true,
            Some(crate::scraper::provider::ProviderId::TestA),
            &at_start,
            Some(1061),
            &["1061.5".to_string()],
            &[],
            None,
            false,
        )
        .await;
        let key = crate::commands::availability::cache_key("42", "sub");
        let body = crate::cache::meta_cache_get(&state.cache_pool, &key)
            .expect("cache read")
            .expect("row present");
        let row: crate::commands::availability::AvailabilityResponse =
            serde_json::from_str(&body).expect("row parses");
        assert_eq!(
            row.extra_episodes,
            vec!["1061.5".to_string()],
            "the freshly derived tags replace the stale cached ones"
        );
        assert_eq!(row.episode_count, Some(1061));
    }

    /// Three consecutive clean misses (the show simply isn't in the
    /// catalogue — a fresh Continue Watching rail full of uncarried
    /// titles produces exactly this) must not open the breaker: a
    /// clean miss is the provider answering, not the provider
    /// failing. Only transport errors, refusals and rate limits are
    /// distress.
    #[tokio::test]
    async fn a_clean_miss_streak_does_not_open_the_breaker() {
        let mut state = state_with_proxy_origin();
        // A catalogue that answers every search with nothing.
        state.providers.set_stub(std::sync::Arc::new(
            crate::scraper::table_provider::TableProvider::new(),
        ));
        let mk = |title: &str| PlayArgs {
            locale: None,
            title: title.into(),
            episode: "1".into(),
            mode: "sub".into(),
            subtype: None,
            episode_count: None,
            year: None,
            alt_titles: vec![],
            prefetch: false,
            record_later: false,
            kitsu_id: None,
            version: None,
            guess_row: None,
            card_row: None,
            guess_id: None,
            shown_id: None,
            caption: None,
        };
        for i in 0..crate::scraper::gate::FAILURE_THRESHOLD + 1 {
            let r = play_with_progress(&state, &mk(&format!("absent show {i}")), |_| {}).await;
            assert!(r.is_err(), "an empty catalogue cannot resolve");
        }
        assert!(
            state
                .providers
                .gate(crate::scraper::provider::ProviderId::TestA)
                .admit(crate::scraper::gate::ScrapePriority::Background)
                .await
                .is_ok(),
            "breaker must stay closed through clean misses"
        );
    }

    /// `state_with_proxy_origin` with resolution caching opted in:
    /// a config file carrying `cache_resolutions = true`, kept alive
    /// by the returned tempdir. The cache-hit tests exercise the
    /// opt-in path, so they declare the opt-in instead of relying on
    /// the old unconditional caching.
    fn state_with_caching_on() -> (tempfile::TempDir, crate::scratch::Scratch<AppState>) {
        let td = tempfile::tempdir().expect("tempdir");
        let cfg = td.path().join("config.toml");
        std::fs::write(&cfg, "cache_resolutions = true\n").expect("config write");
        let mut state = state_with_proxy_origin();
        state.config_path = cfg;
        (td, state)
    }

    /// One show a search for `query` finds, with one episode that
    /// streams in sub — enough for `play_with_progress` to run a
    /// complete successful resolve.
    fn stub_provider_one_episode(
        query: &str,
    ) -> std::sync::Arc<crate::scraper::table_provider::TableProvider> {
        std::sync::Arc::new(crate::scraper::table_provider::TableProvider::one_show(
            query,
            ("the-show-77", "The Show"),
            &[(701, 1)],
            &[701],
            "https://cdn.example/x/master.m3u8",
        ))
    }

    fn uncached_args(title: &str) -> PlayArgs {
        PlayArgs {
            locale: None,
            title: title.into(),
            episode: "1".into(),
            mode: "sub".into(),
            subtype: None,
            episode_count: None,
            year: None,
            alt_titles: vec![],
            prefetch: false,
            record_later: false,
            kitsu_id: None,
            version: None,
            guess_row: None,
            card_row: None,
            guess_id: None,
            shown_id: None,
            caption: None,
        }
    }

    fn setting_cache_key(args: &PlayArgs) -> String {
        play_resolution_cache::cache_key(
            &args.title,
            &args.mode,
            &args.episode,
            args.year,
            args.episode_count,
            args.subtype.as_deref(),
        )
    }

    /// With no config file (the documented default), resolutions are
    /// uncached: a warm row that WOULD serve — its upstream answers
    /// HEAD — must be ignored, so the play falls through to a fresh
    /// resolve, which the unroutable provider base fails fast.
    #[tokio::test]
    async fn a_seeded_row_is_ignored_while_resolutions_are_uncached() {
        let upstream = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&upstream)
            .await;
        let td = tempfile::tempdir().unwrap();
        let mut state = state_with_proxy_origin();
        state.config_path = td.path().join("config.toml");
        let args = uncached_args("some show");
        play_resolution_cache::put(
            &state.cache_pool,
            &setting_cache_key(&args),
            &cached_blank(
                format!("{}/x/master.m3u8", upstream.uri()),
                upstream.uri(),
                MediaKind::Hls,
            ),
        );
        let r = play_with_progress(&state, &args, |_| {}).await;
        assert!(
            r.is_err(),
            "uncached mode must not serve the seeded row — the fresh resolve fails on the unroutable provider"
        );
    }

    /// Opting back in restores the previous behaviour: the same
    /// seeded row serves, reported as a cache hit.
    #[tokio::test]
    async fn the_seeded_row_serves_again_when_caching_is_enabled() {
        let upstream = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&upstream)
            .await;
        let td = tempfile::tempdir().unwrap();
        let cfg = td.path().join("config.toml");
        std::fs::write(
            &cfg,
            "cache_resolutions = true
",
        )
        .unwrap();
        let mut state = state_with_proxy_origin();
        state.config_path = cfg;
        let args = uncached_args("some show");
        play_resolution_cache::put(
            &state.cache_pool,
            &setting_cache_key(&args),
            &cached_walked(
                format!("{}/x/master.m3u8", upstream.uri()),
                upstream.uri(),
                MediaKind::Hls,
            ),
        );
        let r = play_with_progress(&state, &args, |_| {})
            .await
            .expect("the warm row serves when caching is on");
        assert!(r.cache_hit, "the served session reports the cache hit");
    }

    /// An uncached resolve still records its row — the row carries
    /// the watch metadata mark-watched reads back (show identity and
    /// title; the numbering offset was stamped by this resolve) — it
    /// just never REPLAYS it: the second play resolves fresh. This
    /// replaces the earlier no-row spec on this branch, which review
    /// showed would sever Continue Watching: /api/play/mark-watched
    /// resolves show identity through exactly this row, so the write
    /// must survive the opt-out and only the replay reads are gated.
    #[tokio::test]
    async fn an_uncached_resolve_records_watch_metadata_without_replay() {
        let provider = stub_provider_one_episode("the show");
        let td = tempfile::tempdir().unwrap();
        let mut state = state_with_proxy_origin();
        state.providers.set_stub(provider);
        state.config_path = td.path().join("config.toml");
        state.history_path = td.path().join("history");
        let args = uncached_args("the show");
        let first = play_with_progress(&state, &args, |_| {})
            .await
            .expect("the stubbed provider resolves");
        assert!(!first.cache_hit);
        let row = play_resolution_cache::get(&state.cache_pool, &setting_cache_key(&args))
            .expect("cache readable")
            .expect("the resolve records its row for the watch bookkeeping");
        assert_eq!(row.show_id, walked_key("the-show-77"));
        let second = play_with_progress(&state, &args, |_| {})
            .await
            .expect("the second play resolves fresh");
        assert!(
            !second.cache_hit,
            "uncached mode records the row but never replays it"
        );
    }

    /// The opt-out covers every playback surface: the external and
    /// Syncplay handoffs share try_launch_args_from_cache, which must
    /// refuse a warm row — even one whose upstream answers HEAD —
    /// while resolutions are uncached.
    #[tokio::test]
    async fn an_external_launch_ignores_the_row_while_uncached() {
        let upstream = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&upstream)
            .await;
        let state = state_with_proxy_origin();
        let args = uncached_args("some show");
        play_resolution_cache::put(
            &state.cache_pool,
            &setting_cache_key(&args),
            &cached_blank(
                format!("{}/x/master.m3u8", upstream.uri()),
                upstream.uri(),
                MediaKind::Hls,
            ),
        );
        let cfg = crate::config::Config::default();
        assert!(
            try_launch_args_from_cache(&state, &args, &cfg)
                .await
                .is_none(),
            "the default config must not hand an external player the cached URL"
        );
    }

    /// Opting in restores the external cache-hit branch.
    #[tokio::test]
    async fn an_external_launch_replays_the_row_when_caching_is_enabled() {
        let upstream = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&upstream)
            .await;
        let state = state_with_proxy_origin();
        let args = uncached_args("some show");
        play_resolution_cache::put(
            &state.cache_pool,
            &setting_cache_key(&args),
            &cached_walked(
                format!("{}/x/master.m3u8", upstream.uri()),
                upstream.uri(),
                MediaKind::Hls,
            ),
        );
        let cfg = crate::config::Config {
            cache_resolutions: true,
            ..crate::config::Config::default()
        };
        assert!(
            try_launch_args_from_cache(&state, &args, &cfg)
                .await
                .is_some(),
            "the opt-in keeps the external cache-hit branch"
        );
    }

    /// With caching enabled the same resolve persists its row, so the
    /// next play can serve it.
    #[tokio::test]
    async fn a_fresh_resolve_writes_the_row_when_caching_is_enabled() {
        let provider = stub_provider_one_episode("the show");
        let td = tempfile::tempdir().unwrap();
        let cfg = td.path().join("config.toml");
        std::fs::write(
            &cfg,
            "cache_resolutions = true
",
        )
        .unwrap();
        let mut state = state_with_proxy_origin();
        state.providers.set_stub(provider);
        state.config_path = cfg;
        state.history_path = td.path().join("history");
        let args = uncached_args("the show");
        play_with_progress(&state, &args, |_| {})
            .await
            .expect("the stubbed provider resolves");
        let row = play_resolution_cache::get(&state.cache_pool, &setting_cache_key(&args))
            .expect("cache readable");
        assert!(row.is_some(), "enabled caching persists the resolution");
    }

    /// Build a CachedResolution with the new show_id/show_title fields
    /// defaulted to empty (so try_serve_cached's history-write skip
    /// branch fires). Tests that want history-write coverage override
    /// the two fields explicitly.
    pub(crate) fn cached_blank(
        upstream_url: String,
        referer: String,
        kind: MediaKind,
    ) -> CachedResolution {
        CachedResolution {
            upstream_url,
            referer,
            media_kind: kind,
            show_id: String::new(),
            show_title: String::new(),
            resolved_slot: None,
            subtitles: Vec::new(),
            kitsu_id: None,
            versions: Vec::new(),
            version: None,
            played: None,
            former_episode: None,
            episode_unverified: false,
            origin: None,
        }
    }

    /// [`cached_blank`] resolved through the provider the test state
    /// walks — a row a replay may serve.
    pub(crate) fn cached_walked(
        upstream_url: String,
        referer: String,
        kind: MediaKind,
    ) -> CachedResolution {
        CachedResolution {
            show_id: walked_key("cached-show-1"),
            origin: None,
            ..cached_blank(upstream_url, referer, kind)
        }
    }

    /// The key a resolve through the test state's provider stamps on
    /// `slug`.
    pub(crate) fn walked_key(slug: &str) -> String {
        crate::scraper::provider::ShowKey::new(crate::provider_set::ProviderSet::TEST_DEFAULT, slug)
            .to_string()
    }

    #[test]
    fn cache_hit_history_writes_the_entrys_own_numbering() {
        // A continuation cour listed cumulatively (offset 40): the row
        // records the entry's own episode 1, marked as the app's number,
        // rather than the provider's 41 translated back through an
        // offset a re-listing can change.
        let tmp = tempfile::tempdir().unwrap();
        let mut state = state_with_proxy_origin();
        state.history_path = tmp.path().join("history");
        let mut cached = cached_blank(
            "https://cdn.example/x/master.m3u8".into(),
            String::new(),
            MediaKind::Hls,
        );
        cached.show_id = "the-sequel-88".into();
        cached.show_title = "The Sequel".into();
        crate::commands::numbering_offset::put(&state, "the-sequel-88", 40);
        let args = PlayArgs {
            locale: None,
            title: "The Sequel".into(),
            episode: "1".into(),
            mode: "sub".into(),
            subtype: None,
            episode_count: None,
            year: None,
            alt_titles: vec![],
            prefetch: false,
            record_later: false,
            kitsu_id: None,
            version: None,
            guess_row: None,
            card_row: None,
            guess_id: None,
            shown_id: None,
            caption: None,
        };
        write_history_on_cache_hit(
            &state,
            &args,
            &cached,
            crate::history::guard::Asked::now(&state.history_path, None),
        );
        let rows = crate::history::read_all(&state.history_path).expect("rows");
        assert_eq!(rows.len(), 1);
        // The app's own number, marked, whatever the offset: a row in
        // the provider's numbering reads wrong once the offset changes.
        assert_eq!(rows[0].ep_no, "1");
        assert!(rows[0].own_number);
    }

    #[tokio::test]
    async fn try_serve_cached_returns_none_when_url_is_unparseable() {
        // A corrupt cache row with garbage in upstream_url shouldn't
        // crash — fall through to a fresh resolve.
        let state = state_with_proxy_origin();
        let cached = cached_blank(
            "not://a valid url at all".into(),
            String::new(),
            MediaKind::Mp4,
        );
        assert!(try_serve_cached(&state, &cached, Default::default())
            .await
            .is_none());
    }

    #[tokio::test]
    async fn try_serve_cached_returns_session_on_2xx_head() {
        // Cache hit happy path: upstream HEAD returns 200 → we register
        // a session and return its CreateSessionResponse. This is the
        // ~50ms path that replaces the ~30s resolve.
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .and(wiremock::matchers::path("/video.mp4"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&server)
            .await;
        let state = state_with_proxy_origin();
        let cached = cached_walked(
            format!("{}/video.mp4", server.uri()),
            String::new(),
            MediaKind::Mp4,
        );
        let resp = try_serve_cached(&state, &cached, Default::default())
            .await
            .expect("hit");
        // Session is freshly created, but the upstream + kind match.
        assert!(resp.media_url.contains("/file.mp4"));
        assert_eq!(resp.media_kind, MediaKind::Mp4);
        // The cache_hit flag is what tells the renderer whether a
        // player error is silently retryable. Cache-served responses
        // must set it; the post-resolve path must not.
        assert!(
            resp.cache_hit,
            "try_serve_cached must tag the response so the renderer can retry on player error"
        );
    }

    #[tokio::test]
    async fn try_serve_cached_returns_none_on_404() {
        // Stale wixmp URL — HEAD 404 means the row is dead. Return
        // None so the caller resolves afresh (which will
        // overwrite the row with a fresh resolution).
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .respond_with(wiremock::ResponseTemplate::new(404))
            .mount(&server)
            .await;
        let state = state_with_proxy_origin();
        let cached = cached_blank(
            format!("{}/expired.mp4", server.uri()),
            String::new(),
            MediaKind::Mp4,
        );
        assert!(try_serve_cached(&state, &cached, Default::default())
            .await
            .is_none());
    }

    #[tokio::test]
    async fn try_serve_cached_sends_referer_header_when_set() {
        // fast4speed.rsvp upstreams 403 without `Referer:
        // https://allmanga.to`. The cached referer must round-trip
        // through the HEAD validation; otherwise the row appears dead
        // even when it isn't.
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .and(wiremock::matchers::header("referer", "https://allmanga.to"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&server)
            .await;
        let state = state_with_proxy_origin();
        let cached = cached_walked(
            format!("{}/sub/1", server.uri()),
            "https://allmanga.to".into(),
            MediaKind::Mp4,
        );
        assert!(try_serve_cached(&state, &cached, Default::default())
            .await
            .is_some());
    }

    /// A sidecar track is signed like the stream and expires on its
    /// own, and a track that fails to load never reaches the player's
    /// recovery path — so a hit served on the stream's answer alone
    /// plays without subtitles for the rest of the row's life. The
    /// row is live only when everything it names is. A track is
    /// read the way the relay reads it, so its refusal is a GET's.
    #[tokio::test]
    async fn try_serve_cached_returns_none_when_a_cached_track_is_dead() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .and(wiremock::matchers::path("/video.mp4"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&server)
            .await;
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .and(wiremock::matchers::path("/subs/en.vtt"))
            .respond_with(wiremock::ResponseTemplate::new(403))
            .mount(&server)
            .await;
        let state = state_with_proxy_origin();
        let mut cached = cached_blank(
            format!("{}/video.mp4", server.uri()),
            String::new(),
            MediaKind::Mp4,
        );
        cached.subtitles = vec![track("en", true, &format!("{}/subs/en.vtt", server.uri()))];
        assert!(
            try_serve_cached(&state, &cached, Default::default())
                .await
                .is_none(),
            "a dead track is a dead row"
        );
    }

    /// The row's URLs are asked together under one deadline, so a
    /// row costs at most one request's worth of waiting however many
    /// tracks it lists: a track whose CDN stalls past the deadline
    /// makes the row not live, and the check returns at the deadline
    /// rather than after the stalled request's own timeout — the
    /// fresh resolve the caller falls through to is the faster path.
    #[tokio::test]
    async fn a_cached_row_whose_track_stalls_past_the_deadline_is_not_live_and_the_check_returns_at_the_deadline(
    ) {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .and(wiremock::matchers::path("/video.mp4"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&server)
            .await;
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .and(wiremock::matchers::path("/subs/en.vtt"))
            .respond_with(wiremock::ResponseTemplate::new(200).set_body_string("WEBVTT\n\n"))
            .mount(&server)
            .await;
        // The stalled track is held for the whole check
        // ([`crate::held`]), on a server of its own so the rest of the
        // row is not held behind it.
        let stalling = wiremock::MockServer::start().await;
        let (hold, stalled) = crate::held::gate();
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .and(wiremock::matchers::path("/subs/es.vtt"))
            .respond_with(crate::held::Held::new(
                hold,
                wiremock::ResponseTemplate::new(200).set_body_string("WEBVTT\n\n"),
            ))
            .mount(&stalling)
            .await;
        let state = state_with_proxy_origin();
        let row = |stalling: &wiremock::MockServer| {
            let mut cached = cached_blank(
                format!("{}/video.mp4", server.uri()),
                String::new(),
                MediaKind::Mp4,
            );
            cached.subtitles = vec![
                track("en", true, &format!("{}/subs/en.vtt", server.uri())),
                track("es", false, &format!("{}/subs/es.vtt", stalling.uri())),
            ];
            cached
        };
        let deadline = std::time::Duration::from_millis(300);
        // The track is held until after the check, so its deadline is all
        // that ends it; a check that waited on the track would never
        // return. On the real clock, so the healthy requests are answered
        // as they would be. The check must have asked for the stalled
        // track: a deadline run out before it did would leave the row
        // dead without the track having been tried.
        let live = tokio::time::timeout(
            // Only a guard against hanging the suite.
            std::time::Duration::from_secs(10),
            crate::commands::play_cache::cached_row_is_live_within(
                &state,
                &row(&stalling),
                deadline,
                Default::default(),
            ),
        )
        .await
        .expect("the check returned at the deadline, not after the stalled request");
        assert!(!live, "a track that does not answer in time is a dead row");
        // Kept for whoever awaits it, so a request that came before
        // resolves at once.
        tokio::time::timeout(std::time::Duration::ZERO, stalled.asked())
            .await
            .expect("the check asked for the stalled track");
        // The deadline the check applies must be the one it is given. A
        // second check, its track held on a server of its own, runs on a
        // clock that stands still until that track is held
        // ([`crate::held::frozen_until`]), so the deadline cannot run out
        // before the check has asked for it, however slow the machine,
        // and it returns at the deadline it applies. Its outcome is not
        // read: the paused clock may end the healthy requests too.
        let stalling_again = wiremock::MockServer::start().await;
        let (hold_again, stalled_again) = crate::held::gate();
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .and(wiremock::matchers::path("/subs/es.vtt"))
            .respond_with(crate::held::Held::new(
                hold_again,
                wiremock::ResponseTemplate::new(200).set_body_string("WEBVTT\n\n"),
            ))
            .mount(&stalling_again)
            .await;
        let again = row(&stalling_again);
        let _ = crate::held::frozen_until(
            tokio::time::timeout(
                std::time::Duration::from_secs(10),
                crate::commands::play_cache::cached_row_is_live_within(
                    &state,
                    &again,
                    deadline,
                    Default::default(),
                ),
            ),
            stalled_again.asked(),
        )
        .await
        .ended_by(deadline, "the cached-row check")
        .expect("the check returned at the deadline, not after the stalled request");
        stalled_again.release();
        stalled.release();
    }

    /// Every track is asked, with the row's referer — the CDN that
    /// signs the stream signs the tracks — and a row whose tracks all
    /// answer is served. The stream is pinged; a track is read, as
    /// the relay reads it, and answers as a track.
    #[tokio::test]
    async fn try_serve_cached_asks_every_track_with_the_referer_and_serves_when_all_answer() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .and(wiremock::matchers::path("/video.mp4"))
            .and(wiremock::matchers::header(
                "referer",
                "https://embed.example/",
            ))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&server)
            .await;
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .and(wiremock::matchers::path_regex("^/subs/"))
            .and(wiremock::matchers::header(
                "referer",
                "https://embed.example/",
            ))
            .respond_with(wiremock::ResponseTemplate::new(200).set_body_string("WEBVTT\n\n"))
            .mount(&server)
            .await;
        let state = state_with_proxy_origin();
        let mut cached = cached_walked(
            format!("{}/video.mp4", server.uri()),
            "https://embed.example/".into(),
            MediaKind::Mp4,
        );
        cached.subtitles = vec![
            track("en", true, &format!("{}/subs/en.vtt", server.uri())),
            track("es", false, &format!("{}/subs/es.vtt", server.uri())),
        ];
        assert!(try_serve_cached(&state, &cached, Default::default())
            .await
            .is_some());
        let asked: Vec<String> = server
            .received_requests()
            .await
            .expect("recorded")
            .iter()
            .map(|r| r.url.path().to_string())
            .collect();
        assert!(
            asked.contains(&"/subs/en.vtt".to_string())
                && asked.contains(&"/subs/es.vtt".to_string()),
            "every track is asked: {asked:?}"
        );
    }

    fn external_args(title: &str, episode: &str) -> PlayArgs {
        PlayArgs {
            locale: None,
            title: title.into(),
            episode: episode.into(),
            mode: "sub".into(),
            subtype: None,
            episode_count: None,
            year: None,
            alt_titles: vec![],
            prefetch: false,
            record_later: false,
            kitsu_id: None,
            version: None,
            guess_row: None,
            card_row: None,
            guess_id: None,
            shown_id: None,
            caption: None,
        }
    }

    /// The external cache-hit specs exercise the opt-in replay
    /// branch, so their config declares it — with resolutions
    /// uncached (the default) try_launch_args_from_cache refuses the
    /// row before any of the behaviour under test runs.
    fn external_cfg() -> crate::config::Config {
        crate::config::Config {
            external_player: "test-player".into(),
            cache_resolutions: true,
            ..Default::default()
        }
    }

    fn seed_play_cache(state: &AppState, args: &PlayArgs, upstream: &str, referer: &str) {
        seed_play_cache_with_tracks(state, args, upstream, referer, Vec::new());
    }

    /// A cached row whose show key names the provider it was
    /// resolved through — a qualified key; a bare one names none.
    fn seed_play_cache_from(state: &AppState, args: &PlayArgs, upstream: &str, show_id: &str) {
        let key = play_resolution_cache::cache_key(
            &args.title,
            &args.mode,
            &args.episode,
            args.year,
            args.episode_count,
            args.subtype.as_deref(),
        );
        play_resolution_cache::put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: upstream.into(),
                referer: String::new(),
                media_kind: MediaKind::Hls,
                show_id: show_id.into(),
                show_title: "Test (12 episodes)".into(),
                resolved_slot: Some(1),
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
    }

    /// A sidecar track as a resolve lists it.
    pub(crate) fn track(
        lang: &str,
        default: bool,
        url: &str,
    ) -> crate::scraper::provider::SubtitleTrack {
        crate::scraper::provider::SubtitleTrack {
            lang: lang.into(),
            label: lang.into(),
            default,
            url: url.into(),
        }
    }

    fn seed_play_cache_with_tracks(
        state: &AppState,
        args: &PlayArgs,
        upstream: &str,
        referer: &str,
        subtitles: Vec<crate::scraper::provider::SubtitleTrack>,
    ) {
        let key = play_resolution_cache::cache_key(
            &args.title,
            &args.mode,
            &args.episode,
            args.year,
            args.episode_count,
            args.subtype.as_deref(),
        );
        play_resolution_cache::put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: upstream.into(),
                referer: referer.into(),
                media_kind: MediaKind::Mp4,
                show_id: walked_key("abc"),
                show_title: "Test (12 episodes)".into(),
                resolved_slot: None,
                subtitles,
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
    }

    /// Drive `play_with_progress` through the cache-hit short-circuit
    /// so the lines inside the `if let Some(cached) = ...` branch
    /// (history-write skip, info!, the early `return Ok(resp)`) all
    /// run. This is a real test of the embedded-player fast path —
    /// it would have caught the regression that prompted the
    /// long-term cache to ship.
    #[tokio::test]
    async fn play_with_progress_returns_cache_hit_response_when_head_succeeds() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&server)
            .await;
        let (_cfg_dir, state) = state_with_caching_on();
        let args = external_args("Cached Show", "5");
        let upstream = format!("{}/cached.mp4", server.uri());
        seed_play_cache(&state, &args, &upstream, "");
        let resp = play_with_progress(&state, &args, |_| {})
            .await
            .expect("cache-hit returns Ok");
        assert!(
            resp.cache_hit,
            "play_with_progress must tag cache-hit responses so the renderer can retry on player error"
        );
        assert_eq!(resp.media_kind, MediaKind::Mp4);
    }

    /// A replay of a fractional extra from a still-valid cache row
    /// records the episode played, 3.5, marked as the app's own number:
    /// the cached slot read back through the sidecar named another
    /// episode once a later resolve moved its one stamp.
    #[test]
    fn cache_hit_history_writes_the_episode_played() {
        let state = state_with_proxy_origin();
        let td = tempfile::tempdir().expect("tempdir");
        let mut state = state;
        state.history_path = td.path().join("history");
        let args = PlayArgs {
            locale: None,
            title: "Recap Show".into(),
            episode: "3.5".into(),
            mode: "sub".into(),
            subtype: None,
            episode_count: None,
            year: None,
            alt_titles: vec![],
            prefetch: false,
            record_later: false,
            kitsu_id: None,
            version: None,
            guess_row: None,
            card_row: None,
            guess_id: None,
            shown_id: None,
            caption: None,
        };
        let mut cached = cached_blank(
            "https://u.example/x.mp4".into(),
            String::new(),
            MediaKind::Mp4,
        );
        cached.show_id = "recap-show-7".into();
        cached.show_title = "Recap Show".into();
        cached.resolved_slot = Some(4);
        write_history_on_cache_hit(
            &state,
            &args,
            &cached,
            crate::history::guard::Asked::now(&state.history_path, None),
        );
        let body = std::fs::read_to_string(&state.history_path).unwrap_or_default();
        assert!(
            body.starts_with("3.5\t"),
            "the replay writes the episode played, not the cached slot; got {body:?}"
        );
        assert!(
            body.contains("\tep:own"),
            "marked as the app's own number; got {body:?}"
        );
    }

    /// A cached row that records the episode its resolve matched
    /// replays as that episode, whatever tag the request found it by.
    #[test]
    fn cache_hit_history_writes_the_episode_the_resolve_matched() {
        let tmp = tempfile::tempdir().unwrap();
        let mut state = state_with_proxy_origin();
        state.history_path = tmp.path().join("history");
        let args = PlayArgs {
            locale: None,
            title: "Recap Show".into(),
            episode: "24.5".into(),
            mode: "sub".into(),
            subtype: None,
            episode_count: None,
            year: None,
            alt_titles: vec![],
            prefetch: false,
            record_later: false,
            kitsu_id: None,
            version: None,
            guess_row: None,
            card_row: None,
            guess_id: None,
            shown_id: None,
            caption: None,
        };
        let mut cached = cached_blank(
            "https://u.example/x.mp4".into(),
            String::new(),
            MediaKind::Mp4,
        );
        cached.show_id = "recap-show-7".into();
        cached.show_title = "Recap Show".into();
        cached.resolved_slot = Some(13);
        cached.played = Some("12.5".into());
        write_history_on_cache_hit(
            &state,
            &args,
            &cached,
            crate::history::guard::Asked::now(&state.history_path, None),
        );
        let rows = crate::history::read_all(&state.history_path).expect("rows");
        assert_eq!(rows[0].ep_no, "12.5");
    }

    /// Same shape, but with a non-empty referer + show_id — exercises
    /// the cache-hit history-write branch (lines 266-282 in the file
    /// before this test landed). Without this the upsert-on-cache-hit
    /// path was uncovered, leaving Continue Watching's "I just played
    /// this" feedback silently broken if it regressed.
    #[tokio::test]
    async fn play_with_progress_writes_history_on_cache_hit_with_show_id() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&server)
            .await;
        let (_cfg_dir, state) = state_with_caching_on();
        let args = external_args("Show With History", "3");
        let upstream = format!("{}/cached.mp4", server.uri());
        seed_play_cache(&state, &args, &upstream, "");
        // Non-prefetch click → history must be written, to the
        // state's own history file.
        let _ = play_with_progress(&state, &args, |_| {}).await.expect("ok");
        // The history file must exist with one row referencing the
        // seeded show_id.
        let body = std::fs::read_to_string(&state.history_path).unwrap_or_default();
        assert!(
            body.contains("abc"),
            "history must contain seeded show_id; got: {body:?}"
        );
    }

    /// A cached row was resolved through some provider, and the row's
    /// show key names it. The resolution cache outlives the
    /// availability row — seven days against a day for an airing
    /// show — so a served replay refreshes the provider's positive
    /// row, or the next probe starts from the primary and its clean
    /// miss hides a stream the cache just served.
    #[tokio::test]
    async fn a_served_cache_hit_refreshes_the_providers_positive_row() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&server)
            .await;
        let (_cfg_dir, mut state) = state_with_caching_on();
        // The cached play is hianime's, and so is the walk.
        state
            .providers
            .set_order(vec![crate::scraper::provider::ProviderId::Hianime]);
        let args = PlayArgs {
            kitsu_id: Some("K9".into()),
            ..external_args("Remembered Show", "3")
        };
        seed_play_cache_from(
            &state,
            &args,
            &format!("{}/cached.m3u8", server.uri()),
            "hianime:remembered-show-77",
        );
        assert_eq!(
            crate::commands::availability::cached_provider(&state, "K9", "sub"),
            None,
            "nothing is remembered before the replay"
        );
        let _ = play_with_progress(&state, &args, |_| {})
            .await
            .expect("served from the cache");
        assert_eq!(
            crate::commands::availability::cached_provider(&state, "K9", "sub"),
            Some(crate::scraper::provider::ProviderId::Hianime),
            "the replay refreshes the row with the provider the cached show key names"
        );
    }

    /// A replay learns nothing new about the listing, so a full row
    /// the provider's probe wrote — cap and extras — keeps its cap
    /// through the refresh instead of collapsing to a boolean row.
    #[tokio::test]
    async fn a_served_cache_hit_keeps_the_full_row_it_stands_on() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&server)
            .await;
        let (_cfg_dir, mut state) = state_with_caching_on();
        // The row and the cached play are hianime's, and so is the walk.
        state
            .providers
            .set_order(vec![crate::scraper::provider::ProviderId::Hianime]);
        let args = PlayArgs {
            kitsu_id: Some("K10".into()),
            ..external_args("Capped Show", "2")
        };
        crate::commands::availability::write_cache_full(
            &state,
            "K10",
            "sub",
            None,
            &crate::commands::availability::AvailabilityResponse {
                available: true,
                episode_count: Some(12),
                extra_episodes: vec!["3.5".into()],
                episode_count_approximate: false,
                gate_refused: false,
                unsettled: None,
                provider: Some(crate::scraper::provider::ProviderId::Hianime),
                versions: Vec::new(),
            },
        );
        seed_play_cache_from(
            &state,
            &args,
            &format!("{}/cached.m3u8", server.uri()),
            "hianime:capped-show-78",
        );
        let _ = play_with_progress(&state, &args, |_| {})
            .await
            .expect("served from the cache");
        let cached = crate::commands::availability::batch_cached(
            &state,
            &crate::commands::availability::AvailabilityBatchArgs {
                kitsu_ids: vec!["K10".into()],
                mode: "sub".into(),
            },
        );
        assert_eq!(cached.cached.get("K10"), Some(&true));
        assert_eq!(
            cached.playable_episode_counts.get("K10"),
            Some(&12),
            "the cap the probe wrote survives the replay"
        );
    }

    /// A replay for a request that carries no Kitsu id has no row to
    /// refresh, and writes none.
    #[tokio::test]
    async fn a_served_cache_hit_without_a_kitsu_id_stamps_nothing() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&server)
            .await;
        let (_cfg_dir, mut state) = state_with_caching_on();
        // The cached play is hianime's, and so is the walk.
        state
            .providers
            .set_order(vec![crate::scraper::provider::ProviderId::Hianime]);
        let args = external_args("Anonymous Show", "1");
        seed_play_cache_from(
            &state,
            &args,
            &format!("{}/cached.m3u8", server.uri()),
            "hianime:anonymous-show-79",
        );
        let _ = play_with_progress(&state, &args, |_| {})
            .await
            .expect("served from the cache");
        let cached = crate::commands::availability::batch_cached(
            &state,
            &crate::commands::availability::AvailabilityBatchArgs {
                kitsu_ids: vec!["".into(), "K11".into()],
                mode: "sub".into(),
            },
        );
        assert!(cached.cached.is_empty(), "no row was written: {cached:?}");
    }

    /// HEAD failure → cache row evicted, function falls through to
    /// a fresh resolve (which fails because the provider is unreachable
    /// in the test fixture). The test just needs to confirm the
    /// eviction-and-fallthrough branch runs without panicking;
    /// covers lines 288-292 (eviction warn).
    #[tokio::test]
    async fn play_with_progress_evicts_cache_when_head_fails_then_returns_error() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .respond_with(wiremock::ResponseTemplate::new(404))
            .mount(&server)
            .await;
        let (_cfg_dir, state) = state_with_caching_on();
        let args = external_args("Stale Show", "1");
        let upstream = format!("{}/dead.mp4", server.uri());
        seed_play_cache(&state, &args, &upstream, "");
        let r = play_with_progress(&state, &args, |_| {}).await;
        assert!(
            r.is_err(),
            "the fresh-resolve fallback must error in the test env"
        );
        // Cache row should be gone.
        let key = play_resolution_cache::cache_key(
            &args.title,
            &args.mode,
            &args.episode,
            args.year,
            args.episode_count,
            None,
        );
        assert!(
            play_resolution_cache::get(&state.cache_pool, &key)
                .ok()
                .flatten()
                .is_none(),
            "stale row must be evicted on HEAD failure"
        );
    }

    #[tokio::test]
    async fn try_launch_args_from_cache_returns_none_on_cache_miss() {
        let state = state_with_proxy_origin();
        let args = external_args("Never Played", "1");
        let cfg = external_cfg();
        assert!(try_launch_args_from_cache(&state, &args, &cfg)
            .await
            .is_none());
    }

    #[tokio::test]
    async fn try_launch_args_from_cache_returns_launch_args_on_2xx_head() {
        // Happy path — cache hit + HEAD ok → caller can hand the
        // returned LaunchArgs to mpv without resolving again.
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&server)
            .await;
        let state = state_with_proxy_origin();
        let args = external_args("Naruto", "5");
        seed_play_cache(&state, &args, &format!("{}/v.mp4", server.uri()), "");
        let cfg = external_cfg();

        let (launch, _watch) = try_launch_args_from_cache(&state, &args, &cfg)
            .await
            .expect("hit");

        assert!(launch.stream_url.contains("/v.mp4"));
        assert!(
            launch.referer.is_none(),
            "empty cached referer must round-trip as None"
        );
        assert_eq!(launch.player_command, "test-player");
        assert_eq!(launch.title.as_deref(), Some("Naruto · ep 5"));
    }

    #[tokio::test]
    async fn try_launch_args_from_cache_evicts_and_returns_none_on_404() {
        // Stale upstream — HEAD 404. The cache row must be evicted so a
        // fresh resolve will overwrite, AND we return None so the
        // caller falls through to the fresh path.
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .respond_with(wiremock::ResponseTemplate::new(404))
            .mount(&server)
            .await;
        let state = state_with_proxy_origin();
        let args = external_args("Stale", "1");
        let upstream = format!("{}/dead.mp4", server.uri());
        seed_play_cache(&state, &args, &upstream, "");
        let cfg = external_cfg();

        let result = try_launch_args_from_cache(&state, &args, &cfg).await;
        assert!(result.is_none());

        // Cache row should be gone; a fresh attempt would re-resolve.
        let key = play_resolution_cache::cache_key(
            &args.title,
            &args.mode,
            &args.episode,
            args.year,
            args.episode_count,
            None,
        );
        assert!(
            play_resolution_cache::get(&state.cache_pool, &key)
                .ok()
                .flatten()
                .is_none(),
            "stale cache row must be evicted on HEAD failure"
        );
    }

    #[tokio::test]
    async fn try_launch_args_from_cache_round_trips_the_referer() {
        // Signed-URL upstreams need the cached Referer header
        // forwarded to the external player.
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .and(wiremock::matchers::header("referer", "https://allmanga.to"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&server)
            .await;
        let state = state_with_proxy_origin();
        let args = external_args("Fast4", "3");
        let key = play_resolution_cache::cache_key(
            &args.title,
            &args.mode,
            &args.episode,
            args.year,
            args.episode_count,
            None,
        );
        play_resolution_cache::put(
            &state.cache_pool,
            &key,
            &CachedResolution {
                upstream_url: format!("{}/ep/3", server.uri()),
                referer: "https://allmanga.to".into(),
                media_kind: MediaKind::Mp4,
                show_id: walked_key("x"),
                show_title: "Fast4 (12 episodes)".into(),
                resolved_slot: None,
                subtitles: Vec::new(),
                kitsu_id: None,
                versions: Vec::new(),
                version: None,
                played: None,
                former_episode: None,
                episode_unverified: false,
                origin: None,
            },
        );
        let cfg = external_cfg();

        let (launch, _watch) = try_launch_args_from_cache(&state, &args, &cfg)
            .await
            .expect("hit");
        assert_eq!(launch.referer.as_deref(), Some("https://allmanga.to"));
    }

    #[tokio::test]
    async fn try_launch_args_from_cache_returns_none_on_unparseable_url() {
        let state = state_with_proxy_origin();
        let args = external_args("Bad URL", "1");
        seed_play_cache(&state, &args, "not://a valid url", "");
        let cfg = external_cfg();
        assert!(try_launch_args_from_cache(&state, &args, &cfg)
            .await
            .is_none());
    }

    /// The projection the external player and Syncplay share checks
    /// the tracks as the play path does: a dead track — one whose
    /// GET refuses — evicts the row and the caller resolves afresh.
    #[tokio::test]
    async fn try_launch_args_from_cache_evicts_and_returns_none_when_a_cached_track_is_dead() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .and(wiremock::matchers::path("/v.mp4"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&server)
            .await;
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .and(wiremock::matchers::path("/subs/en.vtt"))
            .respond_with(wiremock::ResponseTemplate::new(404))
            .mount(&server)
            .await;
        let state = state_with_proxy_origin();
        let args = external_args("Stale Track", "2");
        seed_play_cache_with_tracks(
            &state,
            &args,
            &format!("{}/v.mp4", server.uri()),
            "",
            vec![track("en", true, &format!("{}/subs/en.vtt", server.uri()))],
        );
        let cfg = external_cfg();
        assert!(try_launch_args_from_cache(&state, &args, &cfg)
            .await
            .is_none());
        let key = play_resolution_cache::cache_key(
            &args.title,
            &args.mode,
            &args.episode,
            args.year,
            args.episode_count,
            None,
        );
        assert!(
            play_resolution_cache::get(&state.cache_pool, &key)
                .ok()
                .flatten()
                .is_none(),
            "a row with a dead track is evicted"
        );
    }

    #[tokio::test]
    async fn try_launch_args_from_cache_carries_the_tracks_when_every_track_answers() {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("HEAD"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&server)
            .await;
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .and(wiremock::matchers::path("/subs/en.vtt"))
            .respond_with(wiremock::ResponseTemplate::new(200).set_body_string("WEBVTT\n\n"))
            .mount(&server)
            .await;
        let state = state_with_proxy_origin();
        let args = external_args("Live Track", "2");
        let sub = format!("{}/subs/en.vtt", server.uri());
        seed_play_cache_with_tracks(
            &state,
            &args,
            &format!("{}/v.mp4", server.uri()),
            "",
            vec![track("en", true, &sub)],
        );
        let cfg = external_cfg();
        let (launch, _watch) = try_launch_args_from_cache(&state, &args, &cfg)
            .await
            .expect("hit");
        assert_eq!(launch.subtitle_urls, vec![sub]);
    }

    #[test]
    fn play_args_alt_titles_default_to_empty_when_omitted() {
        // Older clients (and `/api/play/external` callers that don't
        // know about the field yet) send the JSON without alt_titles.
        // Serde default keeps that path working — the play flow still
        // runs with just the canonical title.
        let json = r#"{"title":"x","episode":"1","mode":"sub"}"#;
        let args: PlayArgs = serde_json::from_str(json).expect("parses");
        assert!(args.alt_titles.is_empty());
    }

    #[test]
    fn play_args_deserializes_alt_titles_when_present() {
        let json = r#"{"title":"JoJo's Bizarre Adventure: Stone Ocean","episode":"1","mode":"sub","alt_titles":["Jojo no Kimyou na Bouken Part 6: Stone Ocean","ジョジョの奇妙な冒険 ストーンオーシャン"]}"#;
        let args: PlayArgs = serde_json::from_str(json).expect("parses");
        assert_eq!(args.alt_titles.len(), 2);
        assert_eq!(
            args.alt_titles[0],
            "Jojo no Kimyou na Bouken Part 6: Stone Ocean"
        );
    }

    #[test]
    fn play_args_deserializes_alt_titles_from_newline_joined_query_string() {
        // SSE GET path — EventSource can't POST, and serde_urlencoded
        // can't deserialize Vec<String> from repeated keys. The frontend
        // joins alt_titles with `\n` for this path; backend splits.
        let qs = "title=Stone+Ocean&episode=1&mode=sub&alt_titles=a%0Ab%0Ac";
        let args: PlayArgs = serde_urlencoded::from_str(qs).expect("parses");
        assert_eq!(args.alt_titles, vec!["a", "b", "c"]);
    }

    #[test]
    fn play_args_treats_empty_alt_titles_string_as_empty_vec() {
        // The frontend sends `alt_titles=` for shows whose Kitsu titles
        // map is empty (rare but real). Backend must still parse.
        let qs = "title=X&episode=1&mode=sub&alt_titles=";
        let args: PlayArgs = serde_urlencoded::from_str(qs).expect("parses");
        assert!(args.alt_titles.is_empty());
    }

    /// Pass a literal `null` for alt_titles so the deserializer's
    /// `None` arm fires (serde's `default` only short-circuits when
    /// the FIELD is missing; an explicit `null` still goes through
    /// `deserialize_alt_titles`).
    #[test]
    fn play_args_treats_explicit_null_alt_titles_as_empty_vec() {
        let json = r#"{"title":"x","episode":"1","mode":"sub","alt_titles":null}"#;
        let args: PlayArgs = serde_json::from_str(json).expect("parses");
        assert!(args.alt_titles.is_empty());
    }

    /// `prefetch` tolerates the JSON bool form, the SSE-string form
    /// ("1" / "true" / "yes"), and missing / null. Test all three
    /// truthy strings + the negative ones + null so the
    /// `deserialize_loose_bool` switch is fully exercised.
    #[test]
    fn play_args_loose_bool_accepts_true_strings() {
        for truthy in ["1", "true", "yes"] {
            let qs = format!("title=X&episode=1&mode=sub&prefetch={truthy}");
            let args: PlayArgs = serde_urlencoded::from_str(&qs).expect("parses");
            assert!(args.prefetch, "expected prefetch=true for {truthy:?}");
        }
    }

    #[test]
    fn play_args_loose_bool_treats_other_strings_as_false() {
        for falsy in ["0", "false", "no", "wat"] {
            let qs = format!("title=X&episode=1&mode=sub&prefetch={falsy}");
            let args: PlayArgs = serde_urlencoded::from_str(&qs).expect("parses");
            assert!(!args.prefetch, "expected prefetch=false for {falsy:?}");
        }
    }

    #[test]
    fn play_args_loose_bool_accepts_explicit_json_bool() {
        // Direct POST clients still send the field as a JSON
        // boolean — serde_json's untagged enum tries the Bool arm
        // first.
        let json = r#"{"title":"x","episode":"1","mode":"sub","prefetch":true}"#;
        let args: PlayArgs = serde_json::from_str(json).expect("parses");
        assert!(args.prefetch);
    }

    #[test]
    fn play_args_loose_bool_treats_explicit_null_as_false() {
        // Pin the None-arm of `deserialize_loose_bool` — explicit
        // `null` should keep the click-path default rather than
        // erroring.
        let json = r#"{"title":"x","episode":"1","mode":"sub","prefetch":null}"#;
        let args: PlayArgs = serde_json::from_str(json).expect("parses");
        assert!(!args.prefetch);
    }

    #[test]
    fn play_args_prefetch_defaults_to_false_when_omitted() {
        // Older clients (and click handlers that don't bother passing
        // the field) leave prefetch implicit — must default to false
        // so the history-write path stays active for clicks.
        let json = r#"{"title":"x","episode":"1","mode":"sub"}"#;
        let args: PlayArgs = serde_json::from_str(json).expect("parses");
        assert!(!args.prefetch);
    }

    #[test]
    fn play_args_prefetch_accepts_json_bool() {
        let json = r#"{"title":"x","episode":"1","mode":"sub","prefetch":true}"#;
        let args: PlayArgs = serde_json::from_str(json).expect("parses");
        assert!(args.prefetch);
    }

    #[test]
    fn play_args_prefetch_accepts_query_string_one() {
        // SSE GET path: serde_urlencoded can't decode bool directly.
        // The custom deserializer handles "1" / "true" / "yes" / "0".
        let qs = "title=X&episode=1&mode=sub&prefetch=1";
        let args: PlayArgs = serde_urlencoded::from_str(qs).expect("parses");
        assert!(args.prefetch);
    }

    #[test]
    fn play_args_prefetch_zero_string_means_false() {
        let qs = "title=X&episode=1&mode=sub&prefetch=0";
        let args: PlayArgs = serde_urlencoded::from_str(qs).expect("parses");
        assert!(!args.prefetch);
    }

    #[tokio::test]
    async fn a_native_stamp_leaves_the_row_alone_when_a_refresh_answered_first() {
        // The generation is captured before the resolve; the whole
        // provider round-trip sits between it and the write. A user
        // re-ask that answers in that window must win — a stale
        // negative stamped over it disables a show the user was just
        // told about.
        let state = std::sync::Arc::new(state_with_proxy_origin());
        let args = PlayArgs {
            locale: None,
            title: "Race Show".into(),
            episode: "1".into(),
            mode: "sub".into(),
            subtype: None,
            episode_count: None,
            year: None,
            alt_titles: vec![],
            prefetch: false,
            record_later: false,
            kitsu_id: Some("race-1".into()),
            version: None,
            guess_row: None,
            card_row: None,
            guess_id: None,
            shown_id: None,
            caption: None,
        };
        let row = crate::commands::availability::cache_key("race-1", "sub");
        let at_start =
            crate::commands::availability::RowAtStart::read(&state, Some("race-1"), "sub").await;

        // The refresh answers first: bump + a positive write.
        state.availability_refreshes.bump(&row);
        crate::commands::availability::write_cache(
            &state,
            "race-1",
            "sub",
            true,
            Some(crate::provider_set::ProviderSet::TEST_DEFAULT),
        );

        // The stale resolution now tries to stamp a negative.
        stamp_availability_after_native(
            &state,
            &args,
            false,
            None,
            &at_start,
            None,
            &[],
            &[],
            None,
            false,
        )
        .await;

        let cached = crate::commands::availability::batch_cached(
            &state,
            &crate::commands::availability::AvailabilityBatchArgs {
                kitsu_ids: vec!["race-1".into()],
                mode: "sub".into(),
            },
        );
        assert_eq!(
            cached.cached.get("race-1"),
            Some(&true),
            "the refresh's answer must survive the stale stamp"
        );
    }

    #[tokio::test]
    async fn a_native_success_stamp_persists_the_resolved_cap() {
        // The resolve already paid for the provider's episode list;
        // a boolean-only stamp evicts an exact availability row into
        // episode_count: null, so home resume and episode prefetch
        // fall back to Kitsu's announced total for the row's whole
        // TTL and target episodes the provider has not listed.
        let state = std::sync::Arc::new(state_with_proxy_origin());
        let args = PlayArgs {
            locale: None,
            title: "Cap Show".into(),
            episode: "1".into(),
            mode: "sub".into(),
            subtype: None,
            episode_count: None,
            year: None,
            alt_titles: vec![],
            prefetch: false,
            record_later: false,
            kitsu_id: Some("cap-1".into()),
            version: None,
            guess_row: None,
            card_row: None,
            guess_id: None,
            shown_id: None,
            caption: None,
        };
        let at_start =
            crate::commands::availability::RowAtStart::read(&state, Some("cap-1"), "sub").await;
        stamp_availability_after_native(
            &state,
            &args,
            true,
            Some(crate::scraper::provider::ProviderId::TestA),
            &at_start,
            Some(2),
            &[],
            &[],
            None,
            false,
        )
        .await;
        let cached = crate::commands::availability::batch_cached(
            &state,
            &crate::commands::availability::AvailabilityBatchArgs {
                kitsu_ids: vec!["cap-1".into()],
                mode: "sub".into(),
            },
        );
        assert_eq!(cached.cached.get("cap-1"), Some(&true));
        assert_eq!(
            cached.playable_episode_counts.get("cap-1"),
            Some(&2),
            "the resolved cap must survive the stamp"
        );
    }

    #[tokio::test]
    async fn a_dub_success_stamp_keeps_the_provider() {
        // The dub stamp is boolean — no cap — but it still names the
        // provider that played the episode: the row is the affinity
        // the next play starts from, and a dub play through the
        // fallback that wrote it away would send the next episode
        // back to the primary's clean miss.
        let state = std::sync::Arc::new(state_with_proxy_origin());
        let args = PlayArgs {
            locale: None,
            title: "Dub Show".into(),
            episode: "1".into(),
            mode: "dub".into(),
            subtype: None,
            episode_count: None,
            year: None,
            alt_titles: vec![],
            prefetch: false,
            record_later: false,
            kitsu_id: Some("dub-2".into()),
            version: None,
            guess_row: None,
            card_row: None,
            guess_id: None,
            shown_id: None,
            caption: None,
        };
        let at_start =
            crate::commands::availability::RowAtStart::read(&state, Some("dub-2"), "dub").await;
        stamp_availability_after_native(
            &state,
            &args,
            true,
            Some(crate::scraper::provider::ProviderId::Hianime),
            &at_start,
            Some(12),
            &[],
            &[],
            None,
            false,
        )
        .await;
        let key = crate::commands::availability::cache_key("dub-2", "dub");
        let body = crate::cache::meta_cache_get(&state.cache_pool, &key)
            .expect("cache read")
            .expect("row present");
        let row: crate::commands::availability::AvailabilityResponse =
            serde_json::from_str(&body).expect("row parses");
        assert_eq!(
            row.provider,
            Some(crate::scraper::provider::ProviderId::Hianime),
            "the boolean stamp keeps the provider"
        );
        assert_eq!(row.episode_count, None, "and still no dub cap");
        assert_eq!(
            crate::commands::availability::cached_provider(&state, "dub-2", "dub"),
            Some(crate::scraper::provider::ProviderId::Hianime),
            "so the next play starts there"
        );
    }

    #[tokio::test]
    async fn a_dub_success_stamp_keeps_the_cap_out_of_the_row() {
        // picked.episodes is the provider-wide list: a dub resolve
        // only proves the REQUESTED episode has an English embed.
        // Persisting the total-list cap as an exact (kitsu_id, dub)
        // count makes undubbed later episodes look playable for the
        // row's whole TTL. The dub stamp stays boolean-only; the
        // count self-heals via the next mode-aware probe.
        let state = std::sync::Arc::new(state_with_proxy_origin());
        let args = PlayArgs {
            locale: None,
            title: "Dub Show".into(),
            episode: "1".into(),
            mode: "dub".into(),
            subtype: None,
            episode_count: None,
            year: None,
            alt_titles: vec![],
            prefetch: false,
            record_later: false,
            kitsu_id: Some("dub-1".into()),
            version: None,
            guess_row: None,
            card_row: None,
            guess_id: None,
            shown_id: None,
            caption: None,
        };
        let at_start =
            crate::commands::availability::RowAtStart::read(&state, Some("dub-1"), "dub").await;
        stamp_availability_after_native(
            &state,
            &args,
            true,
            Some(crate::scraper::provider::ProviderId::TestA),
            &at_start,
            Some(12),
            &[],
            &[],
            None,
            false,
        )
        .await;
        let cached = crate::commands::availability::batch_cached(
            &state,
            &crate::commands::availability::AvailabilityBatchArgs {
                kitsu_ids: vec!["dub-1".into()],
                mode: "dub".into(),
            },
        );
        assert_eq!(cached.cached.get("dub-1"), Some(&true));
        assert!(
            !cached.playable_episode_counts.contains_key("dub-1"),
            "the provider-wide cap must not become an exact dub count"
        );
    }
}

#[cfg(test)]
#[path = "play_affinity_test.rs"]
mod affinity_tests;
#[cfg(test)]
#[path = "play_after_removal_test.rs"]
mod after_removal_tests;
#[cfg(test)]
#[path = "play_guess_row_test.rs"]
mod guess_row_tests;
#[cfg(test)]
#[path = "play_played_test.rs"]
mod played_tests;
#[cfg(test)]
#[path = "play_record_later_test.rs"]
mod record_later_tests;
#[cfg(test)]
#[path = "play_records_id_test.rs"]
mod records_id_tests;
#[cfg(test)]
#[path = "play_referer_prop_test.rs"]
mod referer_prop_tests;
#[cfg(test)]
#[path = "play_referer_test.rs"]
mod referer_tests;
#[cfg(test)]
#[path = "play_sources_kitsu_prop_test.rs"]
mod sources_kitsu_prop_tests;
