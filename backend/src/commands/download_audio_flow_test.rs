//! A download of a dub starts on the dubbed audio: yt-dlp, and the
//! ffmpeg fallback, are told the language of the rendition the audio
//! rule picks for the master the download resolved
//! ([`crate::scraper::audio_track`]).
//!
//! Unix-only, like every case that stages a stub tool as a shell
//! script.

use super::*;
use crate::scraper::audio_track::AudioHint;
use crate::scraper::table_provider::TableProvider;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// megaplay.buzz's master for a dub episode: Japanese is the default.
const JAPANESE_DEFAULT: &str =
    include_str!("../../../tests/fixtures/hls/dual_audio_japanese_default.m3u8");

/// The format yt-dlp is given for the English rendition, of a master
/// it downloads whole.
const ENGLISH_FIRST: &str = "bv*+ba[language=en]/bv*+ba/b";

/// The format yt-dlp is given for the English rendition of a master
/// whose audio sits in renditions of its own, as this one's does: the
/// video and the audio as two parts, which ffmpeg joins
/// ([`super::split`]).
const ENGLISH_APART: &str = "bv*,ba[language=en]";

fn stage_tool(dir: &std::path::Path, name: &str, script: &str) {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join(name);
    std::fs::write(&p, format!("#!/bin/sh\n{script}\n")).expect("write stub");
    let mut perms = std::fs::metadata(&p).expect("meta").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&p, perms).expect("chmod");
}

/// The line a [`recording`] tool logs after its arguments. Not a blank
/// line: a relayed run passes an empty argument.
const END: &str = "::end::";

/// A tool that appends its arguments, one per line and [`END`] after,
/// to `log`, and writes a file where it was told to.
fn recording(log: &std::path::Path) -> String {
    format!(
        "printf '%s\\n' \"$@\" {END} >> {}\nprev=\"\"\nlast=\"\"\nfor a in \"$@\"; do if [ \"$prev\" = \"-o\" ]; then a=$(printf '%s' \"$a\" | sed 's/%%/%/g'); printf video > \"$a\"; fi; prev=\"$a\"; last=\"$a\"; done\ncase \"$0\" in *ffmpeg) printf video > \"$last\";; esac\nexit 0",
        crate::stub_file::sh_quote(log)
    )
}

/// Each run's arguments, from a [`recording`] log.
fn runs(log: &std::path::Path) -> Vec<Vec<String>> {
    let mut runs = Vec::new();
    let mut run = Vec::new();
    for line in std::fs::read_to_string(log).expect("the tool ran").lines() {
        if line == END {
            runs.push(std::mem::take(&mut run));
        } else {
            run.push(line.to_string());
        }
    }
    runs
}

fn english() -> AudioHint {
    AudioHint {
        language: "en".into(),
        others: vec!["ja".into()],
        covers_all: true,
    }
}

fn source() -> StreamSource {
    StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    }
}

async fn spawn_with(bin: &std::path::Path, dest: &std::path::Path, audio: Option<&AudioHint>) {
    spawn_download_tool_for(
        &source(),
        dest,
        "Show Episode 2",
        None,
        &bin.display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |_| {},
        &super::super::download_pacing::Pacing::never(),
        &super::super::download_audio::ToolSelection {
            audio: audio.cloned(),
            ..Default::default()
        },
        None,
    )
    .await
    .expect("the transfer runs");
}

#[tokio::test]
async fn ytdlp_is_given_the_hinted_languages_format() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    stage_tool(bin.path(), "yt-dlp", &recording(&log));
    spawn_with(bin.path(), dest.path(), Some(&english())).await;
    let run = &runs(&log)[0];
    let f = run.iter().position(|a| a == "-f").expect("a format");
    assert_eq!(run[f + 1], ENGLISH_FIRST);
}

#[tokio::test]
async fn ffmpeg_discards_the_other_languages_before_its_input() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    stage_tool(bin.path(), "ffmpeg", &recording(&log));
    spawn_with(bin.path(), dest.path(), Some(&english())).await;
    let run = &runs(&log)[0];
    let discard = run
        .iter()
        .position(|a| a == "-discard:a:m:language:ja")
        .expect("the Japanese audio is discarded");
    assert_eq!(run[discard + 1], "all");
    let input = run.iter().position(|a| a == "-i").expect("an input");
    assert!(discard < input, "an input option goes before -i: {run:?}");
}

/// Where `-metadata:s:a:0 language=<code>` sits in `run`, which must
/// be after the input and its `-c copy`, among the output's options:
/// right before the output, the run's last argument.
fn assert_tagged_before_the_output(run: &[String], code: &str) {
    let at = run
        .iter()
        .position(|a| a == "-metadata:s:a:0")
        .unwrap_or_else(|| panic!("the kept audio is tagged: {run:?}"));
    assert_eq!(run[at + 1], format!("language={code}"), "{run:?}");
    let input = run.iter().position(|a| a == "-i").expect("an input");
    let copy = run
        .windows(2)
        .position(|w| w[0] == "-c" && w[1] == "copy")
        .expect("a stream copy");
    assert!(input < copy && copy < at, "an output option: {run:?}");
    assert_eq!(at + 2, run.len() - 1, "the output follows: {run:?}");
}

#[tokio::test]
async fn ffmpeg_tags_the_kept_audio_as_an_output_option() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    stage_tool(bin.path(), "ffmpeg", &recording(&log));
    spawn_with(bin.path(), dest.path(), Some(&english())).await;
    assert_tagged_before_the_output(&runs(&log)[0], "eng");
}

#[tokio::test]
async fn ffmpeg_tags_nothing_without_a_hint() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    stage_tool(bin.path(), "ffmpeg", &recording(&log));
    spawn_with(bin.path(), dest.path(), None).await;
    let run = &runs(&log)[0];
    assert!(!run.iter().any(|a| a.starts_with("-metadata")), "{run:?}");
}

#[tokio::test]
async fn no_hint_gives_the_tools_nothing_new() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    stage_tool(bin.path(), "yt-dlp", &recording(&log));
    spawn_with(bin.path(), dest.path(), None).await;
    assert!(!runs(&log)[0].iter().any(|a| a == "-f"));
}

/// A show whose two episodes stream in dub from the dual-audio master
/// on `mock`.
fn dub_show(mock: &MockServer) -> std::sync::Arc<TableProvider> {
    let master = format!("{}/x/master.m3u8", mock.uri());
    std::sync::Arc::new(
        TableProvider::one_show(
            "",
            ("dub-show-31", "Dub Show"),
            &[(3101, 1), (3102, 2)],
            &[],
            "",
        )
        .stream(3101, "dub", &master)
        .stream(3102, "dub", &master)
        // The resolve reads the master as the host serves it: whether
        // its audio sits in renditions of their own is the resolve's
        // finding, which the download goes by.
        .playlist(&master, JAPANESE_DEFAULT.to_string()),
    )
}

async fn serving_the_master() -> MockServer {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/x/master.m3u8"))
        .respond_with(ResponseTemplate::new(200).set_body_string(JAPANESE_DEFAULT))
        .mount(&mock)
        .await;
    mock
}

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

/// Download `episode` of the dub show in `mode` with a recording
/// yt-dlp, and return each run's arguments.
async fn download_runs(episode: &str, mode: &str) -> Vec<Vec<String>> {
    let mock = serving_the_master().await;
    let provider = dub_show(&mock);
    let td = tempfile::tempdir().expect("td");
    let state = state_for(&td, &provider);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = td.path().join("calls.log");
    stage_tool(bin.path(), "yt-dlp", &recording(&log));
    // The ffmpeg that joins the parts yt-dlp fetches apart.
    stage_tool(
        bin.path(),
        "ffmpeg",
        &recording(&td.path().join("ffmpeg.log")),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Dub Show",
        "episode": episode,
        "mode": mode,
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_| {})
        .await
        .expect("the download runs");
    runs(&log)
}

fn format_of(run: &[String]) -> Option<&str> {
    let f = run.iter().position(|a| a == "-f")?;
    run.get(f + 1).map(String::as_str)
}

#[tokio::test]
async fn a_dub_download_starts_on_the_dubbed_audio() {
    let runs = download_runs("2", "dub").await;
    assert_eq!(runs.len(), 1);
    assert_eq!(format_of(&runs[0]), Some(ENGLISH_APART), "{runs:?}");
}

#[tokio::test]
async fn each_episode_of_a_dub_range_starts_on_the_dubbed_audio() {
    let runs = download_runs("1-2", "dub").await;
    assert_eq!(runs.len(), 2);
    for run in &runs {
        assert_eq!(format_of(run), Some(ENGLISH_APART), "{runs:?}");
    }
}

/// A download at a set quality of a master whose audio sits in
/// renditions of its own gets the master, the quality as yt-dlp's
/// resolution sort and the dub's audio, fetched apart — not one
/// variant, whose segments carry no audio at all.
#[tokio::test]
async fn a_set_quality_dub_download_keeps_the_audio() {
    let mock = serving_the_master().await;
    let master = format!("{}/x/master.m3u8", mock.uri());
    // The resolve validates the master and the variant through the
    // provider; the tools fetch from the CDN.
    let provider = std::sync::Arc::new(
        TableProvider::one_show("", ("dub-show-31", "Dub Show"), &[(3101, 1)], &[], "")
            .stream(3101, "dub", &master)
            .playlist(&master, JAPANESE_DEFAULT.to_string())
            .playlist(
                &format!("{}/x/index-f2.m3u8", mock.uri()),
                "#EXTM3U\n".to_string(),
            ),
    );
    let td = tempfile::tempdir().expect("td");
    let state = state_for(&td, &provider);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = td.path().join("calls.log");
    stage_tool(bin.path(), "yt-dlp", &recording(&log));
    // The ffmpeg that joins the parts yt-dlp fetches apart.
    stage_tool(
        bin.path(),
        "ffmpeg",
        &recording(&td.path().join("ffmpeg.log")),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Dub Show",
        "episode": "1",
        "mode": "dub",
        "quality": "720",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_| {})
        .await
        .expect("the download runs");
    let runs = runs(&log);
    assert!(runs[0].contains(&master), "{runs:?}");
    assert!(
        runs[0]
            .windows(2)
            .any(|w| w[0] == "-S" && w[1] == "res:720"),
        "{runs:?}"
    );
    assert_eq!(format_of(&runs[0]), Some(ENGLISH_APART), "{runs:?}");
}

/// The ffmpeg fallback of a download at a set quality, from a master
/// whose audio is separate, leaves the other variants' video out, so
/// its own selection takes the height asked for, not the highest.
#[tokio::test]
async fn the_ffmpeg_fallback_keeps_a_set_quality() {
    let mock = serving_the_master().await;
    let master = format!("{}/x/master.m3u8", mock.uri());
    let provider = std::sync::Arc::new(
        TableProvider::one_show("", ("dub-show-31", "Dub Show"), &[(3101, 1)], &[], "")
            .stream(3101, "dub", &master)
            .playlist(&master, JAPANESE_DEFAULT.to_string()),
    );
    let td = tempfile::tempdir().expect("td");
    let state = state_for(&td, &provider);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = td.path().join("calls.log");
    stage_tool(bin.path(), "ffmpeg", &recording(&log));
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Dub Show",
        "episode": "1",
        "mode": "dub",
        "quality": "720",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_| {})
        .await
        .expect("the download runs");
    let run = &runs(&log)[0];
    let input = run.iter().position(|a| a == "-i").expect("an input");
    for bitrate in ["5500000", "800000"] {
        let at = run
            .iter()
            .position(|a| *a == format!("-discard:v:m:variant_bitrate:{bitrate}"))
            .unwrap_or_else(|| panic!("{bitrate} is left out: {run:?}"));
        assert!(at < input && run[at + 1] == "all", "{run:?}");
    }
    assert!(!run
        .iter()
        .any(|a| a == "-discard:v:m:variant_bitrate:2800000"));
    // And the dub's audio, the one the discards leave, is tagged
    // English for the file.
    assert_tagged_before_the_output(run, "eng");
}
