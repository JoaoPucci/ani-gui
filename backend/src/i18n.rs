//! Stable i18n key constants returned by the backend.
//!
//! The backend never returns localized strings — only these keys. The
//! frontend resolves them via Paraglide using the user's chosen locale.
//!
//! Keys are organized by surface:
//!
//! - `error.scraper.*` — a malformed body or a deadline, from
//!   whichever layer hit it. The name says resolution and the grouping
//!   no longer does: both remaining keys are cross-cutting, and a
//!   download reaches each of them.
//! - `error.search.*` — search-specific outcomes
//! - `error.network.*` — HTTP / TLS / connectivity
//! - `error.cache.*` — SQLite + on-disk image cache
//! - `error.config.*` — config file (TOML)
//! - `error.metadata.*` — Kitsu / AniList responses
//! - `error.io.*` — generic filesystem
//! - `error.request.*` — a value the renderer sent that is not one the
//!   route takes
//! - `error.stream.*` — stream proxy + tokens
//! - `error.account.*` — tracker sign-ins

/// Key constants. Keep alphabetized within each block.
pub mod keys {
    // --- error.account.* ---
    /// A tracker refused to renew a sign-in (`AniError::RefreshRejected`).
    pub const ACCOUNT_REFRESH_REJECTED: &str = "error.account.refresh_rejected";
    /// A tracker rejected a request with a 4xx (`AniError::TrackerRejected`).
    pub const ACCOUNT_TRACKER_REJECTED: &str = "error.account.tracker_rejected";

    // --- error.cache.* ---
    /// Generic SQLite failure.
    pub const CACHE_GENERIC: &str = "error.cache.generic";

    // --- error.config.* ---
    /// TOML parse or write failure.
    pub const CONFIG_PARSE: &str = "error.config.parse";

    // --- error.download.* ---
    /// A download needs yt-dlp or ffmpeg to turn the HLS stream into
    /// an MP4, and neither is installed. `download_with_tools` refuses
    /// on this before it resolves anything, so the frontend's install
    /// modal is what the user meets rather than a generic failure a
    /// provider walk got to first. A yt-dlp run that cannot repackage
    /// reaches it by the same test: ffmpeg is tried first, and this is
    /// what is left when there is none.
    ///
    /// The name predates yt-dlp becoming an accepted alternative; the
    /// key is what the frontend keys its modal on, so renaming it is a
    /// frontend change too.
    pub const DOWNLOAD_FFMPEG_MISSING: &str = "error.download.ffmpeg_missing";

    /// A download tool ran and exited non-zero, or exited cleanly having
    /// written nothing, for a reason that is neither a missing tool nor
    /// a deadline: `AniError::Scraper` with `DownloadToolFailure::Exited`.
    pub const DOWNLOAD_TOOL_FAILED: &str = "error.download.tool_failed";
    /// A download tool was found but could not be started: gone since
    /// it was found, not executable, or refused by the OS.
    /// `AniError::Scraper` with `DownloadToolFailure::NotStarted`, so
    /// the dock can tell it from a tool that ran and failed.
    pub const DOWNLOAD_TOOL_SPAWN_FAILED: &str = "error.download.tool_spawn_failed";
    /// A download tool started and the app lost hold of it: its tree
    /// outlived the teardown, its output could not be attached, or the
    /// wait on it failed. `AniError::Scraper` with
    /// `DownloadToolFailure::Lost`, so the dock does not blame the
    /// download folder for it.
    pub const DOWNLOAD_TOOL_LOST: &str = "error.download.tool_lost";
    /// A download's transfer ran past its ceiling, after the stream
    /// had resolved: `AniError::TransferTimeout`. Its own key so the
    /// dock does not say a download was cut off when the provider
    /// never answered, which is [`SCRAPER_TIMEOUT`].
    pub const DOWNLOAD_TRANSFER_TIMEOUT: &str = "error.download.transfer_timeout";

    // --- error.io.* ---
    /// Generic filesystem error.
    pub const IO_GENERIC: &str = "error.io.generic";

    // --- error.metadata.* ---
    /// An account request the backend could not carry out
    /// (`AniError::Metadata`; see its variant for what raises it).
    pub const METADATA_SOURCE: &str = "error.metadata.source";

    // --- error.network.* ---
    /// A host's name did not resolve (`AniError::DnsFailed`). The copy
    /// names the host and points to the DNS or VPN settings.
    pub const NETWORK_DNS_FAILED: &str = "error.network.dns_failed";
    /// Could not reach the upstream host.
    pub const NETWORK_UNREACHABLE: &str = "error.network.unreachable";
    /// Upstream returned a non-success HTTP status.
    pub const NETWORK_UPSTREAM: &str = "error.network.upstream";

    // --- error.request.* ---
    /// The renderer named a Kitsu id that is not one — not digits once
    /// trimmed. `AniError::InvalidKitsuId` maps here.
    pub const REQUEST_INVALID_KITSU_ID: &str = "error.request.invalid_kitsu_id";
    /// The renderer asked for a search page off a page boundary or past
    /// the deepest one. `AniError::InvalidSearchOffset` maps here.
    pub const REQUEST_INVALID_SEARCH_OFFSET: &str = "error.request.invalid_search_offset";
    /// A request body that is not the shape its route takes.
    /// `AniError::InvalidRequestBody` maps here.
    pub const REQUEST_INVALID_BODY: &str = "error.request.invalid_body";

    // --- error.scraper.* ---
    /// Something the app read did not have the shape it expected.
    /// `AniError::ParseFailed` maps here from the metadata clients,
    /// the provider parsers, the proxy's manifest rewriter and session
    /// URL parsing.
    pub const SCRAPER_PARSE_FAILED: &str = "error.scraper.parse_failed";
    /// A deadline elapsed while talking to a provider.
    /// `AniError::Timeout` maps here from a bounded resolve, an
    /// availability probe and a fetch past its deadline. A download's
    /// transfer past its ceiling has its own key,
    /// [`DOWNLOAD_TRANSFER_TIMEOUT`].
    pub const SCRAPER_TIMEOUT: &str = "error.scraper.timeout";

    // --- error.play.* ---
    /// The show was found and the episode was not, or has no stream
    /// in the requested mode.
    pub const PLAY_EPISODE_UNAVAILABLE: &str = "error.play.episode_unavailable";
    /// Nothing served the episode, and a source that might have could
    /// not be asked, did not answer, or answered nothing that settles
    /// it (`AniError::NotPlayableNow`).
    pub const PLAY_NOT_PLAYABLE_NOW: &str = "error.play.not_playable_now";
    /// A watch asked for a play the backend has no record of
    /// (`AniError::PlayNotOnRecord`).
    pub const PLAY_NOT_ON_RECORD: &str = "error.play.not_on_record";
    /// Every file served for a dub of the episode held the original
    /// audio, and no source served a dub (`AniError::NoDub`).
    pub const PLAY_NO_DUB: &str = "error.play.no_dub";
    /// The show was found and its stream server did not serve the
    /// episode — did not answer, timed out, or served nothing the
    /// client could play (`AniError::StreamServerFailed`). The copy
    /// names the source's video server; the chain's first step, the
    /// provider's own listing of the episode's servers, is reported
    /// under the same sentence, the stage in the log saying which.
    pub const PLAY_STREAM_SERVER_FAILED: &str = "error.play.stream_server_failed";

    // --- error.settings.* ---
    /// A settings save would switch off every video source this build
    /// can use (`AniError::SourcesAllOff`).
    pub const SETTINGS_SOURCES_ALL_OFF: &str = "error.settings.sources_all_off";

    // --- error.search.* ---
    /// The streaming source has no match for the title
    /// (`AniError::NoResults`).
    pub const SEARCH_NO_RESULTS: &str = "error.search.no_results";

    // --- error.stream.* ---
    /// A token or secret missing, expired or forged — a stream
    /// session's or an account's (`AniError::InvalidToken`; see its
    /// variant for what raises it).
    pub const STREAM_INVALID_TOKEN: &str = "error.stream.invalid_token";
}

#[cfg(test)]
mod tests {
    use super::keys::*;

    /// Every constant in this module must be a non-empty string of the form
    /// `error.<scope>.<name>`. A regression here means an i18n key broke
    /// silently — the frontend would look up a missing key and fall through.
    #[test]
    fn every_key_is_well_formed() {
        let all = [
            CACHE_GENERIC,
            CONFIG_PARSE,
            DOWNLOAD_FFMPEG_MISSING,
            DOWNLOAD_TOOL_FAILED,
            DOWNLOAD_TOOL_SPAWN_FAILED,
            DOWNLOAD_TOOL_LOST,
            DOWNLOAD_TRANSFER_TIMEOUT,
            IO_GENERIC,
            METADATA_SOURCE,
            NETWORK_DNS_FAILED,
            NETWORK_UNREACHABLE,
            NETWORK_UPSTREAM,
            PLAY_EPISODE_UNAVAILABLE,
            PLAY_NOT_PLAYABLE_NOW,
            PLAY_NOT_ON_RECORD,
            PLAY_NO_DUB,
            PLAY_STREAM_SERVER_FAILED,
            REQUEST_INVALID_KITSU_ID,
            REQUEST_INVALID_SEARCH_OFFSET,
            REQUEST_INVALID_BODY,
            SCRAPER_PARSE_FAILED,
            SCRAPER_TIMEOUT,
            SEARCH_NO_RESULTS,
            SETTINGS_SOURCES_ALL_OFF,
            STREAM_INVALID_TOKEN,
        ];
        for k in all {
            assert!(
                k.starts_with("error."),
                "i18n key '{k}' must start with 'error.'"
            );
            let parts: Vec<_> = k.split('.').collect();
            assert!(
                parts.len() >= 3,
                "i18n key '{k}' should have at least 3 segments"
            );
            assert!(
                parts.iter().all(|p| !p.is_empty()),
                "no empty segments in '{k}'"
            );
        }
    }
}
