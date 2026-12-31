//! `create_session_with_kind` — hands the backend a resolved upstream
//! HLS URL (with referer) and gets back the proxy URL hls.js /
//! `<video>` should fetch.
//!
//! The URL comes from the resolver: the play path walks the provider
//! and hands the master playlist here. The contract predates that — it
//! was written against a paste field — and is unchanged by it, which is
//! the point of taking a URL rather than a show.
//!
//! It is reached only through a play — a fresh resolve, or the replay
//! of a cached one. No route takes a URL from a caller and opens a
//! session on it.

use serde::Serialize;
use url::Url;

use crate::app::AppState;
use crate::error::{AniError, Result};
use crate::proxy::{MediaKind, SessionSubtitle, StreamSession};
use crate::scraper::provider::SubtitleTrack;

/// What the play path builds for a resolved stream, fresh or replayed.
#[derive(Debug, Clone)]
pub struct CreateSessionArgs {
    /// Upstream master playlist (or single media playlist) URL.
    pub upstream_url: String,
    /// `Referer:` header the upstream CDN expects (empty string if none).
    pub referer: String,
    /// Sidecar subtitle tracks the resolve listed beside the stream —
    /// the resolver's to name, since the proxy fetches a session's
    /// tracks on the caller's behalf.
    pub subtitles: Vec<SubtitleTrack>,
    /// The audio the play's mode asks for, which the session's master
    /// starts on ([`StreamSession::audio`]).
    pub audio: Option<crate::scraper::audio_track::Wanted>,
    /// Where the stream came from, when the play can say
    /// ([`StreamSession::origin`]).
    pub origin: Option<crate::scraper::play_origin::PlayOrigin>,
}

/// What the frontend gets back: a session id, the proxy URL the
/// `<video>` element / hls.js feeds directly, and the kind so the
/// renderer knows which player to mount.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CreateSessionResponse {
    /// Stringified UUID — used by the frontend if it needs to reference the
    /// session later (cancel, refresh).
    pub session_id: String,
    /// Full proxy URL the player should fetch. For HLS sessions this
    /// points at `…/s/<uuid>/master.m3u8`; for MP4 sessions at
    /// `…/s/<uuid>/file.mp4`. The frontend never has to compose the
    /// path itself.
    pub media_url: String,
    /// What kind of media the URL serves — drives hls.js vs `<video src>`
    /// on the renderer. Wire form is "hls" / "mp4" (lowercase).
    pub media_kind: MediaKind,
    /// `true` when the play resolution came from the long-term cache
    /// (no fresh resolve). The renderer uses this to decide
    /// whether to silently evict + retry on a player error: a cache
    /// hit can be evicted and re-resolved, while a fresh-fetch failure
    /// already exhausted the resolve path and the user should see a
    /// real error. Defaults to false on construction; the play layer
    /// flips it when serving cached.
    #[serde(default)]
    pub cache_hit: bool,
    /// Sidecar subtitle tracks, each behind the proxy. Empty when the
    /// resolve listed none.
    #[serde(default)]
    pub subtitles: Vec<SessionSubtitle>,
    /// The played show's versions, when its pick has several ("Versions
    /// of one pick" in `docs/title-resolution.md`); absent otherwise.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub versions: Vec<crate::commands::play_native_versions::VersionInfo>,
    /// The version that played, when there are several.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<crate::commands::play_native_versions::VersionKind>,
    /// The app's own number for the episode the play resolved to —
    /// the request, unless the request named the row by a tag it no
    /// longer carries ("24.5" for the recap that is "12.5" now). The
    /// session plays this episode, and the player numbers it so.
    /// Absent where the play layer does not know it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode: Option<String>,
    /// The number an earlier version gave the same episode, when it
    /// gave another: what a position kept from then is keyed by.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub former_episode: Option<String>,
    /// Whether [`Self::episode`] is a row past Kitsu's count whose
    /// reading could not be read: an appended extra or a whole episode,
    /// unknown which. The renderer writes no tracker progress for it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub episode_unverified: bool,
    /// Whether a play asked from a guessed Continue card
    /// ([`crate::commands::play::PlayArgs::guess_row`]) landed on that
    /// card's own listing ([`crate::scraper::provider::same_listing`]).
    /// The renderer then records the watch under the guessed Kitsu id
    /// and writes it to the trackers, as a play from the show's page
    /// would. False for every other play.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub own_listing: bool,
    /// Whether a play a card no guess opened asked for
    /// ([`crate::commands::play::PlayArgs::card_row`]) keeps the other
    /// show the card's line records ([`crate::commands::guess_guard::line_kept`]):
    /// it records nothing there, and the renderer writes no tracker for
    /// it. False for every other play.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub line_kept: bool,
    /// Whether the dub self-check may check this play, an unchecked dub
    /// from a trusted source that no watched play has counted: it is
    /// counted once its player is served, and the page asks what the
    /// check found by the session (`/api/play/dub-check`,
    /// [`crate::commands::play_sources_dub_check`]), which tells
    /// nothing unless the sampler takes it or its source has come under
    /// the full check since the play was answered. False for every other
    /// play, and for every play with the video sources switched off.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dub_check: bool,
    /// Where the quiet settle of a guessed Continue card's play stands
    /// in the video sources ([`crate::sources::registry::guess`]).
    /// `None` for every other play, and for every play with the switch
    /// off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guess_settle: Option<crate::sources::registry::guess::GuessSettle>,
}

/// The proxy URL a session's media is fetched at. The path segment
/// matches the media kind — the proxy router has a separate handler
/// for each, so picking the wrong one would 415. The renderer composes
/// the same URL from a session id it carries in a page's address
/// (`frontend/src/lib/play/media-url.ts`); `backend/wire-contract.json`
/// publishes this one's answers for its test to hold it to.
#[must_use]
pub fn media_url(origin_base: &str, session: &str, kind: MediaKind) -> String {
    let path = match kind {
        MediaKind::Hls => "master.m3u8",
        MediaKind::Mp4 => "file.mp4",
    };
    format!("{origin_base}/s/{session}/{path}")
}

/// Validate the inputs and register a new [`StreamSession`] of `kind`
/// in [`AppState::sessions`]. The kind is the caller's, never read off
/// the URL: a resolve's master is HLS because its body opened as a
/// playlist, and a replay takes the kind its cached row holds.
///
/// # Errors
/// - [`AniError::ParseFailed`] if `upstream_url` is not a parseable
///   URL or uses a scheme other than `http`/`https`.
pub fn create_session_with_kind(
    state: &AppState,
    args: &CreateSessionArgs,
    kind: MediaKind,
) -> Result<CreateSessionResponse> {
    let upstream = parse_http_url(&args.upstream_url, "upstream_url")?;
    create_session_inner(state, args, upstream, kind)
}

fn create_session_inner(
    state: &AppState,
    args: &CreateSessionArgs,
    upstream: Url,
    media_kind: MediaKind,
) -> Result<CreateSessionResponse> {
    let mut session = StreamSession::new_with_kind(upstream, media_kind, args.referer.clone());
    // The resolve bounds its listing where it is built, so a fresh
    // play arrives within the cap; this guard is for what did not
    // come through that boundary — a cache row written before the
    // bound existed — and drops the rest with a note.
    let (tracks, dropped) = crate::proxy::upstream::within_track_cap(&args.subtitles);
    if dropped > 0 {
        tracing::warn!(
            dropped,
            "session: subtitle listing longer than the track cap, the rest dropped"
        );
    }
    session.subtitles = tracks.to_vec();
    session.audio = args.audio;
    session.origin = args.origin.clone();
    let id = session.id;
    state.sessions.insert(session);

    let session_str = id.as_string();
    let media_url = media_url(&state.proxy_origin.base, &session_str, media_kind);
    let subtitles = tracks
        .iter()
        .enumerate()
        .map(|(i, t)| SessionSubtitle::proxied(&state.proxy_origin.base, &session_str, i, t))
        .collect();

    Ok(CreateSessionResponse {
        session_id: session_str,
        media_url,
        media_kind,
        cache_hit: false, // play layer flips when serving cached
        subtitles,
        versions: Vec::new(),
        version: None,
        // The play layer names the episode it resolved.
        episode: None,
        former_episode: None,
        episode_unverified: false,
        own_listing: false,
        line_kept: false,
        dub_check: false,
        guess_settle: None,
    })
}

fn parse_http_url(s: &str, field: &str) -> Result<Url> {
    let u = Url::parse(s).map_err(|e| AniError::ParseFailed {
        detail: format!("{field}: {e}"),
    })?;
    match u.scheme() {
        "http" | "https" => Ok(u),
        other => Err(AniError::ParseFailed {
            detail: format!("{field}: scheme {other:?} not allowed"),
        }),
    }
}

#[cfg(test)]
#[path = "session_subtitles_test.rs"]
mod subtitle_tests;

#[cfg(test)]
#[path = "session_media_url_test.rs"]
mod media_url_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};

    fn make_state(port: u16) -> crate::scratch::Scratch<AppState> {
        let dirs = crate::scratch::dir();
        let state = AppState {
            secret: AppSecret::random(),
            sessions: SessionTable::new(),
            proxy_http: reqwest::Client::new(),
            host_budget: crate::proxy::host_budget::HostBudget::fresh(),
            meta_http: reqwest::Client::new(),
            proxy_origin: ProxyOrigin::new("127.0.0.1", port),
            bundled_bin: None,
            legacy_sweep: crate::legacy_script::SweepReport::default(),
            history_path: dirs.history(),
            providers: crate::provider_set::ProviderSet::for_tests(),
            image_cache_dir: dirs.images(),
            cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
            kitsu: crate::meta::kitsu::KitsuClient::new(reqwest::Client::new()),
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

    #[test]
    fn a_session_returns_proxy_url_built_from_origin_and_session_id() {
        let state = make_state(40_000);
        let resp = create_session_with_kind(
            &state,
            &CreateSessionArgs {
                audio: None,
                upstream_url: "https://cdn.example/master.m3u8".into(),
                referer: "https://allmanga.to".into(),
                subtitles: Vec::new(),
                origin: None,
            },
            MediaKind::Hls,
        )
        .expect("ok");

        assert!(
            resp.media_url.starts_with("http://127.0.0.1:40000/s/"),
            "master url uses configured proxy origin: {}",
            resp.media_url
        );
        assert!(
            resp.media_url.ends_with("/master.m3u8"),
            "master url ends with master.m3u8: {}",
            resp.media_url
        );
        assert!(
            resp.media_url.contains(&resp.session_id),
            "master url embeds the returned session id"
        );
    }

    #[test]
    fn a_session_is_inserted_into_session_table_with_referer_and_upstream() {
        let state = make_state(40_001);
        let resp = create_session_with_kind(
            &state,
            &CreateSessionArgs {
                audio: None,
                upstream_url: "https://cdn.example/master.m3u8".into(),
                referer: "https://allmanga.to".into(),
                subtitles: Vec::new(),
                origin: None,
            },
            MediaKind::Hls,
        )
        .unwrap();

        let id = crate::proxy::SessionId::parse(&resp.session_id).unwrap();
        let stored = state.sessions.get(&id).expect("session is in table");
        assert_eq!(
            stored.upstream_url.as_str(),
            "https://cdn.example/master.m3u8"
        );
        assert_eq!(stored.referer, "https://allmanga.to");
    }

    #[test]
    fn invalid_upstream_url_returns_parse_failed() {
        let state = make_state(40_004);
        let r = create_session_with_kind(
            &state,
            &CreateSessionArgs {
                audio: None,
                upstream_url: "not a url".into(),
                referer: String::new(),
                subtitles: Vec::new(),
                origin: None,
            },
            MediaKind::Hls,
        );
        assert!(matches!(r, Err(AniError::ParseFailed { .. })));
        assert_eq!(state.sessions.len(), 0, "no session leaked on error");
    }

    #[test]
    fn non_http_upstream_scheme_is_rejected() {
        let state = make_state(40_005);
        let r = create_session_with_kind(
            &state,
            &CreateSessionArgs {
                audio: None,
                upstream_url: "file:///etc/passwd".into(),
                referer: String::new(),
                subtitles: Vec::new(),
                origin: None,
            },
            MediaKind::Hls,
        );
        assert!(matches!(r, Err(AniError::ParseFailed { .. })));
        assert_eq!(state.sessions.len(), 0);
    }

    #[test]
    fn http_scheme_is_accepted() {
        let state = make_state(40_007);
        let resp = create_session_with_kind(
            &state,
            &CreateSessionArgs {
                audio: None,
                upstream_url: "http://insecure.example/master.m3u8".into(),
                referer: String::new(),
                subtitles: Vec::new(),
                origin: None,
            },
            MediaKind::Hls,
        )
        .expect("plain http allowed");
        assert_eq!(state.sessions.len(), 1);
        assert!(resp.media_url.contains(&resp.session_id));
    }

    #[test]
    fn response_serializes_with_camel_case_session_fields() {
        // Sanity: the JSON shape is what the frontend wrapper expects.
        let r = CreateSessionResponse {
            session_id: "abc".into(),
            media_url: "http://x/m".into(),
            media_kind: crate::proxy::MediaKind::Hls,
            cache_hit: false,
            subtitles: Vec::new(),
            versions: Vec::new(),
            version: None,
            episode: None,
            former_episode: None,
            episode_unverified: false,
            own_listing: false,
            line_kept: false,
            dub_check: false,
            guess_settle: None,
        };
        let s = serde_json::to_string(&r).unwrap();
        assert!(s.contains("\"session_id\":\"abc\""));
        assert!(s.contains("\"media_url\":\"http://x/m\""));
        assert!(s.contains("\"media_kind\":\"hls\""));
    }

    /// An HLS session gets a media_url that points at the /master.m3u8
    /// proxy endpoint and a media_kind of "hls"; an MP4 session gets
    /// /file.mp4 and "mp4". The renderer uses media_kind to pick hls.js
    /// vs `<video src>`, so the response must carry both signals
    /// atomically.
    #[test]
    fn an_mp4_session_returns_mp4_kind_and_file_mp4_url() {
        let state = make_state(40_010);
        let resp = create_session_with_kind(
            &state,
            &CreateSessionArgs {
                audio: None,
                upstream_url: "https://video.example/1080/file.mp4".into(),
                referer: "https://allmanga.to".into(),
                subtitles: Vec::new(),
                origin: None,
            },
            MediaKind::Mp4,
        )
        .expect("ok");
        assert_eq!(resp.media_kind, crate::proxy::MediaKind::Mp4);
        assert!(
            resp.media_url.ends_with("/file.mp4"),
            "media url ends with file.mp4 for MP4 sessions: {}",
            resp.media_url
        );
        assert!(resp.media_url.contains(&resp.session_id));
    }

    #[test]
    fn an_hls_session_returns_hls_kind_and_master_m3u8_url() {
        let state = make_state(40_011);
        let resp = create_session_with_kind(
            &state,
            &CreateSessionArgs {
                audio: None,
                upstream_url: "https://cdn.example/master.m3u8".into(),
                referer: "https://allmanga.to".into(),
                subtitles: Vec::new(),
                origin: None,
            },
            MediaKind::Hls,
        )
        .expect("ok");
        assert_eq!(resp.media_kind, crate::proxy::MediaKind::Hls);
        assert!(
            resp.media_url.ends_with("/master.m3u8"),
            "media url ends with master.m3u8 for HLS sessions: {}",
            resp.media_url
        );
    }
}
