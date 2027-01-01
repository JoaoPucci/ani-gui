//! A download keeps exactly the audio it was asked for, with the real
//! tools: yt-dlp and ffmpeg download a master whose audio sits in
//! renditions of its own and whose variants' segments carry video only,
//! and ffprobe reads what they wrote. Two ways in: yt-dlp, the first
//! choice, which fetches the video and the audio apart for ffmpeg to
//! join, and the ffmpeg fallback alone, at a set quality.
//!
//! The masters are the recorded fixtures with separate audio — two
//! whose variants list no `CODECS`, three whose variants do — served
//! from this machine with media made here by ffmpeg: each variant's one
//! segment is video of its own size, and each audio rendition's one
//! segment a tone at a sample rate of its own language's, so the file
//! tells which rendition's bytes it holds. Japanese and English, the
//! two a download asks for, each have a rate no other language shares.
//! The language is read from that, and the file's language tag is read
//! beside it: the audio must be tagged with the wanted language's ISO
//! 639-2 code, since the mp4 muxer drops the two-letter `LANGUAGE`
//! ffmpeg reads from the master, and yt-dlp writes `und`.
//!
//! It runs with the yt-dlp and the ffmpeg each packaged platform
//! downloads with. The yt-dlp is the one the packages bundle, pinned in
//! `DEPS` in `electron/scripts/fetch-linux-deps.mjs` and
//! `electron/scripts/fetch-windows-deps.mjs`: CI's Linux and Windows
//! `cargo test` legs and its coverage, CRAP and mutation jobs fetch it
//! from that pin, check its sha256 and put it on PATH
//! (`.github/actions/bundled-ytdlp`). The ffmpeg on Linux is the
//! distribution's: those jobs install it from apt, ffprobe with it, as
//! the .deb recommends it. On Windows it is the build the installer
//! downloads, gyan.dev's essentials build pinned in `INSTALL_TIME_DEPS`
//! in `electron/scripts/fetch-windows-deps.mjs`: CI's Windows
//! `cargo test` leg fetches that zip, checks its sha256, and puts its
//! ffmpeg.exe and ffprobe.exe on PATH.
//!
//! Deliberately incomplete: macOS is not a packaged platform (AGENTS.md
//! §15 names Linux and Windows), so no build there is the one users
//! download with, and CI's macOS leg installs none. The module is not
//! compiled there, and the cases are not counted as passed on macOS.
//! Where it is compiled, a case fails, naming the tool, when a tool it
//! runs is not on PATH — yt-dlp for the yt-dlp cases, ffmpeg and ffprobe
//! for every case: it never passes without having run them. Nor does it check which builds it ran: the PATH CI sets
//! decides that. And the tools a download runs see the test's own PATH
//! after the folder the case stages them in, so on Windows yt-dlp can
//! find the ffprobe.exe CI puts there, which an install does not have.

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

/// Fifteen renditions, two of them Spanish, and variants that list no
/// `CODECS`.
const FIFTEEN_TRACKS: &str = include_str!("../../../tests/fixtures/hls/dub/fifteen_tracks.m3u8");

/// Three renditions, and variants that list their `CODECS`.
const THREE_TRACKS: &str = include_str!("../../../tests/fixtures/hls/dub/three_tracks.m3u8");

/// Seventeen renditions, and variants that list their `CODECS`.
const SEVENTEEN_TRACKS: &str =
    include_str!("../../../tests/fixtures/hls/dub/seventeen_tracks.m3u8");

/// The sample rate each language's tone is made at: one of its own for
/// each language a download asks for, and one every other shares.
fn sample_rate_of(language: &str) -> u32 {
    match language {
        "ja" => 48_000,
        "en" => 22_050,
        _ => 16_000,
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
            "{name} is not on PATH: this case runs the real tool, which CI's \
             Linux and Windows test legs put there; docs/development.md says \
             which build of each, and docs/testing.md how to run the case locally"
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
/// language's own sample rate, and no video. Made once for each rate.
fn audio_segment(dir: &std::path::Path, language: &str) -> Vec<u8> {
    let out = dir.join(format!("a-{}.ts", sample_rate_of(language)));
    if let Ok(made) = std::fs::read(&out) {
        return made;
    }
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
    serve_media(&mock, master, dir).await;
    mock
}

/// Every playlist `master` names, at its path under `/x/` on `mock`,
/// and their segments, made in `dir`.
async fn serve_media(mock: &MockServer, master: &str, dir: &std::path::Path) {
    let parsed = m3u8_rs::parse_master_playlist_res(master.as_bytes()).expect("a master");
    for variant in parsed.variants.iter().filter(|v| !v.is_i_frame) {
        let height = variant.resolution.expect("a size").height;
        let segment = format!("/seg/v{height}.ts");
        serve(mock, &segment, video_segment(dir, height)).await;
        let playlist = media_playlist(&segment).into_bytes();
        serve(mock, &format!("/x/{}", variant.uri), playlist).await;
    }
    for rendition in &parsed.alternatives {
        let language = rendition.language.as_deref().expect("a language");
        let segment = format!("/seg/a-{language}.ts");
        serve(mock, &segment, audio_segment(dir, language)).await;
        let uri = rendition.uri.as_deref().expect("a playlist");
        serve(
            mock,
            &format!("/x/{uri}"),
            media_playlist(&segment).into_bytes(),
        )
        .await;
    }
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

/// The real `tools`, the only ones in `dir`: linked on Linux, copied on
/// Windows, where a symbolic link needs a privilege a test cannot count
/// on.
fn tools_in(dir: &std::path::Path, tools: &[&str]) {
    for name in tools {
        let tool = real_tool(name);
        #[cfg(unix)]
        std::os::unix::fs::symlink(&tool, dir.join(name)).expect("link");
        #[cfg(windows)]
        std::fs::copy(&tool, dir.join(format!("{name}.exe"))).expect("copy");
    }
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
    // yt-dlp left out, so the download is the ffmpeg fallback's.
    downloaded_with(master, mode, "720", &["ffmpeg"]).await
}

/// Download episode 1 of a show streaming `master` in `mode` at
/// `quality`, with the real `tools` alone on the download's PATH, and
/// what ffprobe reads of each stream of the file they wrote.
async fn downloaded_with(
    master: &str,
    mode: &str,
    quality: &str,
    tools: &[&str],
) -> Vec<serde_json::Value> {
    let media = tempfile::tempdir().expect("media");
    let mock = serving(master, media.path()).await;
    download_from(&mock, master, mode, quality, tools)
        .await
        .expect("the download runs")
}

/// Download episode 1 of a show whose master is `master`, served on
/// `mock`, in `mode` at `quality`, with the real `tools` alone on the
/// download's PATH: what ffprobe reads of each stream of the file
/// written, or why the download failed.
async fn download_from(
    mock: &MockServer,
    master: &str,
    mode: &str,
    quality: &str,
    tools: &[&str],
) -> crate::error::Result<Vec<serde_json::Value>> {
    let url = format!("{}/x/master.m3u8", mock.uri());
    let provider = std::sync::Arc::new(
        TableProvider::one_show("", ("dub-show-31", "Dub Show"), &[(3101, 1)], &[], "")
            .stream(3101, mode, &url)
            .playlist(&url, master.to_string()),
    );
    let td = tempfile::tempdir().expect("td");
    let state = state_for(&td, &provider);
    let bin = tempfile::tempdir().expect("bin");
    tools_in(bin.path(), tools);
    let dest = tempfile::tempdir().expect("dest");
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Dub Show",
        "episode": "1",
        "mode": mode,
        "quality": quality,
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_| {}).await?;
    let show = dest.path().join("Dub Show");
    let file = show.join("Dub Show Episode 1.mp4");
    assert!(file.exists(), "the episode was written");
    // Nothing of the download's own is left beside it.
    let left: Vec<String> = std::fs::read_dir(&show)
        .expect("the show's folder")
        .filter_map(Result::ok)
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n != ".ani-gui-locks")
        .collect();
    assert_eq!(left, vec!["Dub Show Episode 1.mp4".to_string()]);
    Ok(streams(&file))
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

/// The language a download in `mode` keeps, and the code its file tags
/// that language with.
fn wanted(mode: &str) -> (&'static str, &'static str) {
    if mode == "dub" {
        ("en", code_of("en"))
    } else {
        ("ja", code_of("ja"))
    }
}

/// The height of the video a download at `quality` keeps, a tenth of
/// the variant's: 720 asked for, or the masters' highest, 1080.
fn height_at(quality: &str) -> u64 {
    if quality == "720" {
        72
    } else {
        108
    }
}

/// yt-dlp downloads `master` in sub and dub, at a set quality and at
/// best, keeping exactly the audio asked for and the video of the
/// quality asked for.
async fn ytdlp_keeps_exactly_the_chosen_audio(master: &str, which: &str) {
    for mode in ["sub", "dub"] {
        for quality in ["720", "best"] {
            let streams = downloaded_with(master, mode, quality, &["yt-dlp", "ffmpeg"]).await;
            let case = format!("{which}, {mode}, {quality}: {streams:?}");
            let audio: Vec<&serde_json::Value> = streams
                .iter()
                .filter(|s| s["codec_type"] == "audio")
                .collect();
            assert_eq!(audio.len(), 1, "exactly one audio stream: {case}");
            let (language, _) = wanted(mode);
            assert_eq!(
                audio[0]["sample_rate"],
                sample_rate_of(language).to_string(),
                "the wanted language's rendition: {case}"
            );
            let video: Vec<&serde_json::Value> = streams
                .iter()
                .filter(|s| s["codec_type"] == "video")
                .collect();
            assert_eq!(video.len(), 1, "{case}");
            assert_eq!(video[0]["height"], height_at(quality), "{case}");
        }
    }
}

/// yt-dlp's download of `master` tags its audio with the language kept,
/// in sub and in dub.
async fn ytdlp_tags_the_chosen_audio(master: &str, which: &str) {
    for mode in ["sub", "dub"] {
        let streams = downloaded_with(master, mode, "720", &["yt-dlp", "ffmpeg"]).await;
        let case = format!("{which}, {mode}: {streams:?}");
        let (_, code) = wanted(mode);
        let tags: Vec<&serde_json::Value> = streams
            .iter()
            .filter(|s| s["codec_type"] == "audio")
            .map(|s| &s["tags"]["language"])
            .collect();
        assert_eq!(tags, vec![&serde_json::Value::from(code)], "{case}");
    }
}

#[tokio::test]
async fn ytdlp_keeps_the_chosen_audio_of_a_master_without_codecs_english_the_default() {
    ytdlp_keeps_exactly_the_chosen_audio(ENGLISH_DEFAULT, "English default").await;
}

#[tokio::test]
async fn ytdlp_keeps_the_chosen_audio_of_a_master_without_codecs_of_fifteen_tracks() {
    ytdlp_keeps_exactly_the_chosen_audio(FIFTEEN_TRACKS, "fifteen tracks").await;
}

#[tokio::test]
async fn ytdlp_keeps_the_chosen_audio_of_a_master_with_codecs_japanese_the_default() {
    ytdlp_keeps_exactly_the_chosen_audio(JAPANESE_DEFAULT, "Japanese default").await;
}

#[tokio::test]
async fn ytdlp_keeps_the_chosen_audio_of_a_master_with_codecs_of_three_tracks() {
    ytdlp_keeps_exactly_the_chosen_audio(THREE_TRACKS, "three tracks").await;
}

#[tokio::test]
async fn ytdlp_keeps_the_chosen_audio_of_a_master_with_codecs_of_seventeen_tracks() {
    ytdlp_keeps_exactly_the_chosen_audio(SEVENTEEN_TRACKS, "seventeen tracks").await;
}

#[tokio::test]
async fn ytdlp_tags_the_chosen_audio_of_a_master_without_codecs_english_the_default() {
    ytdlp_tags_the_chosen_audio(ENGLISH_DEFAULT, "English default").await;
}

#[tokio::test]
async fn ytdlp_tags_the_chosen_audio_of_a_master_without_codecs_of_fifteen_tracks() {
    ytdlp_tags_the_chosen_audio(FIFTEEN_TRACKS, "fifteen tracks").await;
}

#[tokio::test]
async fn ytdlp_tags_the_chosen_audio_of_a_master_with_codecs_japanese_the_default() {
    ytdlp_tags_the_chosen_audio(JAPANESE_DEFAULT, "Japanese default").await;
}

#[tokio::test]
async fn ytdlp_tags_the_chosen_audio_of_a_master_with_codecs_of_three_tracks() {
    ytdlp_tags_the_chosen_audio(THREE_TRACKS, "three tracks").await;
}

#[tokio::test]
async fn ytdlp_tags_the_chosen_audio_of_a_master_with_codecs_of_seventeen_tracks() {
    ytdlp_tags_the_chosen_audio(SEVENTEEN_TRACKS, "seventeen tracks").await;
}

/// A dub download whose master names English when the app reads it,
/// and no longer does when yt-dlp reads it, fails as unavailable in the
/// chosen audio, writing nothing: it never keeps the Japanese instead.
#[tokio::test]
async fn ytdlp_never_takes_another_language_when_the_chosen_one_is_gone() {
    let media = tempfile::tempdir().expect("media");
    let mock = MockServer::start().await;
    // The app's read, before the tool starts: English is there.
    Mock::given(method("GET"))
        .and(path("/x/master.m3u8"))
        .respond_with(ResponseTemplate::new(200).set_body_string(ENGLISH_DEFAULT))
        .up_to_n_times(1)
        .mount(&mock)
        .await;
    // Every read after it, yt-dlp's: only the Japanese is left.
    let japanese_only: String = ENGLISH_DEFAULT
        .lines()
        .filter(|l| !l.contains("LANGUAGE=\"en\""))
        .map(|l| format!("{l}\n"))
        .collect();
    serve(&mock, "/x/master.m3u8", japanese_only.into_bytes()).await;
    serve_media(&mock, ENGLISH_DEFAULT, media.path()).await;
    let got = download_from(&mock, ENGLISH_DEFAULT, "dub", "720", &["yt-dlp", "ffmpeg"]).await;
    assert!(
        matches!(got, Err(crate::error::AniError::EpisodeUnavailable)),
        "{got:?}"
    );
}

/// A dub download whose master the app's read before the tools start
/// does not get — the server answering `first` to it — and that every
/// read after it gets whole: what ffprobe reads of the file.
async fn downloaded_past_a_lost_read(first: ResponseTemplate) -> Vec<serde_json::Value> {
    let media = tempfile::tempdir().expect("media");
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/x/master.m3u8"))
        .respond_with(first)
        .up_to_n_times(1)
        .mount(&mock)
        .await;
    serve(&mock, "/x/master.m3u8", ENGLISH_DEFAULT.as_bytes().to_vec()).await;
    serve_media(&mock, ENGLISH_DEFAULT, media.path()).await;
    download_from(&mock, ENGLISH_DEFAULT, "dub", "720", &["yt-dlp", "ffmpeg"])
        .await
        .expect("the download runs")
}

/// The file holds one audio stream and one video stream: the split
/// ran, so the variant was not downloaded alone and silent.
fn holds_sound(streams: &[serde_json::Value]) {
    let count = |kind: &str| streams.iter().filter(|s| s["codec_type"] == kind).count();
    assert_eq!(count("audio"), 1, "{streams:?}");
    assert_eq!(count("video"), 1, "{streams:?}");
}

#[tokio::test]
async fn ytdlp_keeps_the_sound_when_the_read_before_it_fails() {
    holds_sound(&downloaded_past_a_lost_read(ResponseTemplate::new(500)).await);
}

#[tokio::test]
async fn ytdlp_keeps_the_sound_when_the_read_before_it_runs_out_of_time() {
    let slow = ResponseTemplate::new(200)
        .set_body_string(ENGLISH_DEFAULT)
        .set_delay(
            crate::commands::audio_hint::AUDIO_HINT_DEADLINE + std::time::Duration::from_secs(1),
        );
    holds_sound(&downloaded_past_a_lost_read(slow).await);
}
