//! The playlist helpers' own tests: variant parsing, the quality
//! arms, the marker that tells a playlist from a page, and the
//! selection flow over stub providers. hianime's client runs the same
//! flow inside its walk of the servers, under its own tests.

use super::*;
use crate::scraper::provider::{BrowseHit, EpisodeRef, ProviderId};

/// A master playlist fixture — an HLS master is the same document
/// whichever site served it.
fn fixture(name: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("repo root")
        .join("tests/fixtures/hls")
        .join(name);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

#[test]
fn master_variants_parse_sorted_by_height() {
    let variants = parse_master_variants(&fixture("master_op.m3u8"));
    assert_eq!(variants.len(), 2);
    assert_eq!(variants[0].height, 1080);
    assert_eq!(variants[0].url, "https://cdn.example/op/1080/index.m3u8");
    assert_eq!(variants[1].height, 720);
    assert_eq!(variants[1].url, "https://cdn.example/op/720/index.m3u8");
}

/// A master cut off after a variant's `#EXT-X-STREAM-INF`, with no URI
/// under it, lists the variants before it and nothing for that one.
#[test]
fn a_variant_with_no_uri_under_it_is_left_out() {
    let cut = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n720/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=1920x1080\n#EXT-X-ENDLIST\n";
    let variants = parse_master_variants(cut);
    assert_eq!(
        variants
            .iter()
            .map(|v| (v.height, v.url.as_str()))
            .collect::<Vec<_>>(),
        vec![(720, "720/index.m3u8")]
    );
}

#[test]
fn variant_selection_mirrors_the_scripts_quality_arms() {
    let variants = parse_master_variants(&fixture("master_op.m3u8"));
    assert_eq!(
        select_variant(&variants, "best").map(|v| v.height),
        Some(1080)
    );
    assert_eq!(
        select_variant(&variants, "worst").map(|v| v.height),
        Some(720)
    );
    assert_eq!(
        select_variant(&variants, "720").map(|v| v.height),
        Some(720)
    );
    // A height nobody serves is a miss, not a guess — the caller
    // falls back to the adaptive master.
    assert!(select_variant(&variants, "480").is_none());
    assert!(select_variant(&[], "best").is_none());
}

proptest::proptest! {
    /// The predicate accepts exactly the bodies whose trimmed prefix
    /// is the HLS marker: any leading whitespace is tolerated, and a
    /// body built NOT to open with the marker is refused whatever it
    /// contains further in.
    #[test]
    fn hls_predicate_accepts_exactly_marker_prefixed_bodies(
        ws in "[ \t\r\n]{0,8}",
        rest in "[a-zA-Z0-9 #:=,\n-]{0,64}",
        junk in "[a-zA-Z0-9<][a-zA-Z0-9 #:=,\n-]{0,64}",
    ) {
        let playlist = format!("{ws}#EXTM3U{rest}");
        let page = format!("{ws}{junk}");
        proptest::prop_assert!(is_hls_playlist(&playlist));
        proptest::prop_assert!(!is_hls_playlist(&page));
        proptest::prop_assert!(!is_hls_playlist(&ws));
    }
}

// ── a redirected master's renditions sit beside where it landed ────

/// A provider whose master answers from another directory: the
/// transport followed a redirect, and the manifest names its
/// rendition relative to where it landed. The quality step joins
/// the rendition to the URL the manifest was served from, and hands
/// back that URL for the adaptive pick.
#[tokio::test]
async fn quality_selection_joins_the_rendition_to_the_url_the_master_was_served_from() {
    struct Moved;
    #[async_trait::async_trait]
    impl Provider for Moved {
        fn id(&self) -> ProviderId {
            ProviderId::TestA
        }
        async fn search(&self, _q: &str) -> Result<Vec<BrowseHit>> {
            unreachable!()
        }
        async fn episodes(&self, _s: &str) -> Result<Vec<EpisodeRef>> {
            unreachable!()
        }
        async fn has_mode(&self, _e: u64, _m: &str) -> Result<bool> {
            unreachable!()
        }
        async fn master_playlist_url(&self, _e: u64, _m: &str) -> Result<StreamSource> {
            unreachable!()
        }
        async fn playlist(&self, url: &str, referer: Option<&str>) -> Result<String> {
            self.playlist_at(url, referer).await.map(|(body, _)| body)
        }
        async fn playlist_at(&self, url: &str, _referer: Option<&str>) -> Result<(String, String)> {
            match url {
                "https://cdn.example/v/old/master.m3u8"
                | "https://cdn.example/v/new/master.m3u8" => Ok((
                    "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n720/index.m3u8\n"
                        .into(),
                    "https://cdn.example/v/new/master.m3u8".into(),
                )),
                "https://cdn.example/v/new/720/index.m3u8" => Ok(("#EXTM3U\n".into(), url.into())),
                _ => Err(AniError::Upstream { status: 404 }),
            }
        }
        async fn detail_year(&self, _s: &str) -> Result<Option<u32>> {
            unreachable!()
        }
        fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
            None
        }
    }
    let source = StreamSource {
        master_url: "https://cdn.example/v/old/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    assert_eq!(
        stream_url(&Moved, &source, "720")
            .await
            .expect("selected")
            .url,
        "https://cdn.example/v/new/720/index.m3u8",
        "the rendition sits beside the manifest that named it"
    );
    assert_eq!(
        stream_url(&Moved, &source, "best")
            .await
            .expect("selected")
            .url,
        "https://cdn.example/v/new/master.m3u8",
        "the adaptive pick is the master that answered"
    );
}

// ── the source's referer reaches the playlist fetch ────────────────

/// A provider hands the resolver a master URL together with the
/// referer its CDN wants on every playlist fetch — the embed host's
/// origin, which can differ per server — and the quality step's
/// validating fetches must carry it, or a resolved stream fails its
/// own validation with a 403.
#[tokio::test]
async fn quality_selection_fetches_playlists_with_the_sources_referer() {
    struct Recording(std::sync::Mutex<Vec<(String, Option<String>)>>);
    #[async_trait::async_trait]
    impl Provider for Recording {
        fn id(&self) -> ProviderId {
            ProviderId::TestA
        }
        async fn search(&self, _q: &str) -> Result<Vec<BrowseHit>> {
            unreachable!()
        }
        async fn episodes(&self, _s: &str) -> Result<Vec<EpisodeRef>> {
            unreachable!()
        }
        async fn has_mode(&self, _e: u64, _m: &str) -> Result<bool> {
            unreachable!()
        }
        async fn master_playlist_url(&self, _e: u64, _m: &str) -> Result<StreamSource> {
            unreachable!()
        }
        async fn playlist(&self, url: &str, referer: Option<&str>) -> Result<String> {
            self.0
                .lock()
                .expect("log")
                .push((url.to_string(), referer.map(str::to_string)));
            Ok(
                "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n720/index.m3u8\n"
                    .into(),
            )
        }
        async fn detail_year(&self, _s: &str) -> Result<Option<u32>> {
            unreachable!()
        }
        fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
            None
        }
    }
    let provider = Recording(std::sync::Mutex::new(Vec::new()));
    let source = StreamSource {
        master_url: "https://cdn.example/v/master.m3u8".into(),
        referer: Some("https://embed.example/".into()),
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let chosen = stream_url(&provider, &source, "720")
        .await
        .expect("selected")
        .url;
    assert_eq!(chosen, "https://cdn.example/v/720/index.m3u8");
    let fetched = provider.0.lock().expect("log").clone();
    assert_eq!(
        fetched,
        vec![
            (
                "https://cdn.example/v/master.m3u8".to_string(),
                Some("https://embed.example/".to_string())
            ),
            (
                "https://cdn.example/v/720/index.m3u8".to_string(),
                Some("https://embed.example/".to_string())
            ),
        ],
        "the master and the rendition both carry the source's referer"
    );
}

// ── quality selection over a provider's playlists ───────────────────

const MASTER: &str = "https://cdn.example/op/master.m3u8";
const RENDITION_720: &str = "https://cdn.example/op/720/index.m3u8";

fn source(master_url: &str) -> crate::scraper::provider::StreamSource {
    crate::scraper::provider::StreamSource {
        master_url: master_url.to_string(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    }
}

/// A CDN serving the master and its 720 rendition; every other URL is
/// not found.
fn master_cdn() -> crate::scraper::table_provider::TableProvider {
    crate::scraper::table_provider::TableProvider::new()
        .playlist(MASTER, fixture("master_op.m3u8"))
        .playlist(RENDITION_720, "#EXTM3U\n".to_string())
}

fn playlist_fetches(provider: &crate::scraper::table_provider::TableProvider) -> usize {
    provider.count(|a| matches!(a, crate::scraper::table_provider::Asked::Playlist(_)))
}

#[tokio::test]
async fn quality_selection_returns_the_matching_variant() {
    let cdn = master_cdn();
    let url = cdn
        .quality_stream_url(&source(MASTER), "720")
        .await
        .expect("served master");
    assert_eq!(url, RENDITION_720);
    // Master and the selected rendition each validated once: a
    // rendition returned unfetched can be dead while the master is
    // healthy, and the resolver would record success and cache a
    // session the proxy cannot load.
    assert_eq!(playlist_fetches(&cdn), 2);
}

#[tokio::test]
async fn a_dead_rendition_falls_back_to_the_served_master() {
    // 1080 is listed in the master but the CDN serves only the 720
    // rendition: the selected 1080 URL 404s. The master itself was
    // served, so playback stays adaptive on the master instead of
    // reporting success with a dead rendition — or failing a play
    // the adaptive stream could carry.
    let url = master_cdn()
        .quality_stream_url(&source(MASTER), "1080")
        .await
        .expect("the served master carries the play");
    assert_eq!(url, MASTER);
}

#[tokio::test]
async fn a_blocked_rendition_propagates_instead_of_masking() {
    // The soft fallback exists for an answered miss — a rendition
    // the CDN says isn't there. A 429 (or any refusal) on the
    // rendition is the upstream blocking this client, and falling
    // back to the master would record breaker success and stamp
    // availability, history, and a cached session while hls.js is
    // about to request renditions through the same blocked front.
    let cdn = crate::scraper::table_provider::TableProvider::new()
        .playlist(MASTER, fixture("master_op.m3u8"))
        .playlists_default(crate::scraper::table_provider::Answer::fails(|| {
            crate::error::AniError::Upstream { status: 429 }
        }));
    let err = cdn
        .quality_stream_url(&source(MASTER), "720")
        .await
        .expect_err("a blocked rendition must keep its identity");
    assert!(
        matches!(err, crate::error::AniError::Upstream { status: 429 }),
        "expected the refusal verbatim, got {err:?}"
    );
}

#[tokio::test]
async fn a_masters_html_answer_is_not_a_playlist() {
    // 200 with an HTML body — the shape a CDN serves when the playlist
    // path is wrong or expired — passes every status check, so
    // best-quality would report success for a stream hls.js cannot
    // load. A master must actually be an HLS playlist.
    let cdn = crate::scraper::table_provider::TableProvider::new()
        .playlists_default("<html><body>Not here.</body></html>".to_string());
    let err = cdn
        .quality_stream_url(&source(MASTER), "best")
        .await
        .expect_err("an HTML page is not a playlist");
    assert!(
        matches!(err, crate::error::AniError::ParseFailed { .. }),
        "expected the parse verdict, got {err:?}"
    );
}

#[tokio::test]
async fn a_renditions_html_answer_falls_back_to_the_served_master() {
    // The rendition answered, but with a page, not a playlist — an
    // answered miss like a 404: the validated adaptive master
    // carries the play.
    let cdn = crate::scraper::table_provider::TableProvider::new()
        .playlist(MASTER, fixture("master_op.m3u8"))
        .playlists_default("<html><body>Not here.</body></html>".to_string());
    let url = cdn
        .quality_stream_url(&source(MASTER), "720")
        .await
        .expect("the served master carries the play");
    assert_eq!(url, MASTER);
}

#[tokio::test]
async fn best_quality_keeps_the_adaptive_master_it_validated() {
    // best fetches the master once like every other quality and keeps
    // the adaptive URL only when the playlist was actually served: a
    // dead master returned unfetched would record breaker success,
    // stamp availability and history, and cache a session that fails
    // the moment the proxy loads it.
    let cdn = master_cdn();
    let url = cdn
        .quality_stream_url(&source(MASTER), "best")
        .await
        .expect("served master");
    assert_eq!(url, MASTER);
    assert_eq!(playlist_fetches(&cdn), 1);
    let err = cdn
        .quality_stream_url(&source("https://cdn.example/op/missing.m3u8"), "best")
        .await
        .expect_err("a dead master cannot report success");
    assert!(matches!(
        err,
        crate::error::AniError::Upstream { status: 404 }
    ));
}

#[tokio::test]
async fn an_unserved_quality_falls_back_to_the_fetched_master() {
    // Served master, unserved height → adaptive master, not a guess.
    let url = master_cdn()
        .quality_stream_url(&source(MASTER), "480")
        .await
        .expect("the playlist itself was served");
    assert_eq!(url, MASTER);
}

#[tokio::test]
async fn a_failed_master_fetch_propagates_instead_of_reporting_success() {
    // The soft fallback exists for a SERVED playlist that lacks the
    // requested height. Extending it to a failed fetch returns the
    // URL that just failed: the resolver then reports success,
    // stamps availability and history, and caches a session the
    // player cannot load — and a swallowed 429 records breaker
    // health instead of opening the rate-limit pause.
    let err = master_cdn()
        .quality_stream_url(&source("https://cdn.example/op/missing.m3u8"), "720")
        .await
        .expect_err("the playlist fetch itself failed");
    assert!(
        matches!(err, crate::error::AniError::Upstream { status: 404 }),
        "got {err:?}"
    );
}

/// A master whose audio sits in renditions of its own: its variants'
/// segments are video only (megaplay.buzz's and zokoanime's dual-audio
/// encodes are), so a download handed one variant would be silent.
/// The quality stays the download tool's to apply to the master —
/// yt-dlp's resolution sort — and the master is what comes back,
/// without a rendition fetched.
#[tokio::test]
async fn a_set_quality_keeps_a_master_whose_audio_is_separate() {
    let master = "https://cdn.example/dub/master.m3u8";
    for fixture_name in [
        "dual_audio_japanese_default.m3u8",
        "dual_audio_english_default.m3u8",
    ] {
        let cdn = crate::scraper::table_provider::TableProvider::new()
            .playlist(master, fixture(fixture_name))
            .playlist(
                "https://cdn.example/dub/index-f2.m3u8",
                "#EXTM3U\n".to_string(),
            )
            .playlist(
                "https://cdn.example/dub/720/index.m3u8",
                "#EXTM3U\n".to_string(),
            );
        for quality in ["720", "worst"] {
            let url = cdn
                .quality_stream_url(&source(master), quality)
                .await
                .expect("served master");
            assert_eq!(url, master, "{fixture_name} at {quality}");
        }
    }
}

/// A master whose variants carry their own audio still narrows to the
/// rendition a set quality names.
#[tokio::test]
async fn a_set_quality_still_narrows_a_master_with_muxed_audio() {
    let master = "https://cdn.example/sub/master.m3u8";
    let cdn = crate::scraper::table_provider::TableProvider::new()
        .playlist(master, fixture("single_audio.m3u8"))
        .playlist(
            "https://cdn.example/sub/index-f2.m3u8",
            "#EXTM3U\n".to_string(),
        );
    let url = cdn
        .quality_stream_url(&source(master), "720")
        .await
        .expect("served master");
    assert_eq!(url, "https://cdn.example/sub/index-f2.m3u8");
}

/// The selection says, beside the stream, whether the master it read
/// keeps its audio in renditions of its own, whatever the quality: a
/// download decides from it whether its tools fetch the audio apart.
#[tokio::test]
async fn the_selection_says_whether_the_masters_audio_is_separate() {
    let master = "https://cdn.example/x/master.m3u8";
    for (fixture_name, separate) in [
        ("dual_audio_japanese_default.m3u8", true),
        ("dual_audio_english_default.m3u8", true),
        ("single_audio.m3u8", false),
        ("master_op.m3u8", false),
    ] {
        let cdn = crate::scraper::table_provider::TableProvider::new()
            .playlist(master, fixture(fixture_name))
            .playlists_default("#EXTM3U\n".to_string());
        for quality in [MASTER, "720", "worst"] {
            let selected = stream_url(&cdn, &source(master), quality)
                .await
                .expect("selected");
            assert_eq!(
                selected.separate_audio, separate,
                "{fixture_name} at {quality}"
            );
        }
    }
}

/// A provider's resolve carries the selection's finding on the stream
/// it hands back.
#[tokio::test]
async fn a_resolve_carries_whether_the_masters_audio_is_separate() {
    let master = "https://cdn.example/x/master.m3u8";
    for (fixture_name, separate) in [
        ("dual_audio_english_default.m3u8", true),
        ("single_audio.m3u8", false),
    ] {
        let cdn = crate::scraper::table_provider::TableProvider::new()
            .stream(7, "dub", master)
            .playlist(master, fixture(fixture_name))
            .playlists_default("#EXTM3U\n".to_string());
        let stream = cdn.stream_for(7, "dub", "720").await.expect("resolved");
        assert_eq!(stream.separate_audio, separate, "{fixture_name}");
    }
}
