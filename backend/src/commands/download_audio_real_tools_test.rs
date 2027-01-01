//! A download at a set quality keeps its sound, with the real tools:
//! the ffmpeg fallback downloads a dual-audio master whose variants'
//! segments carry video only, and ffprobe reads what it wrote.
//!
//! The masters are the recorded dual-audio fixtures, served from this
//! machine with media made here by ffmpeg: each variant's one segment
//! is video of its own size, and each audio rendition's one segment a
//! tone at a sample rate of its own, so the file tells which
//! rendition's bytes it holds. The language is read from that, and
//! the file's language tag is read beside it: the audio must be tagged
//! with the wanted language's ISO 639-2 code, since the mp4 muxer drops
//! the two-letter `LANGUAGE` ffmpeg reads from the master.
//!
//! It runs with the ffmpeg each packaged platform downloads with. On
//! Linux that is the distribution's: CI's `cargo test` and coverage
//! jobs install it from apt, ffprobe with it, as the .deb recommends
//! it. On Windows it is the build the installer downloads, gyan.dev's
//! essentials build pinned in `INSTALL_TIME_DEPS` in
//! `electron/scripts/fetch-windows-deps.mjs`: CI's Windows `cargo test`
//! leg fetches that zip, checks its sha256, and puts its ffmpeg.exe and
//! ffprobe.exe on PATH.
//!
//! Deliberately incomplete: macOS is not a packaged platform (AGENTS.md
//! §15 names Linux and Windows), so no ffmpeg build there is the one
//! users download with, and CI's macOS leg installs none. The module is
//! not compiled there, and the case is not counted as passed on macOS.
//! Where it is compiled, the case fails, naming the tool, when ffmpeg
//! or ffprobe is not on PATH: it never passes without having run them.
//! Nor does it check which build it ran: the PATH CI sets decides that.

use super::*;
use crate::scraper::table_provider::TableProvider;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// The master that marks Japanese the default.
const JAPANESE_DEFAULT: &str =
    include_str!("../../../tests/fixtures/hls/dual_audio_japanese_default.m3u8");

/// The master that marks English the default.
const ENGLISH_DEFAULT: &str =
    include_str!("../../../tests/fixtures/hls/dual_audio_english_default.m3u8");

/// The sample rate each language's tone is made at.
fn sample_rate_of(language: &str) -> u32 {
    match language {
        "ja" => 48_000,
        "en" => 22_050,
        other => panic!("no tone for {other}"),
    }
}

/// The ISO 639-2 code an mp4 tags each language's audio with.
fn code_of(language: &str) -> &'static str {
    match language {
        "ja" => "jpn",
        "en" => "eng",
        other => panic!("no code for {other}"),
    }
}

/// The real tool `name` on this process's PATH, or a failure naming
/// it: the case never passes without the tools it exists to run.
fn real_tool(name: &str) -> std::path::PathBuf {
    let path = std::env::var("PATH").unwrap_or_default();
    find_tool(&path, name, crate::scraper::fetch::EXE_SUFFIXES).unwrap_or_else(|| {
        panic!(
            "{name} is not on PATH: this case runs the real tool, as CI's Linux \
             test and coverage jobs install it, and its Windows test leg the \
             installer's build"
        )
    })
}

/// Run ffmpeg with `args`, which must succeed.
fn ffmpeg(args: &[&str]) {
    let out = std::process::Command::new(real_tool("ffmpeg"))
        .args(["-v", "error", "-y"])
        .args(args)
        .output()
        .expect("ffmpeg runs");
    assert!(
        out.status.success(),
        "ffmpeg {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// One segment of video `height` lines high, two seconds, no audio.
fn video_segment(dir: &std::path::Path, height: u64) -> Vec<u8> {
    // A tenth of the variant's size, kept even for the encoder.
    let h = (height / 10) & !1;
    let w = (h * 16 / 9) & !1;
    let out = dir.join(format!("v{height}.ts"));
    ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("testsrc=size={w}x{h}:rate=10:duration=2"),
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-g",
        "10",
        "-f",
        "mpegts",
        &out.to_string_lossy(),
    ]);
    std::fs::read(out).expect("the video segment")
}

/// One segment of audio in `language`: a two-second tone at the
/// language's own sample rate, and no video.
fn audio_segment(dir: &std::path::Path, language: &str) -> Vec<u8> {
    let out = dir.join(format!("a-{language}.ts"));
    ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!(
            "sine=frequency=440:sample_rate={}:duration=2",
            sample_rate_of(language)
        ),
        "-vn",
        "-c:a",
        "aac",
        "-b:a",
        "32k",
        "-ac",
        "1",
        "-f",
        "mpegts",
        &out.to_string_lossy(),
    ]);
    std::fs::read(out).expect("the audio segment")
}

/// A finished playlist of the one two-second segment at `segment`.
fn media_playlist(segment: &str) -> String {
    format!(
        "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n\
         #EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:2.0,\n{segment}\n#EXT-X-ENDLIST\n"
    )
}

/// `body` at `at` on `mock`.
async fn serve(mock: &MockServer, at: &str, body: Vec<u8>) {
    Mock::given(method("GET"))
        .and(path(at))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(body))
        .mount(mock)
        .await;
}

/// A server holding `master` at `/x/master.m3u8`, every playlist it
/// names beside it, and their segments, made in `dir`.
async fn serving(master: &str, dir: &std::path::Path) -> MockServer {
    let mock = MockServer::start().await;
    serve(&mock, "/x/master.m3u8", master.as_bytes().to_vec()).await;
    let parsed = m3u8_rs::parse_master_playlist_res(master.as_bytes()).expect("a master");
    for variant in parsed.variants.iter().filter(|v| !v.is_i_frame) {
        let height = variant.resolution.expect("a size").height;
        let segment = format!("/seg/v{height}.ts");
        serve(&mock, &segment, video_segment(dir, height)).await;
        let playlist = media_playlist(&segment).into_bytes();
        serve(&mock, &format!("/x/{}", variant.uri), playlist).await;
    }
    for rendition in &parsed.alternatives {
        let language = rendition.language.as_deref().expect("a language");
        let segment = format!("/seg/a-{language}.ts");
        serve(&mock, &segment, audio_segment(dir, language)).await;
        let uri = rendition.uri.as_deref().expect("a playlist");
        serve(
            &mock,
            &format!("/x/{uri}"),
            media_playlist(&segment).into_bytes(),
        )
        .await;
    }
    mock
}

/// What ffprobe reads of each stream in `file`: its type, its sample
/// rate or height, and its language tag.
fn streams(file: &std::path::Path) -> Vec<serde_json::Value> {
    let out = std::process::Command::new(real_tool("ffprobe"))
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,sample_rate,height:stream_tags=language",
            "-of",
            "json",
        ])
        .arg(file)
        .output()
        .expect("ffprobe runs");
    assert!(
        out.status.success(),
        "ffprobe: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let read: serde_json::Value = serde_json::from_slice(&out.stdout).expect("ffprobe's json");
    read["streams"].as_array().cloned().unwrap_or_default()
}

/// The real ffmpeg, the only tool in `dir`: linked on Linux, copied on
/// Windows, where a symbolic link needs a privilege a test cannot count
/// on.
fn ffmpeg_alone_in(dir: &std::path::Path) {
    let ffmpeg = real_tool("ffmpeg");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&ffmpeg, dir.join("ffmpeg")).expect("link");
    #[cfg(windows)]
    std::fs::copy(&ffmpeg, dir.join("ffmpeg.exe")).expect("copy");
}

/// The state a download runs against: `provider` its one source, and
/// every file it keeps under `td`. The same state the unix flow tests
/// build beside this one, which are not compiled on Windows.
fn state_for(td: &tempfile::TempDir, provider: &std::sync::Arc<TableProvider>) -> AppState {
    use crate::meta::kitsu::KitsuClient;
    use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
    AppState {
        secret: AppSecret::random(),
        sessions: SessionTable::new(),
        proxy_http: reqwest::Client::new(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: reqwest::Client::new(),
        proxy_origin: ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: td.path().join("history"),
        providers: crate::provider_set::ProviderSet::for_tests()
            .with_stub(std::sync::Arc::clone(provider)),
        image_cache_dir: td.path().join("images"),
        cache_pool: crate::cache::open_in_memory().expect("in-mem cache pool"),
        kitsu: KitsuClient::with_base(reqwest::Client::new(), "http://127.0.0.1:1"),
        config_path: td.path().join("config.toml"),
        state_dir: td.path().join("state"),
        internal_secret: crate::account::InternalSecret::random(),
        mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        ids_reads: crate::commands::IdsReads::new(),
        detail_reads: crate::commands::DetailReads::new(),
        fill_lookups: crate::commands::FillLookups::new(),
        flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    }
}

/// Download episode 1 of a show streaming `master` in `mode` at 720p,
/// with the real ffmpeg alone on the download's PATH, and what ffprobe
/// reads of each stream of the file it wrote.
async fn downloaded(master: &str, mode: &str) -> Vec<serde_json::Value> {
    let media = tempfile::tempdir().expect("media");
    let mock = serving(master, media.path()).await;
    let url = format!("{}/x/master.m3u8", mock.uri());
    let provider = std::sync::Arc::new(
        TableProvider::one_show("", ("dub-show-31", "Dub Show"), &[(3101, 1)], &[], "")
            .stream(3101, mode, &url)
            .playlist(&url, master.to_string()),
    );
    let td = tempfile::tempdir().expect("td");
    let state = state_for(&td, &provider);
    // yt-dlp left out, so the download is the ffmpeg fallback's.
    let bin = tempfile::tempdir().expect("bin");
    ffmpeg_alone_in(bin.path());
    let dest = tempfile::tempdir().expect("dest");
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Dub Show",
        "episode": "1",
        "mode": mode,
        "quality": "720",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_| {})
        .await
        .expect("the download runs");
    let file = dest.path().join("Dub Show").join("Dub Show Episode 1.mp4");
    assert!(file.exists(), "the episode was written");
    streams(&file)
}

#[tokio::test]
async fn a_set_quality_download_through_the_real_ffmpeg_keeps_one_audio_in_the_wanted_language() {
    for (master, which, mode, language) in [
        (JAPANESE_DEFAULT, "Japanese default", "dub", "en"),
        (ENGLISH_DEFAULT, "English default", "dub", "en"),
        (JAPANESE_DEFAULT, "Japanese default", "sub", "ja"),
        (ENGLISH_DEFAULT, "English default", "sub", "ja"),
    ] {
        let streams = downloaded(master, mode).await;
        let case = format!("{which}, {mode}: {streams:?}");
        let audio: Vec<&serde_json::Value> = streams
            .iter()
            .filter(|s| s["codec_type"] == "audio")
            .collect();
        assert_eq!(audio.len(), 1, "exactly one audio stream: {case}");
        // The tone of the wanted language's rendition.
        assert_eq!(
            audio[0]["sample_rate"],
            sample_rate_of(language).to_string(),
            "{case}"
        );
        // Tagged with that language, in the code the file keeps.
        assert_eq!(
            audio[0]["tags"]["language"],
            code_of(language),
            "the audio's language tag: {case}"
        );
        // And the video of the quality asked for, a tenth of its size.
        let video: Vec<&serde_json::Value> = streams
            .iter()
            .filter(|s| s["codec_type"] == "video")
            .collect();
        assert_eq!(video.len(), 1, "{case}");
        assert_eq!(video[0]["height"], 72, "{case}");
    }
}
