//! `AniError` — the single error type that crosses every command and
//! HTTP API boundary.
//!
//! Every variant maps to a stable i18n key returned to the frontend.
//! Localized strings are resolved by the frontend (Paraglide), never by the
//! backend. [`crate::i18n`] holds the key constants; `backend/error-keys.json`
//! publishes the key of every variant for the renderer's catalogues, and
//! `error_test.rs` holds that file to the variant list in
//! `error_variants_test.rs`.

use serde::Serialize;
use thiserror::Error;

/// Result alias for backend operations.
pub type Result<T, E = AniError> = std::result::Result<T, E>;

/// Any failure that may occur in the backend. A variant serializes with
/// a `kind` discriminator and its fields; the error envelope every HTTP
/// error and SSE error event carries (`api::ani_error_payload`) adds
/// its stable i18n `key` ([`AniError::key`]), so the UI can localize
/// without parsing the message.
#[derive(Debug, Clone, Error, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AniError {
    /// A download tool failed: yt-dlp or ffmpeg exited non-zero or
    /// exited cleanly having written nothing, was found but could not
    /// be started, or got out of the app's hold once running. The only
    /// thing that raises this is `spawn_download_tool`, in ways that
    /// are not a missing tool and not a timeout — but for a tool cut at
    /// its deadline that then will not go away, which is
    /// [`DownloadToolFailure::Lost`] and not [`Self::TransferTimeout`].
    /// Provider resolution has its own variants and constructs none of
    /// these. The name is older than that narrowing.
    #[error("scraper error")]
    Scraper {
        /// Which way the tool failed; each has its own key. Not
        /// serialized: the envelope's `key` already says which.
        #[serde(skip)]
        failure: DownloadToolFailure,
    },

    /// A deadline elapsed while talking to a provider: a bounded
    /// resolve, an availability probe, a fetch past its own deadline.
    /// A download's transfer running past its ceiling is
    /// [`Self::TransferTimeout`] instead.
    #[error("deadline exceeded")]
    Timeout,

    /// A download's transfer ran past its ceiling: the download tool
    /// still running or not yet runnable, or the download still waiting
    /// for the lane or for another download of the same file, when the
    /// deadline it was given passed. Raised only after the stream resolved, so the
    /// renderer can tell a cut-off download from a provider that never
    /// answered ([`Self::Timeout`]). A tool cut at the deadline that
    /// then will not go away is [`Self::Scraper`] with
    /// [`DownloadToolFailure::Lost`] instead.
    #[error("transfer deadline exceeded")]
    TransferTimeout,

    /// The streaming source has no match for the title: raised while
    /// resolving a play or a download, not by the catalogue search.
    #[error("no results")]
    NoResults,

    /// The pick's verdict on a pool it rejected on how its hits are
    /// named: the entry's titles refused a hit the count accepted, or
    /// without a count refused every hit, or nothing but a hit's count
    /// vouched for it. An inference, never the catalogue's clean miss.
    /// The walks answer it as the answered dead end they move on from,
    /// [`Self::NoResults`] with `clean_miss` false, and say on the
    /// verdict that it was a refusal by name; it never leaves them, so
    /// it shares the miss's key and status.
    #[error("refused by name")]
    RefusedByName,

    /// The show was found and the episode was not — not listed, or
    /// with no stream in the requested mode. The episode's verdict,
    /// distinct from a title the catalogue lacks, so the page can
    /// say which; an answer, like the miss, never a block.
    #[error("episode unavailable")]
    EpisodeUnavailable,

    /// A play's watch was asked to be recorded and the backend has no
    /// record of the play to take it from: no resolution row under the
    /// play's key — the cache cleared or the row evicted since the
    /// resolve, a resolve whose row could not be kept, a removal of the
    /// show from history since the play began (which takes its rows),
    /// or a mark naming another key than the play was kept under.
    /// Nothing was recorded. Asking again finds no row either: only a
    /// new resolve of the episode keeps one. Distinct from a history
    /// write that failed ([`Self::Io`]), which may land when asked
    /// again. A row that names no show is this too when no card
    /// asked the play: nothing says which show was played.
    #[error("play not on record")]
    PlayNotOnRecord,

    /// Nothing served the episode, and a source that might have did
    /// not answer, answered nothing that settles it, or could not be
    /// asked: the episode cannot be played right now, which says
    /// nothing of whether it exists. The video sources' verdict for a
    /// play no source served ([`crate::offer::run`]). Distinct from
    /// [`Self::EpisodeUnavailable`], every source asked saying it does
    /// not have the episode.
    #[error("episode not playable right now")]
    NotPlayableNow,

    /// A settings save would switch off every video source this build
    /// can use. Refused, and nothing written: some source stays on
    /// (`crate::sources::listed`). Asking again gets the same answer.
    #[error("a video source stays on")]
    SourcesAllOff,

    /// Every file served for a dub of the episode was found to hold
    /// none, and no other source served a dub: the episode has no dub.
    /// The video sources' verdict for a dub play
    /// ([`crate::sources::dub`]). Distinct from
    /// [`Self::EpisodeUnavailable`]: a source did serve something, in
    /// the original audio.
    #[error("no dub for this episode")]
    NoDub {
        /// Whether the play saw a source serve the episode's sub: a
        /// file served as the dub was that source's own sub. `false`
        /// says the sub was not seen, not that it is missing.
        sub_served: bool,
    },

    /// The show was found and its stream server did not serve the
    /// episode: a host the episode's chain asked — the provider's own
    /// listing of the episode's servers, a server's embed host, the
    /// playlist's CDN — did not answer, timed out, or answered a
    /// page, payload or playlist the client could not play. The
    /// chain's verdict for every failure that is not an answer. A
    /// transport failure there is not the user's connection, which
    /// the searches before it got through on, and a parse failure
    /// there is not the app failing to read the provider, which it
    /// read all the way to that host — so neither surfaces under its
    /// own name from the chain. It therefore also covers the client
    /// no longer reading a host — the site having changed shape under
    /// it — which from the chain is told from a host serving nothing
    /// only by the cause the log carries; the copy's advice, later or
    /// another episode, is the best the renderer can give for either.
    /// Distinct from [`Self::EpisodeUnavailable`], a host answering
    /// that the episode is not there. Transient to every walk — the
    /// next alias or provider may serve — and distress to the breaker,
    /// like the failures it stands for.
    ///
    /// Both fields are for the log: the renderer shows one sentence
    /// whatever they say, and never the host.
    #[error("stream server failed: stage={stage} host={}", .host.as_deref().unwrap_or("unnamed"))]
    StreamServerFailed {
        /// Where in the chain the host failed: `servers` (the
        /// provider's listing of the episode's servers), `embed` (a
        /// server's player page and what that page has the client ask
        /// its host for), `playlist` (the master or the rendition on
        /// the CDN), or `stream` when the provider named no stage and
        /// the episode step named the chain as a whole.
        stage: &'static str,
        /// The host asked at that stage, when the provider named it.
        host: Option<String>,
    },

    /// An upstream is refusing this client for a while. Two ways in:
    /// the streaming provider answering HTTP 200 with an in-band "Too
    /// many requests" payload — an application-level rate limit the
    /// status line says nothing about — and a tracker (AniList, MAL)
    /// answering HTTP 429 (`meta::rate_limit`). The streaming
    /// provider's own HTTP 429 stays [`AniError::Upstream`]; the
    /// scraper gate reads both as the same pause.
    #[error("rate limited by upstream")]
    RateLimited {
        /// Seconds the upstream asked us to wait — "please try again
        /// in N seconds", or a numeric `Retry-After`; `None` when it
        /// carried no parseable number.
        retry_after_secs: Option<u64>,
        /// The tracker that refused, when a tracker did: `"anilist"` or
        /// `"mal"`. A write to one tracker can be refused by another —
        /// a MyAnimeList write whose episode map AniList would not
        /// answer — and the notice the user sees names the one that
        /// refused. Left out of the error's fields when `None`.
        #[serde(skip_serializing_if = "Option::is_none")]
        refused_by: Option<&'static str>,
    },

    /// Something did not have the shape the code required. Mostly
    /// upstream bodies — Kitsu, AniList, MAL, the provider's HTML and
    /// JSON, the proxy's manifests — but also input the app validates
    /// on its own, like a session's upstream URL.
    /// The shared parse-or-validate variant, not a provider one.
    #[error("parse failed: {detail}")]
    ParseFailed {
        /// Free-text detail for logs only — not surfaced to the user.
        detail: String,
    },

    /// A download has no tool to run: neither yt-dlp nor ffmpeg is on
    /// PATH or in the bundled-bin directory. Raised on the way in,
    /// before any provider request, so the frontend's install modal is
    /// what the user meets rather than a network error from a walk
    /// that could not have been used.
    ///
    /// The other way in is a yt-dlp run reporting it could not
    /// repackage. With an ffmpeg to retry through, that is not this
    /// error; without one it is, and the run ends here after the
    /// scratch guard removes what the warning condemned. The output
    /// is not examined, because it no longer needs to be: the tool
    /// wrote to this run's own uuid-named scratch, never to the
    /// user's file, so everything under that prefix is this run's to
    /// discard and nothing else is touched.
    ///
    /// The name predates yt-dlp becoming an accepted alternative. It
    /// is the key the frontend renders its modal on, so renaming it is
    /// a frontend change too.
    #[error("ffmpeg required for downloads")]
    FfmpegMissing,

    /// An upstream HTTP request returned a non-success status.
    #[error("upstream {status}")]
    Upstream {
        /// HTTP status code from the upstream server.
        status: u16,
    },

    /// A tracker (MyAnimeList, AniList) answered a request with a 4xx
    /// other than a rate limit (429, [`Self::RateLimited`]), a request
    /// timeout (408) or too early (425) — the tracker not taking the
    /// request this time, which stays [`Self::Upstream`] like its 5xx —
    /// or, on its authenticated API, a refused bearer (401, or AniList's
    /// 400 `Invalid token`: [`Self::InvalidToken`]; a token endpoint's 401 is a rejection like
    /// its other 4xx, which the refresh grant reads as
    /// [`Self::RefreshRejected`]): it rejected the request, or — 404/410 —
    /// does not have what was asked for. An answer, not the tracker
    /// failing, so it is not a 5xx and the renderer does not retry it.
    #[error("tracker rejected the request ({status})")]
    TrackerRejected {
        /// HTTP status code the tracker answered with.
        status: u16,
    },

    /// A network-layer failure (connection refused, TLS). A host whose
    /// name did not resolve is [`Self::DnsFailed`] where the transport
    /// can tell it apart.
    #[error("network error")]
    Network,

    /// A host's name did not resolve: the lookup found no such name,
    /// or got no answer. Told apart from [`Self::Network`] on both
    /// transports a stream's hosts are reached through
    /// ([`crate::scraper::dns_failure`]). To every walk it is the same
    /// unreachable provider [`Self::Network`] is, and it moves on from
    /// it; it has a key of its own so the renderer can name the host
    /// and point the user to their DNS or VPN settings, which is what
    /// answers a lookup a resolver or filter refused, where a dropped
    /// connection would send them to check a connection that works.
    #[error("dns lookup failed: {host}")]
    DnsFailed {
        /// The host whose name did not resolve, as the transport named
        /// it. Surfaced verbatim in the localized message via the
        /// `{host}` placeholder.
        host: String,
    },

    /// The scraper gate refused the request (breaker open, background
    /// priority). The gate's own answer, not the provider's: outcome
    /// recording skips it entirely — recording it as failure would
    /// let background warmups keep extending the open breaker's
    /// cooldown without a single provider request. Callers surface it
    /// like a transient network failure.
    #[error("scraper gate refused")]
    GateRefused,

    /// External-player program couldn't be spawned (not found where
    /// it is installed, or the path doesn't point at an executable).
    /// The `binary` field carries the program that was tried, a found
    /// full path included, so the UI can name it in the error toast.
    #[error("player spawn failed: {binary}")]
    PlayerSpawnFailed {
        /// The program that was tried (e.g. `"vlc"`, `"/usr/bin/mpv"`):
        /// the configured command, or the type's standard program (where
        /// it was found installed) when the command is blank or only its
        /// name. Blank for a blank Custom command, which
        /// the UI answers with "set a program in Settings". Surfaced
        /// verbatim in the localized error message via the `{binary}`
        /// placeholder.
        binary: String,
    },

    /// Syncplay binary couldn't be spawned. Distinct from
    /// `PlayerSpawnFailed` because the recovery action is different:
    /// the frontend's ErrorOverlay links the user to syncplay.pl
    /// (Syncplay is a separate install) rather than telling them to
    /// fix their external-player setting.
    #[error("syncplay spawn failed: {binary}")]
    SyncplaySpawnFailed {
        /// The Syncplay binary path the user configured (default
        /// `"syncplay"` on Linux/Win, the macOS .app inner path on
        /// macOS). Surfaced verbatim via the localized message's
        /// `{binary}` placeholder.
        binary: String,
    },

    /// Cache (SQLite) operation failed.
    #[error("cache error")]
    Cache,

    /// Filesystem I/O failure.
    #[error("io error")]
    Io,

    /// Configuration file (TOML) parse or write failure.
    #[error("config error")]
    Config,

    /// An account request the backend could not carry out: an unknown
    /// or unconfigured list provider, a PKCE request it cannot convert,
    /// AniList's absent refresh flow or a delete it reported as not
    /// done, a Watch Later bridge asking for too many ids. The name is
    /// older than that use; malformed bodies are `ParseFailed`.
    #[error("metadata source")]
    Metadata,

    /// Request supplied a PKCE configuration the provider doesn't accept
    /// (today: MAL rejects `S256`). Distinct from `Metadata` so the
    /// route handler can return 400 instead of 500 — the client / renderer
    /// sent the bad value, not the server.
    #[error("unsupported pkce method for this provider")]
    UnsupportedPkce,

    /// The renderer named a Kitsu id that is not one: anything but
    /// ASCII digits once surrounding whitespace is trimmed. Refused
    /// at the route boundary ([`crate::kitsu_id`]) before the value
    /// reaches a cache key, a row, or an outbound URL. 400, like
    /// [`Self::UnsupportedPkce`]: the caller sent the bad value.
    #[error("invalid kitsu id")]
    InvalidKitsuId,

    /// The renderer asked for a search page that is not one: an offset
    /// off a page boundary or past the deepest page a search walks to.
    /// 400, like [`Self::InvalidKitsuId`]: the caller sent the bad value.
    #[error("invalid search offset")]
    InvalidSearchOffset,

    /// A request body that is not the shape its route takes: not JSON,
    /// or missing a field it requires, other than the fields with a key
    /// of their own (a search page's offset answers
    /// [`Self::InvalidSearchOffset`]). 400: the caller sent it. Routes
    /// that read their body themselves answer this instead of the
    /// framework's plain-text rejection, so the renderer gets the same
    /// keyed envelope as for every other error.
    #[error("invalid request body")]
    InvalidRequestBody,

    /// A token or secret the request carried is missing, expired or
    /// forged: a stream session's token at the proxy, an account's
    /// bearer at the account routes, AniList or MAL answering 401 (or
    /// AniList its 400 `Invalid token`), the
    /// internal secret the Watch Later bridge checks. The `stream` in
    /// its key is older than the account uses.
    #[error("invalid stream token")]
    InvalidToken,

    /// A tracker refused to renew a sign-in: MAL's token endpoint
    /// answering the refresh grant with a 400 or 401. The request was
    /// refused, not lost, so sending it again is refused again and
    /// only a new sign-in restores the account. Distinct from
    /// [`Self::Upstream`], which the same endpoint's 5xx stays, so the
    /// renderer can say "reconnect" only when that is what happened.
    #[error("refresh token refused")]
    RefreshRejected,
}

/// How a download tool failed, for [`AniError::Scraper`]. A closed set,
/// so the keys the backend can answer with are too: each value has one
/// key, chosen in [`AniError::key`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DownloadToolFailure {
    /// The tool ran and exited non-zero, or exited cleanly having
    /// written nothing: either way it stopped before the file was
    /// finished.
    Exited,
    /// The tool was found but could not be started: gone since it was
    /// found, not executable, or refused by the OS.
    NotStarted,
    /// The tool started and the app lost hold of it: its process tree
    /// would not go away after it was taken down, its output could not
    /// be attached, or waiting on it failed. Nothing about the download
    /// folder is at fault, so it is not [`AniError::Io`].
    Lost,
}

impl AniError {
    /// Stable i18n key used by the frontend to look up a localized message.
    /// Variants without their own key fall back to a top-level key by
    /// variant name.
    #[must_use]
    pub fn key(&self) -> &'static str {
        match self {
            Self::Scraper {
                failure: DownloadToolFailure::Exited,
            } => crate::i18n::keys::DOWNLOAD_TOOL_FAILED,
            Self::Scraper {
                failure: DownloadToolFailure::NotStarted,
            } => crate::i18n::keys::DOWNLOAD_TOOL_SPAWN_FAILED,
            Self::Scraper {
                failure: DownloadToolFailure::Lost,
            } => crate::i18n::keys::DOWNLOAD_TOOL_LOST,
            Self::Timeout => crate::i18n::keys::SCRAPER_TIMEOUT,
            Self::TransferTimeout => crate::i18n::keys::DOWNLOAD_TRANSFER_TIMEOUT,
            Self::NoResults | Self::RefusedByName => "error.search.no_results",
            Self::EpisodeUnavailable => crate::i18n::keys::PLAY_EPISODE_UNAVAILABLE,
            Self::NotPlayableNow => crate::i18n::keys::PLAY_NOT_PLAYABLE_NOW,
            Self::PlayNotOnRecord => crate::i18n::keys::PLAY_NOT_ON_RECORD,
            Self::SourcesAllOff => crate::i18n::keys::SETTINGS_SOURCES_ALL_OFF,
            Self::NoDub { .. } => crate::i18n::keys::PLAY_NO_DUB,
            Self::StreamServerFailed { .. } => crate::i18n::keys::PLAY_STREAM_SERVER_FAILED,
            Self::ParseFailed { .. } => "error.scraper.parse_failed",
            Self::FfmpegMissing => crate::i18n::keys::DOWNLOAD_FFMPEG_MISSING,
            Self::PlayerSpawnFailed { .. } => "error.player.spawn_failed",
            Self::SyncplaySpawnFailed { .. } => "error.syncplay.spawn_failed",
            Self::Upstream { .. } => "error.network.upstream",
            Self::TrackerRejected { .. } => crate::i18n::keys::ACCOUNT_TRACKER_REJECTED,
            Self::RateLimited { .. } => "error.network.rate_limited",
            Self::Network => "error.network.unreachable",
            Self::DnsFailed { .. } => crate::i18n::keys::NETWORK_DNS_FAILED,
            // The user-facing story is the same transient
            // couldn't-reach; the variant exists for outcome
            // recording, not for copy.
            Self::GateRefused => "error.network.unreachable",
            Self::Cache => "error.cache.generic",
            Self::Io => "error.io.generic",
            Self::Config => "error.config.parse",
            Self::Metadata => "error.metadata.source",
            Self::UnsupportedPkce => "error.account.unsupported_pkce",
            Self::RefreshRejected => crate::i18n::keys::ACCOUNT_REFRESH_REJECTED,
            Self::InvalidKitsuId => crate::i18n::keys::REQUEST_INVALID_KITSU_ID,
            Self::InvalidSearchOffset => crate::i18n::keys::REQUEST_INVALID_SEARCH_OFFSET,
            Self::InvalidRequestBody => crate::i18n::keys::REQUEST_INVALID_BODY,
            Self::InvalidToken => "error.stream.invalid_token",
        }
    }

    /// Whether this error is the provider blocking THIS CLIENT rather
    /// than answering about one resource: a rate limit, or a
    /// refusal-shaped upstream status (403 interstitial, 429, 5xx).
    /// Probe loops stop on these — one block turns every further
    /// request into hole-deepening — while not-found-shaped statuses
    /// and transport failures speak only about the single request.
    #[must_use]
    pub fn is_provider_block(&self) -> bool {
        match self {
            Self::RateLimited { .. } => true,
            Self::Upstream { status } => *status == 403 || *status == 429 || *status >= 500,
            _ => false,
        }
    }

    /// Whether this error is the upstream answering that the resource
    /// asked for is absent — a 404 or 410 — as opposed to refusing
    /// this client ([`Self::is_provider_block`]) or rejecting this
    /// request, which a 400 or 401 does. A tracker's 404/410
    /// ([`Self::TrackerRejected`]) is absence too. Only absence is an answer
    /// about the one thing asked for; the episode step reads it as
    /// the episode's own verdict, and nothing else as one.
    #[must_use]
    pub fn is_not_found_shaped(&self) -> bool {
        matches!(
            self,
            Self::Upstream { status } | Self::TrackerRejected { status }
                if *status == 404 || *status == 410
        )
    }

    /// The error for a tracker's non-success `status` once its rate limit
    /// (429) — and, on the authenticated API, its refused bearer (401, or
    /// AniList's 400 `Invalid token`) —
    /// are read: a 4xx is the tracker's rejection
    /// ([`Self::TrackerRejected`]), unless it says the tracker did not
    /// take the request this time (`is_transient_4xx`); that, and
    /// anything else, is the upstream failing ([`Self::Upstream`]),
    /// which the renderer asks again.
    #[must_use]
    pub fn from_tracker_status(status: u16) -> Self {
        if (400..500).contains(&status) && !is_transient_4xx(status) {
            Self::TrackerRejected { status }
        } else {
            Self::Upstream { status }
        }
    }

    /// `result` with the upstream's answer that the thing asked for is
    /// absent ([`Self::is_not_found_shaped`]) read as `Ok(None)`; any
    /// other answer as `Ok(Some(_))`, and any other error as it came.
    /// For a request about one tracker entry, where the tracker no
    /// longer having it is an answer about the entry, not a failure.
    ///
    /// # Errors
    /// Every error of `result` that is not absence.
    pub fn unless_absent<T>(result: Result<T>) -> Result<Option<T>> {
        match result {
            Ok(value) => Ok(Some(value)),
            Err(err) if err.is_not_found_shaped() => Ok(None),
            Err(err) => Err(err),
        }
    }

    /// HTTP status code the route layer surfaces for this variant.
    /// Lives here (next to the variant declarations) instead of on the
    /// `IntoResponse` impl in `api/mod.rs` because that file is already
    /// the largest match in the codebase — every new variant otherwise
    /// nudges its CRAP score, even when the variant has nothing to do
    /// with API routing.
    #[must_use]
    pub fn http_status_code(&self) -> u16 {
        match self {
            Self::NoResults
            | Self::RefusedByName
            | Self::EpisodeUnavailable
            | Self::NoDub { .. }
            // The play the watch is for is not known.
            | Self::PlayNotOnRecord => 404,
            // A state that passes: asked again later, it may serve.
            Self::NotPlayableNow => 503,
            // The save conflicts with the rule that some source stays
            // on.
            Self::SourcesAllOff => 409,
            Self::InvalidToken | Self::RefreshRejected => 401,
            // A rate-limit passes through verbatim so the frontend can tell it
            // apart from a generic bad gateway and tell the user to retry.
            Self::Upstream { status: 429 } => 429,
            Self::RateLimited { .. } => 429,
            // The stream server is the gateway's upstream too: it was
            // asked and did not serve.
            Self::Upstream { .. } | Self::StreamServerFailed { .. } => 502,
            // The tracker answered: the request cannot be carried out,
            // and asking again gets the same answer.
            Self::TrackerRejected { .. } => 422,
            Self::Network | Self::DnsFailed { .. } => 503,
            Self::GateRefused => 503,
            Self::Timeout | Self::TransferTimeout => 504,
            Self::UnsupportedPkce
            | Self::InvalidKitsuId
            | Self::InvalidSearchOffset
            | Self::InvalidRequestBody => 400,
            Self::ParseFailed { .. }
            | Self::FfmpegMissing
            | Self::PlayerSpawnFailed { .. }
            | Self::SyncplaySpawnFailed { .. }
            | Self::Cache
            | Self::Io
            | Self::Config
            | Self::Metadata
            | Self::Scraper { .. } => 500,
        }
    }
}

/// The 4xx statuses that say the upstream did not take the request this
/// time rather than answer it: a request timeout (408), too early (425)
/// and a rate limit (429). Asking again can be answered.
pub(crate) fn is_transient_4xx(status: u16) -> bool {
    matches!(status, 408 | 425 | 429)
}

impl From<reqwest::Error> for AniError {
    fn from(_: reqwest::Error) -> Self {
        AniError::Network
    }
}

impl From<rusqlite::Error> for AniError {
    fn from(_: rusqlite::Error) -> Self {
        AniError::Cache
    }
}

impl From<std::io::Error> for AniError {
    fn from(_: std::io::Error) -> Self {
        AniError::Io
    }
}

impl From<serde_json::Error> for AniError {
    fn from(e: serde_json::Error) -> Self {
        AniError::ParseFailed {
            detail: e.to_string(),
        }
    }
}

impl From<toml::de::Error> for AniError {
    fn from(_: toml::de::Error) -> Self {
        AniError::Config
    }
}

#[cfg(test)]
#[path = "error_test.rs"]
mod tests;

#[cfg(test)]
#[path = "error_variants_test.rs"]
pub(crate) mod variants;
