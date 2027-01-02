#[cfg(unix)]
use super::parts::parts_dir;
use super::*;
use crate::scraper::table_provider::TableProvider;

/// A directory `find_tool` accepts as holding an installed yt-dlp.
///
/// For cases whose subject is the provider walk rather than the
/// transfer: `download_with_tools` refuses before it resolves anything
/// when no tool is installed, so a walk case with an empty search path
/// never reaches the walk. Nothing here is ever spawned — these cases
/// end before a tool would run — which is why a file is enough.
/// Portable because `is_executable` reduces to `is_file` off unix.
fn dir_with_a_findable_tool() -> tempfile::TempDir {
    let dir = tempfile::tempdir().expect("bin");
    let p = dir.path().join("yt-dlp");
    std::fs::write(&p, "#!/bin/sh\nexit 0\n").expect("write stub");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = std::fs::metadata(&p).expect("meta").permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&p, perms).expect("chmod");
    }
    dir
}

#[cfg(unix)]
/// Shell that writes `body` to the path the tool is handed after `-o`,
/// read as yt-dlp reads its output template, every `%%` a single `%`:
/// where a real downloader puts its output. Every stub here that writes
/// to `-o` reads it the same way, so a `%` the app doubles in the path
/// lands where yt-dlp would write it.
///
/// Stubs used to hardcode the target name, which was the same thing
/// while the tools wrote there directly. It is not any more: a
/// transfer writes to a scratch name and the finished file is
/// published afterwards, so a stub that writes to the target is
/// standing in for something no tool does.
fn writes_its_output(body: &str) -> String {
    format!(
        "prev=\"\"\nfor a in \"$@\"; do if [ \"$prev\" = \"-o\" ]; then a=$(printf '%s' \"$a\" | sed 's/%%/%/g');          printf '{body}' > \"$a\"; fi; prev=\"$a\"; done"
    )
}

#[cfg(unix)]
/// A stub fragment that writes `body` to its last argument: where
/// ffmpeg is told to put its output, the transfer's scratch.
fn writes_its_last_argument(body: &str) -> String {
    format!("for a in \"$@\"; do last=\"$a\"; done; printf '{body}' > \"$last\"")
}

#[cfg(unix)]
fn stage_tool(dir: &std::path::Path, name: &str, script: &str) {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join(name);
    std::fs::write(&p, format!("#!/bin/sh\n{script}\n")).expect("write stub");
    let mut perms = std::fs::metadata(&p).expect("meta").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&p, perms).expect("chmod");
}

#[cfg(unix)]
#[test]
fn find_tool_scans_past_a_non_executable_file() {
    // An extracted binary that never got chmod +x is a regular file
    // with the right name. Stopping the search there hides a usable
    // yt-dlp in a later directory and the spawn dies with Network —
    // an install with no ffmpeg then fails despite shipping a
    // working downloader.
    use std::os::unix::fs::PermissionsExt;
    let dud = tempfile::tempdir().expect("dud");
    let good = tempfile::tempdir().expect("good");
    std::fs::write(dud.path().join("yt-dlp"), b"not executable").expect("stage");
    let real = good.path().join("yt-dlp");
    std::fs::write(&real, b"#!/bin/sh\nexit 0\n").expect("stage");
    std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    let path_env = format!("{}:{}", dud.path().display(), good.path().display());
    assert_eq!(
        find_tool(&path_env, "yt-dlp", &[""]),
        Some(real),
        "the scan continues past an unusable entry"
    );
}

#[cfg(unix)]
#[test]
fn find_tool_widens_names_with_the_platform_suffix_table() {
    // Windows installs name the tools yt-dlp.exe / ffmpeg.exe.
    // The scan builds and tests each full path itself — Windows
    // command resolution never runs, so PATHEXT cannot widen the
    // name for us. The suffix table is explicit, like the curl
    // transport's resolver.
    let bin = tempfile::tempdir().expect("bin");
    stage_tool(bin.path(), "yt-dlp.exe", "exit 0");
    let path_env = bin.path().display().to_string();
    assert_eq!(
        find_tool(&path_env, "yt-dlp", &["", ".exe"]),
        Some(bin.path().join("yt-dlp.exe"))
    );
    // The bare name still wins where both exist.
    stage_tool(bin.path(), "ffmpeg.exe", "exit 0");
    stage_tool(bin.path(), "ffmpeg", "exit 0");
    assert_eq!(
        find_tool(&path_env, "ffmpeg", &["", ".exe"]),
        Some(bin.path().join("ffmpeg"))
    );
    // A name on no suffix stays a miss.
    assert_eq!(find_tool(&path_env, "aria2c", &["", ".exe"]), None);
}

#[cfg(unix)]
#[tokio::test]
async fn tool_spawn_prefers_ytdlp_and_passes_v5_arguments() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"ytdlp $*\" >&2\n{}\nexit 0",
            writes_its_output("video")
        ),
    );
    stage_tool(bin.path(), "ffmpeg", "echo ffmpeg-ran >&2; exit 0");
    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("yt-dlp path succeeds");
    let joined = lines.join("\n");
    assert!(joined.contains("ytdlp"), "yt-dlp ran: {joined}");
    assert!(
        joined.contains("--fragment-retries infinite") && joined.contains("-N 16"),
        "v5's arguments ride along: {joined}"
    );
    assert!(
        dest.path().join("Show Episode 2.mp4").exists(),
        "the published file carries the name the CLI would have used"
    );
    assert!(!joined.contains("ffmpeg-ran"), "no fallback on success");
}

#[cfg(unix)]
#[tokio::test]
async fn tool_spawn_maps_quality_onto_ytdlps_resolution_sort() {
    // v5's -d downloads the variant select_quality chose; the
    // native tool spawn hands yt-dlp the master and expresses the
    // same preference through its resolution sort.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"ytdlp $*\" >&2; {}; exit 0",
            writes_its_output("video")
        ),
    );
    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "X",
        Some("720"),
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("runs");
    assert!(
        lines.join("\n").contains("-S res:720"),
        "numeric quality becomes a resolution sort: {lines:?}"
    );

    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        // Another episode: the first run's is already at "X".
        "Y",
        Some("worst"),
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("runs");
    assert!(
        lines.join("\n").contains("-S +res"),
        "worst prefers the smallest variant: {lines:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn tool_spawn_falls_back_to_ffmpeg_when_ytdlp_fails() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(bin.path(), "yt-dlp", "echo boom >&2; exit 1");
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "printf '%s\\n' \"ffmpeg $*\" >&2; {}; exit 0",
            writes_its_last_argument("video")
        ),
    );
    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("ffmpeg fallback succeeds");
    let joined = lines.join("\n");
    assert!(
        joined.contains("-c copy"),
        "ffmpeg stream-copies the resolved url: {joined}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_yt_dlp_that_exits_cleanly_having_written_nothing_falls_back_to_ffmpeg() {
    // A clean exit with no episode is a failed yt-dlp run, and a failed
    // run retries the whole stream through ffmpeg when one is there, as
    // one that exited non-zero does.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(bin.path(), "yt-dlp", "exit 0");
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!("{}; exit 0", writes_its_last_argument("video")),
    );
    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("the ffmpeg fallback delivers the episode");
    assert_eq!(
        std::fs::read(dest.path().join("Show Episode 2.mp4")).expect("the episode"),
        b"video"
    );
    assert!(
        lines.iter().any(|l| l == "status.download.retry_ffmpeg"),
        "the dock is told the download retries: {lines:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn tool_spawn_with_no_tools_is_a_config_error() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "X",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(5),
        &mut |_l: &str| {},
    )
    .await;
    assert!(matches!(got, Err(AniError::FfmpegMissing)));
}

fn native_test_state(
    td: &tempfile::TempDir,
    provider: &std::sync::Arc<TableProvider>,
) -> crate::app::AppState {
    use crate::meta::kitsu::KitsuClient;
    use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
    crate::app::AppState {
        secret: AppSecret::random(),
        sessions: SessionTable::new(),
        proxy_http: crate::offline::client(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: crate::offline::client(),
        proxy_origin: ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: td.path().join("history"),
        providers: crate::provider_set::ProviderSet::for_tests()
            .with_stub(std::sync::Arc::clone(provider)),
        image_cache_dir: td.path().join("images"),
        cache_pool: crate::cache::open_in_memory().expect("in-mem cache pool"),
        kitsu: KitsuClient::with_base(crate::offline::client(), "http://127.0.0.1:1"),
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

/// Provider fixture for the range tests: one show every search finds,
/// two episodes, each streaming in sub from a master that validates. Unix-gated with the stub-tool
/// tests that drive it.
#[cfg(unix)]
fn stub_range_show() -> std::sync::Arc<TableProvider> {
    std::sync::Arc::new(
        TableProvider::one_show(
            "",
            ("range-show-21", "Range Show"),
            &[(2101, 1), (2102, 2)],
            &[],
            "",
        )
        .stream(2101, "sub", "https://cdn.example/m/2101/master.m3u8")
        .stream(2102, "sub", "https://cdn.example/m/2102/master.m3u8"),
    )
}

#[cfg(unix)]
#[tokio::test]
async fn a_range_download_resolves_and_spawns_per_episode() {
    // The Download All/Range UI sends "1-12"-shaped episode
    // values; the script's own `-e 1-12` looped over episodes. The
    // native path must do the same: one pick, then per-episode
    // resolution and one tool run per episode — not hand the
    // whole range to the episode resolver, which matches a single
    // tag and dies with NoResults before any transfer starts.
    let server = stub_range_show();
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"$*\" >> {}\n{}\nexit 0",
            crate::stub_file::sh_quote(&log),
            writes_its_output("video")
        ),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Range Show",
        "episode": "1-2",
        "mode": "sub",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    let mut progress: Vec<String> = Vec::new();
    download_with_tools(&state, &args, &path_env, |p| progress.push(p.line))
        .await
        .expect("the range downloads episode by episode");
    let calls = std::fs::read_to_string(&log).expect("the tool ran");
    let lines: Vec<&str> = calls.lines().collect();
    assert_eq!(lines.len(), 2, "one tool run per episode: {calls}");
    assert!(
        progress.iter().any(|l| l.starts_with("Playing episode 1")),
        "the range loop announces each episode in the shape the dock's \
         progress parser consumes (`Playing episode N`): {progress:?}"
    );
    assert!(
        progress.iter().any(|l| l.starts_with("Playing episode 2")),
        "both iterations announce: {progress:?}"
    );
    assert!(
        dest.path()
            .join("Range Show")
            .join("Range Show Episode 1.mp4")
            .exists(),
        "first run publishes episode 1"
    );
    assert!(
        dest.path()
            .join("Range Show")
            .join("Range Show Episode 2.mp4")
            .exists(),
        "second run publishes episode 2"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_range_download_names_each_episode_by_the_file_safe_title() {
    // The range loop builds its own names: a title with a colon must
    // come out as the single-episode path spells it, or Windows writes
    // each episode into a hidden stream of a file named up to the colon.
    let server = std::sync::Arc::new(
        TableProvider::one_show(
            "",
            ("range-colon-22", "Range Show: Beerus"),
            &[(2201, 1)],
            &[],
            "",
        )
        .stream(2201, "sub", "https://cdn.example/m/2201/master.m3u8"),
    );
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("video")),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Range Show: Beerus",
        "episode": "1-1",
        "mode": "sub",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    download_with_tools(&state, &args, &path_env, |_| {})
        .await
        .expect("the range downloads");
    let names: Vec<String> = std::fs::read_dir(dest.path().join("Range Show - Beerus"))
        .expect("dest")
        .filter_map(|e| e.ok().map(|e| e.file_name().to_string_lossy().into_owned()))
        .collect();
    assert!(
        dest.path()
            .join("Range Show - Beerus")
            .join("Range Show - Beerus Episode 1.mp4")
            .exists(),
        "the episode is published under the file-safe title: {names:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_downloaded_episode_of_a_dotted_title_and_its_subtitles_are_visible() {
    // Linux and macOS hide a name that starts with a dot: ".hack//Sign"
    // saved its episode as ".hack--Sign Episode 1.mp4", beside a
    // ".hack--Sign Episode 1.en.vtt", and the user saw neither.
    use crate::scraper::provider::{StreamSource, SubtitleTrack};
    use wiremock::matchers::{method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let subs = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .respond_with(ResponseTemplate::new(200).set_body_string("WEBVTT\n"))
        .mount(&subs)
        .await;
    let server = std::sync::Arc::new(
        TableProvider::one_show("", ("dot-hack-23", ".hack//Sign"), &[(2301, 1)], &[], "")
            .stream_from(
                2301,
                "sub",
                StreamSource {
                    master_url: "https://cdn.example/m/2301/master.m3u8".into(),
                    referer: None,
                    subtitles: vec![SubtitleTrack {
                        lang: "en".into(),
                        label: "English".into(),
                        default: true,
                        url: format!("{}/subs/en.vtt", subs.uri()),
                    }],
                    separate_audio: false,
                },
            ),
    );
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("video")),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": ".hack//Sign",
        "episode": "1-1",
        "mode": "sub",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    download_with_tools(&state, &args, &path_env, |_| {})
        .await
        .expect("the range downloads");
    // The show's folder drops the dots too, and the episode lands in it.
    let names_in = |dir: &std::path::Path| -> Vec<String> {
        std::fs::read_dir(dir)
            .map(|d| {
                d.filter_map(|e| e.ok().map(|e| e.file_name().to_string_lossy().into_owned()))
                    .collect()
            })
            .unwrap_or_default()
    };
    let show = dest.path().join("hack--Sign");
    let names = names_in(&show);
    for name in ["hack--Sign Episode 1.mp4", "hack--Sign Episode 1.en.vtt"] {
        assert!(
            show.join(name).is_file(),
            "{name} is published under a visible name: {names:?}"
        );
    }
    let chosen = names_in(dest.path());
    assert!(
        !names.iter().chain(&chosen).any(|n| n.starts_with(".hack")),
        "nothing of the episode is hidden: {chosen:?} {names:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_range_download_stops_at_the_first_failing_episode() {
    // "1-3" on a two-episode listing: episodes 1 and 2 transfer,
    // episode 3 resolves to the typed dead end and the loop stops
    // there — the script's own loop dies mid-range the same way.
    let server = stub_range_show();
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"$*\" >> {}; {}; exit 0",
            crate::stub_file::sh_quote(&log),
            writes_its_output("video")
        ),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Range Show",
        "episode": "1-3",
        "mode": "sub",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    let err = download_with_tools(&state, &args, &path_env, |_p| {})
        .await
        .expect_err("episode 3 does not exist");
    assert!(
        matches!(err, AniError::EpisodeUnavailable),
        "the show is there, the third episode is not: {err:?}"
    );
    let calls = std::fs::read_to_string(&log).expect("the first two episodes ran");
    assert_eq!(
        calls.lines().count(),
        2,
        "the loop stops at the dead episode: {calls}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_download_finds_the_bundled_tools_without_a_system_install() {
    // Packaged builds place yt-dlp (and on Windows ffmpeg) under
    // resources/bin — state.bundled_bin. A user with no global
    // install must not see FfmpegMissing: the bundle joins the tool
    // search ahead of PATH, exactly as the subprocess path prepended
    // it through its options and the curl resolver ranks its
    // bundled directory first.
    let server = stub_range_show();
    let td = tempfile::tempdir().expect("td");
    let mut state = native_test_state(&td, &server);
    let bundle = tempfile::tempdir().expect("bundle");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    stage_tool(
        bundle.path(),
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"$*\" >> {}\n{}\nexit 0",
            crate::stub_file::sh_quote(&log),
            writes_its_output("video")
        ),
    );
    state.bundled_bin = Some(bundle.path().to_path_buf());
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Range Show",
        "episode": "1",
        "mode": "sub",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, "", |_p| {})
        .await
        .expect("the bundled tool downloads");
    let calls = std::fs::read_to_string(&log).expect("the bundled tool ran");
    assert!(
        calls.contains("master.m3u8"),
        "the bundled yt-dlp carried the transfer: {calls}"
    );
    assert!(
        dest.path()
            .join("Range Show")
            .join("Range Show Episode 1.mp4")
            .exists(),
        "and its output was published under the episode's name"
    );
}

#[tokio::test(start_paused = true)]
async fn a_range_downloads_pick_stops_at_the_resolution_deadline() {
    // The range path walks aliases and candidate listings itself
    // rather than going through resolve_native_bounded, so a slow
    // provider can leave it resolving for minutes before the first
    // transfer starts — past the gate's half-open trial lifetime.
    // The pick carries the same outer deadline the play path does;
    // the per-episode transfer deadlines are separate and stay.
    let server =
        std::sync::Arc::new(TableProvider::new().delaying(std::time::Duration::from_secs(19)));
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let dest = tempfile::tempdir().expect("dest");
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Slow Show",
        "episode": "1-4",
        "mode": "sub",
        "alt_titles": "a\nb\nc\nd\ne\nf",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let bin = dir_with_a_findable_tool();
    let got = download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {}).await;
    assert!(
        matches!(got, Err(AniError::Timeout)),
        "a stalled pick ends as a timeout: {got:?}"
    );
}

/// Returns once the file at `path` holds something, watched off the
/// runtime: a timer would not fire while the clock stands still
/// ([`crate::held::frozen_until`]). A spawn `busy` sees retried meanwhile
/// has the clock moved on far enough for its retry's sleep to end.
///
/// # Panics
/// When nothing is written within 30 s of real time: a watch that gave
/// up and returned would hand the clock back, and let a test that needs
/// the clock to have stood still pass without it.
#[cfg(unix)]
async fn written(mut path: std::path::PathBuf, mut busy: crate::held::Queue) {
    enum Seen {
        Written,
        Busy,
        Never,
    }
    loop {
        let watch = tokio::task::spawn_blocking(move || {
            let until = std::time::Instant::now() + std::time::Duration::from_secs(30);
            let seen = loop {
                if std::fs::read_to_string(&path).is_ok_and(|body| !body.trim().is_empty()) {
                    break Seen::Written;
                }
                if busy.has_joined() {
                    break Seen::Busy;
                }
                if std::time::Instant::now() >= until {
                    break Seen::Never;
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            };
            (seen, path, busy)
        });
        let (seen, p, b) = watch.await.expect("the watch ends");
        match seen {
            Seen::Written => return,
            Seen::Never => panic!("{} was never written", p.display()),
            Seen::Busy => {
                (path, busy) = (p, b.again());
                // Two ticks past the sleep: tokio rounds a timer up to the
                // next millisecond, and the clock may sit between two.
                tokio::time::advance(std::time::Duration::from_millis(12)).await;
            }
        }
    }
}

/// A retry the watch sees on a clock that stands still gets past its
/// sleep: the watch moves the clock on far enough.
#[cfg(unix)]
#[tokio::test]
async fn a_busy_retry_the_watch_sees_gets_past_its_sleep() {
    let dir = tempfile::tempdir().expect("dir");
    let mark = dir.path().join("mark");
    let busy = crate::held::queue(mark.display().to_string());
    tokio::time::pause();
    // The clock stands still while a blocking task runs, as in
    // `frozen_until`.
    let (hold_still, still) = std::sync::mpsc::channel::<()>();
    let standing = tokio::task::spawn_blocking(move || {
        let _ = still.recv_timeout(std::time::Duration::from_secs(30));
    });
    let retry = {
        let mark = mark.clone();
        tokio::spawn(async move {
            crate::held::queued(&mark.display().to_string());
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            std::fs::write(&mark, "retried").expect("mark");
        })
    };
    written(mark.clone(), busy).await;
    // Seen while the clock still stands: the watch moved it past the
    // retry's sleep, not the clock given back below.
    assert!(
        mark.exists(),
        "the retry got past its sleep while the clock stood still"
    );
    drop(hold_still);
    standing.await.expect("the clock's hold ends");
    retry.await.expect("the retry");
    tokio::time::resume();
    assert!(
        mark.exists(),
        "the retry got past its sleep while the watch waited"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn the_ffmpeg_fallback_shares_the_transfer_deadline() {
    // The one-hour ceiling is the transfer's, not each tool's. A
    // yt-dlp run that burns most of it and then fails must leave the
    // ffmpeg fallback only what remains — otherwise a download can
    // stay active for nearly two hours under a deadline documented
    // as one.
    // The tools must die at the deadline itself: no other test's probe
    // may slow the tree kill meanwhile.
    let _probe_scope = crate::spawn::TREE_KILL_PROBE_SCOPE.lock().await;
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    // Each tool fits inside the deadline on its own, so a deadline per
    // tool lets the chain succeed; the two together do not. ffmpeg
    // marks a finished run, so a chain that ran to its end and only
    // then reported the timeout leaves the mark behind.
    // It marks its start as well, with its pid: a chain that timed out
    // before the fallback began says nothing about the fallback's
    // deadline, and the mark of a finish is ruled out only once the
    // process that would write it is gone.
    let started = dest.path().join("ffmpeg-started");
    let finished = dest.path().join("ffmpeg-finished");
    // yt-dlp runs until the test lets it fail, having moved the clock on
    // by the second it is taken to burn.
    let ytdlp_started = dest.path().join("yt-dlp-started");
    let ytdlp_fails = dest.path().join("yt-dlp-fails");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "echo $$ > {started}\nwhile [ ! -e {fails} ]; do sleep 0.01; done\nexit 1",
            started = crate::stub_file::sh_quote(&ytdlp_started),
            fails = crate::stub_file::sh_quote(&ytdlp_fails)
        ),
    );
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "printf 'total_size=0\\nprogress=continue\\n'\necho $$ > {started}\nsleep 2.5\ntouch {finished}\nexit 0",
            started = crate::stub_file::sh_quote(&started),
            finished = crate::stub_file::sh_quote(&finished)
        ),
    );
    // The clock stands still from the call until the fallback has
    // started ([`crate::held::frozen_until`]), but for the second yt-dlp
    // is taken to burn, which the test moves it on by: however slow the
    // machine, the chain reaches the fallback with two seconds of its
    // deadline left. From then on the clock moves only to the next timer,
    // so the deadline ends the chain at the moment it applies, which must
    // be the one it is given, from the call on — a deadline per tool
    // would end it a second later. That moment is read off the chain's
    // last speed report, which it gives as the run ends, before it takes
    // the tool's tree down: the teardown's own polling moves a paused
    // clock on by however long the kill takes.
    let deadline = std::time::Duration::from_secs(3);
    let mut reported: Vec<tokio::time::Instant> = Vec::new();
    // A spawn refused as busy — another test's fork still holding a
    // freshly staged stub — is retried after a short sleep, a timer that
    // would not fire while the clock stands still. The retry says so
    // ([`crate::held::queued`]), and the watch moves the clock on past
    // the sleep.
    let busy = |tool: &str| crate::held::queue(bin.path().join(tool).display().to_string());
    let (ytdlp_busy, ffmpeg_busy) = (busy("yt-dlp"), busy("ffmpeg"));
    let fallback_started = async {
        written(ytdlp_started.clone(), ytdlp_busy).await;
        tokio::time::advance(std::time::Duration::from_secs(1)).await;
        std::fs::write(&ytdlp_fails, "").expect("let yt-dlp fail");
        written(started.clone(), ffmpeg_busy).await;
    };
    let got = crate::held::frozen_until(
        tokio::time::timeout(
            // Only a guard against hanging the suite.
            std::time::Duration::from_secs(30),
            spawn_download_tool(
                &StreamSource {
                    master_url: "https://cdn.example/x/master.m3u8".into(),
                    referer: None,
                    subtitles: Vec::new(),
                    separate_audio: false,
                },
                dest.path(),
                "Show Episode 1",
                None,
                &bin.path().display().to_string(),
                deadline,
                &mut |line: &str| {
                    if line.starts_with(crate::commands::download_progress::RATE_STATUS) {
                        reported.push(tokio::time::Instant::now());
                    }
                },
            ),
        ),
        fallback_started,
    )
    .await;
    let (fallback_at, called) = (got.reached_at(), got.started());
    let got = got.out.expect("the chain returned");
    let ended = *reported
        .last()
        .expect("the fallback's run reported its end")
        - called;
    assert!(
        // The slack covers the timer's ticks and a busy spawn's
        // retries: the clock stood still from the call, so a deadline
        // that grew, or one each tool set afresh, ends the chain past it.
        ended <= deadline + std::time::Duration::from_millis(100),
        "the chain ended {ended:?} after the call on tokio's clock, past its {deadline:?} \
         deadline (the fallback started at {fallback_at:?})"
    );
    assert!(
        started.exists(),
        "the fallback ran: a chain cut off before it proves nothing about its deadline: {got:?}"
    );
    assert!(
        matches!(got, Err(ref e) if e.key() == "error.download.transfer_timeout"),
        "the fallback runs against what is left of the deadline: {got:?}"
    );
    let pid = std::fs::read_to_string(&started).expect("the fallback's pid");
    until_gone(pid.trim(), "the ffmpeg fallback").await;
    assert!(
        !finished.exists(),
        "and the whole chain ends at the deadline: ffmpeg was cut off, not run to its end"
    );
}

// Linux only, deliberately: ETXTBSY on exec of a file another
// process holds open for writing is a Linux guarantee. macOS does not
// report it — the spawn there simply succeeds — so the retry these
// two tests drive is unreachable on that platform and asserting it
// would be asserting the harness, not the code. The retry itself is
// platform-independent; only this way of provoking it is not.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_permanently_busy_executable_gives_up_at_the_deadline() {
    // The busy retry sits before the child exists, so the transfer
    // timeout never covers it: a tool held open for writing forever
    // spins the loop forever and the SSE request never reaches its
    // promised ceiling. The spawn loop runs under the same deadline.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(bin.path(), "yt-dlp", "exit 0");
    let _held = std::fs::OpenOptions::new()
        .write(true)
        .open(bin.path().join("yt-dlp"))
        .expect("hold the tool open for writing");
    let got = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        spawn_download_tool(
            &StreamSource {
                master_url: "https://cdn.example/x/master.m3u8".into(),
                referer: None,
                subtitles: Vec::new(),
                separate_audio: false,
            },
            dest.path(),
            "Show Episode 1",
            None,
            &bin.path().display().to_string(),
            std::time::Duration::from_millis(400),
            &mut |_l: &str| {},
        ),
    )
    .await
    .expect("the spawn loop must not outlive its deadline");
    assert!(
        matches!(got, Err(ref e) if e.key() == "error.download.transfer_timeout"),
        "a tool that never becomes runnable ends as a timeout: {got:?}"
    );
    // The renderer tells the transfer's deadline from the provider's
    // by the kind: a resolve that timed out transferred nothing.
    let Err(e) = got else {
        unreachable!("asserted above")
    };
    assert_eq!(
        serde_json::to_value(&e).expect("an error serializes")["kind"],
        "transfer_timeout"
    );
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_busy_executable_is_retried_rather_than_failed() {
    // exec of a file another process still holds open for WRITING
    // fails with ETXTBSY. It is transient by construction — the
    // writer closes microseconds later (an auto-update re-staging a
    // binary, the suite staging stubs) — so the spawn retries
    // instead of reporting the transient network verdict over a tool
    // that is about to be perfectly usable.
    //
    // A held write handle reproduces it exactly: the spawn cannot
    // exec while it lives, and must succeed once it is dropped.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let marker = dest.path().join("ran");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "touch {}; {}; exit 0",
            crate::stub_file::sh_quote(&marker),
            writes_its_output("video")
        ),
    );
    let held = std::fs::OpenOptions::new()
        .write(true)
        .open(bin.path().join("yt-dlp"))
        .expect("hold the tool open for writing");
    // Let go once the spawn has found the tool busy: a spawn that came
    // to it after the release would exec at once, retry nothing, and
    // prove nothing.
    let queue = crate::held::queue(bin.path().join("yt-dlp").display().to_string());
    let releaser = tokio::spawn(async move {
        queue.joined().await;
        drop(held);
    });
    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(20),
        &mut |_l: &str| {},
    )
    .await;
    releaser.await.expect("releaser");
    assert!(
        got.is_ok(),
        "a busy executable must be waited out, not reported as a failure: {got:?}"
    );
    assert!(marker.exists(), "the retried spawn actually ran the tool");
}

#[cfg(unix)]
#[tokio::test]
async fn the_download_tool_runs_in_a_normalized_environment() {
    // §5's subprocess contract: nothing the child prints may depend
    // on the terminal that launched the backend. yt-dlp and ffmpeg
    // both colorize when the inherited environment says to, and
    // every stderr line goes straight to the dock — whose
    // DownloadProgress promises ANSI-stripped text. The spawn sets
    // TERM=dumb and NO_COLOR=1, and the relay strips escapes anyway.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        // Report the inherited environment, then emit a colored line.
        &format!(
            "printf '%s\\n' \"TERM=$TERM NO_COLOR=$NO_COLOR\" >&2; printf '\\033[1;31mred progress\\033[0m\\n' >&2; {}; exit 0",
            writes_its_output("video")
        ),
    );
    let mut lines: Vec<String> = Vec::new();
    // The parent's own environment is left alone — mutating it would
    // race every other test in the process. The assertion holds
    // whatever it says, because the spawn sets these explicitly.
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("the stub succeeds");
    assert!(
        lines.iter().any(|l| l.contains("TERM=dumb")),
        "the child must see TERM=dumb: {lines:?}"
    );
    assert!(
        lines.iter().any(|l| l.contains("NO_COLOR=1")),
        "the child must see NO_COLOR=1: {lines:?}"
    );
    assert!(
        lines.iter().all(|l| !l.contains('\u{1b}')),
        "no escape sequence may reach the dock: {lines:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_mislabeled_ytdlp_success_is_discarded_and_typed() {
    // Without ffmpeg, yt-dlp can exit 0 after leaving raw MPEG-TS
    // under the requested .mp4 name, reporting it only through a
    // stderr warning. The subprocess runner detected that report,
    // deleted the mislabeled file and surfaced FfmpegMissing; the
    // direct runner must not launder the same run into a success
    // that leaves a corrupt download in the dock as completed.
    let server = stub_range_show();
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    // Filed in the show's folder, as a whole download is.
    let target = dest
        .path()
        .join("Range Show")
        .join("Range Show Episode 1.mp4");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "{writer}\n\
             echo 'WARNING: out: Possible MPEG-TS in MP4 container or malformed AAC timestamps. Install ffmpeg to fix this automatically' >&2\n\
             exit 0",
            writer = writes_its_output("\\107TSDATA")
        ),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Range Show",
        "episode": "1",
        "mode": "sub",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    let err = download_with_tools(&state, &args, &path_env, |_p| {})
        .await
        .expect_err("a mislabeled file is not a success");
    assert!(
        matches!(err, AniError::FfmpegMissing),
        "the tool's own report says ffmpeg was needed and absent: {err:?}"
    );
    assert!(
        !target.exists(),
        "the mislabeled file must not survive under the .mp4 name"
    );
}

#[tokio::test]
async fn a_range_download_surfaces_the_walks_clean_miss() {
    // The walk's own verdicts pass through untranslated: an
    // all-clean no-match is the typed NoResults, and no tool runs.
    // A catalogue that answers every search with nothing.
    let server = std::sync::Arc::new(TableProvider::new());
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let dest = tempfile::tempdir().expect("dest");
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Ghost Show",
        "episode": "1-2",
        "mode": "sub",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let bin = dir_with_a_findable_tool();
    let err = download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {})
        .await
        .expect_err("nothing matches");
    assert!(matches!(err, AniError::NoResults));
}

#[cfg(unix)]
#[tokio::test]
async fn cancelling_a_download_kills_the_tools_descendants() {
    // yt-dlp spawns its own helpers (ffmpeg for merges); aborting
    // the SSE task drops the Child, and kill_on_drop takes down
    // only the direct process. The teardown must address the
    // whole tree, like the subprocess downloader's group-kill
    // guard did — otherwise Cancel leaves an orphaned transfer
    // writing the file after the UI removed the row.
    //
    // The teardown must be the REAL one: a concurrently held
    // no-op probe would swallow the kill this test exists to
    // observe.
    let _probe_scope = crate::spawn::TREE_KILL_PROBE_SCOPE.lock().await;
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let pidfile = dest.path().join("helper.pid");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "sleep 30 &\n{}\nwait",
            crate::stub_file::publish(&pidfile, "echo $!")
        ),
    );
    let path_env = bin.path().display().to_string();
    let dest_dir = dest.path().to_path_buf();
    let task = tokio::spawn(async move {
        let _ = spawn_download_tool(
            &StreamSource {
                master_url: "https://cdn.example/x/master.m3u8".into(),
                referer: None,
                subtitles: Vec::new(),
                separate_audio: false,
            },
            &dest_dir,
            "Show Episode 1",
            None,
            &path_env,
            std::time::Duration::from_secs(60),
            &mut |_l: &str| {},
        )
        .await;
    });
    let mut waited_ms = 0u32;
    while !pidfile.exists() {
        assert!(waited_ms < 5_000, "helper never reported its pid");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        waited_ms += 50;
    }
    task.abort();
    let _ = task.await;
    let pid = std::fs::read_to_string(&pidfile)
        .expect("pidfile")
        .trim()
        .to_string();
    // The helper must die with the cancellation, not linger for
    // its full sleep. kill -0 probes liveness portably.
    let mut waited_ms = 0u32;
    let died = loop {
        let alive = std::process::Command::new("kill")
            .arg("-0")
            .arg(&pid)
            .status()
            .expect("probe")
            .success();
        if !alive {
            break true;
        }
        if waited_ms >= 5_000 {
            break false;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        waited_ms += 100;
    };
    if !died {
        let _ = std::process::Command::new("kill")
            .arg("-9")
            .arg(&pid)
            .status();
    }
    assert!(died, "the tool's descendant outlived the cancellation");
}

#[test]
fn download_args_round_trips_through_json_with_optional_fields() {
    // Wire shape mirror — same fields the renderer sends. Quality,
    // episode_count, alt_titles, kitsu_id, download_dir are all
    // optional; the modal only requires title + episode + mode.
    let body = serde_json::json!({
        "title": "Naruto Shippuuden",
        "episode": "5",
        "mode": "sub",
        "quality": "1080",
        "alt_titles": ["NARUTO -ナルト- 疾風伝"],
        "download_dir": "/tmp/dl",
    });
    let parsed: DownloadArgs = serde_json::from_value(body).expect("parse");
    assert_eq!(parsed.title, "Naruto Shippuuden");
    assert_eq!(parsed.episode, "5");
    assert_eq!(parsed.mode, "sub");
    assert_eq!(parsed.quality.as_deref(), Some("1080"));
    assert_eq!(
        parsed.alt_titles,
        vec!["NARUTO -ナルト- 疾風伝".to_string()]
    );
    assert_eq!(parsed.download_dir.as_deref(), Some("/tmp/dl"));
}

#[test]
fn download_args_alt_titles_accepts_newline_joined_string_for_sse_query_path() {
    // serde_urlencoded (the SSE GET path) can't decode repeated
    // ?alt_titles=a&alt_titles=b as a Vec, so the renderer joins
    // with \n. Same trick PlayArgs uses.
    let body = serde_json::json!({
        "title": "x",
        "episode": "1",
        "mode": "sub",
        "alt_titles": "a\nb\nc",
    });
    let parsed: DownloadArgs = serde_json::from_value(body).expect("parse");
    assert_eq!(
        parsed.alt_titles,
        vec!["a".to_string(), "b".to_string(), "c".to_string()]
    );
}

#[test]
fn resolve_dest_prefers_explicit_args_over_paths_helper() {
    let a = DownloadArgs {
        locale: None,
        title: "x".into(),
        episode: "1".into(),
        mode: "sub".into(),
        quality: None,
        episode_count: None,
        year: None,
        subtype: None,
        alt_titles: vec![],
        kitsu_id: None,
        download_dir: Some("/tmp/explicit".into()),
        version: None,
        caption: None,
    };
    let p = resolve_dest(&a).expect("ok");
    assert_eq!(p, PathBuf::from("/tmp/explicit"));
}

#[tokio::test]
async fn a_missing_tool_refuses_before_the_provider_is_touched() {
    // With neither yt-dlp nor ffmpeg installed the resolution cannot
    // be used for anything, so spending it is spending the user's
    // time and the provider's patience to arrive at an answer that
    // was knowable at the click. The install modal should be the
    // first thing that happens, not the thing that happens after a
    // walk — or instead of the walk's own failure, which is worse
    // still: a network error then hides the real cause.
    // A provider that knows nothing: the assertion is that it was
    // never asked, and its log records every request it receives.
    let server = std::sync::Arc::new(TableProvider::new());
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Range Show",
        "episode": "1",
        "mode": "sub",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    let err = download_with_tools(&state, &args, &path_env, |_p| {})
        .await
        .expect_err("no tool means no download");
    assert!(
        matches!(err, AniError::FfmpegMissing),
        "the absent tool is what the user is told about: {err:?}"
    );
    let hits = server.asked();
    assert!(
        hits.is_empty(),
        "the provider was walked before the tool check: {} request(s)",
        hits.len()
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_repackage_failure_retries_through_an_installed_ffmpeg() {
    // yt-dlp's warning names the condition — MPEG-TS left under the
    // .mp4 name — and suggests ffmpeg as the fix. It is not a report
    // that ffmpeg is absent, and the run condemns itself on the
    // warning alone, so an install with a working ffmpeg reached the
    // install modal and was told to install what it already had.
    //
    // The mislabeled file still goes: whatever ffmpeg writes must not
    // land on top of half a transfer in the wrong container.
    let server = stub_range_show();
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    // Filed in the show's folder, as a whole download is.
    let target = dest
        .path()
        .join("Range Show")
        .join("Range Show Episode 1.mp4");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "{writes}\n\
             echo 'WARNING: out: Possible MPEG-TS in MP4 container or malformed AAC timestamps. Install ffmpeg to fix this automatically' >&2\n\
             exit 0",
            writes = writes_its_output("\\107TSDATA")
        ),
    );
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!("{}\nexit 0", writes_its_last_argument("GOODMP4")),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Range Show",
        "episode": "1",
        "mode": "sub",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    let got = download_with_tools(&state, &args, &path_env, |_p| {}).await;
    assert!(
        got.is_ok(),
        "an installed ffmpeg must get the retry rather than the install modal: {got:?}"
    );
    assert_eq!(
        std::fs::read(&target).expect("ffmpeg wrote the file"),
        b"GOODMP4",
        "the retry's output replaces the mislabeled file"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn the_ffmpeg_retry_never_meets_what_ytdlp_left() {
    // The warning names two conditions and only one leaves MPEG-TS, so
    // the malformed-AAC half used to leave a real MP4 sitting under the
    // target name — and ffmpeg, spawned without `-y`, then refused to
    // write it. The retry failed on exactly the machines it exists for.
    //
    // Neither half can reach the target now. yt-dlp writes to a name
    // this run invented, that name is dropped when its own report
    // condemns it, and the retry gets a fresh one. The case pins that:
    // the two tools are handed different paths, and neither is the
    // user's.
    let server = stub_range_show();
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let target = dest
        .path()
        .join("Range Show")
        .join("Range Show Episode 1.mp4");
    let seen = dest.path().join("outputs");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            // A real MP4 header, not MPEG-TS: the shape that used to
            // survive the discard and block the retry.
            "prev=\"\"\nfor a in \"$@\"; do if [ \"$prev\" = \"-o\" ]; then a=$(printf '%s' \"$a\" | sed 's/%%/%/g'); \
             printf '%s\\n' \"$a\" >> {seen}; printf '\\000\\000\\000\\040ftypmp42' > \"$a\"; fi; prev=\"$a\"; done\n\
             echo 'WARNING: out: Possible MPEG-TS in MP4 container or malformed AAC timestamps. Install ffmpeg to fix this automatically' >&2\n\
             exit 0",
            seen = crate::stub_file::sh_quote(&seen)
        ),
    );
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "prev=\"\"\nfor a in \"$@\"; do if [ \"$prev\" = \"-i\" ]; then :; fi; prev=\"$a\"; done\n\
             last=\"\"\nfor a in \"$@\"; do last=\"$a\"; done\n\
             printf '%s\\n' \"$last\" >> {seen}\nprintf 'GOODMP4' > \"$last\"\nexit 0",
            seen = crate::stub_file::sh_quote(&seen)
        ),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Range Show",
        "episode": "1",
        "mode": "sub",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    download_with_tools(&state, &args, &path_env, |_p| {})
        .await
        .expect("the retry runs and publishes");

    let outputs: Vec<String> = std::fs::read_to_string(&seen)
        .expect("both tools recorded their output path")
        .lines()
        .map(str::to_string)
        .collect();
    assert_eq!(outputs.len(), 2, "both tools ran: {outputs:?}");
    assert_ne!(
        outputs[0], outputs[1],
        "the retry must start from a name yt-dlp never touched: {outputs:?}"
    );
    assert!(
        !outputs.iter().any(|o| o == &target.to_string_lossy()),
        "and neither tool is handed the user's own file: {outputs:?}"
    );
    assert_eq!(
        std::fs::read_to_string(&target).ok().as_deref(),
        Some("GOODMP4"),
        "what ffmpeg produced is what gets published"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn ffmpeg_also_writes_somewhere_other_than_the_target() {
    // The ffmpeg leg of the scratch rule. Its sibling above covers
    // yt-dlp, and the two reach the tool by different branches — the
    // one that only runs when yt-dlp is absent had no coverage of
    // where it writes.
    //
    // This case used to stage a file at the target and asserted that
    // ffmpeg was not handed it. That staging no longer runs a tool at
    // all: a download into a folder that already has the episode now
    // returns before spawning anything, so the assertion was reading
    // an argv file the stub never wrote. What it was protecting — an
    // earlier download surviving — is asserted directly by
    // `a_file_that_predates_the_download_is_kept` and by
    // `an_episode_already_in_the_folder_is_not_downloaded_again`. What
    // is left is the property those two do not reach, staged so the
    // tool actually runs.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let argv = dest.path().join("argv");
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            // ffmpeg takes its output as the last positional argument
            // rather than after `-o`, so the yt-dlp writer would fire
            // for neither the right path nor at all.
            "printf '%s\\n' \"$@\" > {argv}\n             for a in \"$@\"; do last=\"$a\"; done\n             printf 'video' > \"$last\"\nexit 0",
            argv = crate::stub_file::sh_quote(&argv)
        ),
    );
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Ffmpeg Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |_l: &str| {},
    )
    .await
    .expect("the download succeeds");

    let target = dest.path().join("Ffmpeg Show Episode 1.mp4");
    let seen = std::fs::read_to_string(&argv).expect("the stub recorded its argv");
    assert!(
        !seen.lines().any(|a| a == target.to_string_lossy()),
        "ffmpeg must be handed a scratch path, not the target: {seen}"
    );
    assert_eq!(
        std::fs::read_to_string(&target).ok().as_deref(),
        Some("video"),
        "and what it wrote has to end up at the target"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn the_repackage_retry_may_replace_the_file_it_condemned() {
    // The other half. Here yt-dlp wrote the target during this run and
    // reported it unusable, so the retry owns that path — and the
    // removal ahead of it is best-effort, which is why the flag has to
    // carry the case where the file could not be unlinked.
    let server = stub_range_show();
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let argv = dest.path().join("argv");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "{writes}\n\
             echo 'WARNING: out: Possible MPEG-TS in MP4 container or malformed AAC timestamps. Install ffmpeg to fix this automatically' >&2\n\
             exit 0",
            writes = writes_its_output("\\000\\000\\000\\040ftypmp42")
        ),
    );
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "printf '%s\\n' \"$@\" > {argv}\n{writes}\nexit 0",
            argv = crate::stub_file::sh_quote(&argv),
            writes = writes_its_last_argument("OK")
        ),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Range Show",
        "episode": "1",
        "mode": "sub",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {})
        .await
        .expect("the retry runs");
    let seen = std::fs::read_to_string(&argv).expect("stub recorded its argv");
    assert!(
        seen.lines().any(|a| a == "-y"),
        "the retry owns the target and must be allowed to replace it: {seen:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn two_downloads_of_one_target_do_not_overlap() {
    // The dock permits a second download of an episode already
    // downloading — `add` mints a fresh row per click without
    // consulting the ones it has — and both resolve to the same
    // `<title> Episode <n>.mp4`. Two tools then write one path.
    //
    // That was always a lost write. The repackage retry made it worse:
    // it removes the target and passes `-y`, so the invocation that
    // arrives second can delete and overwrite a file the first one has
    // already finished, and the dock reports both as complete.
    //
    // The stub brackets its run in a shared log. Serialized, the second
    // download waits for the first, finds its episode at the name and
    // starts no tool: the log reads start/end. Overlapping, both start
    // before either publishes: start/start/end/end.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("order");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "echo start >> {log}\nsleep 0.3\necho end >> {log}\n{writes}\nexit 0",
            log = crate::stub_file::sh_quote(&log),
            writes = writes_its_output("video")
        ),
    );
    let path_env = bin.path().display().to_string();
    let mut sink_one = |_l: &str| {};
    let mut sink_two = |_l: &str| {};
    let one_source = StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let one = spawn_download_tool(
        &one_source,
        dest.path(),
        "Same Show Episode 1",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut sink_one,
    );
    let two_source = StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let two = spawn_download_tool(
        &two_source,
        dest.path(),
        "Same Show Episode 1",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut sink_two,
    );
    let (a, b) = tokio::join!(one, two);
    a.expect("first run");
    b.expect("second run");
    let order = std::fs::read_to_string(&log).expect("the stub logged");
    assert_eq!(
        order.split_whitespace().collect::<Vec<_>>(),
        vec!["start", "end"],
        "two writers of one target must take turns, not overlap: {order:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn waiting_for_a_same_process_download_is_charged_to_the_deadline() {
    // The two waits are the same wait as far as the user is concerned:
    // a queued download sitting behind one that already owns the file.
    // Only the cross-instance one was charged to the transfer's
    // ceiling, because the deadline was created between them — so a
    // duplicate click waited out the first download's whole hour and
    // then started its own hour, while the same wait against another
    // app instance ended at the deadline.
    //
    // The duplicate here is a second call for the same target with the
    // first still running. The first stub outlives the second's
    // deadline; the second must give up at its own, not inherit a
    // fresh one when the mutex finally hands over.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let ran = dest.path().join("ran");
    let release = dest.path().join("release");
    stage_tool(
        bin.path(),
        "yt-dlp",
        // Records the run before it waits, so a spawn that is later
        // killed at its deadline still leaves evidence it happened; then
        // holds the file until the test lets it go, so the first call
        // still owns it for the whole of the duplicate's deadline.
        &format!(
            "echo ran >> {ran}\nwhile [ ! -e {release} ]; do sleep 0.05; done\n{writes}\nexit 0",
            ran = crate::stub_file::sh_quote(&ran),
            release = crate::stub_file::sh_quote(&release),
            writes = writes_its_output("video"),
        ),
    );
    let path_env = bin.path().display().to_string();
    let dir = dest.path().to_path_buf();
    let held = {
        let path_env = path_env.clone();
        let dir = dir.clone();
        tokio::spawn(async move {
            let mut sink = |_l: &str| {};
            spawn_download_tool(
                &StreamSource {
                    master_url: "https://cdn.example/x/master.m3u8".into(),
                    referer: None,
                    subtitles: Vec::new(),
                    separate_audio: false,
                },
                &dir,
                "Queued Show Episode 1",
                None,
                &path_env,
                std::time::Duration::from_secs(10),
                &mut sink,
            )
            .await
        })
    };
    // The first call has reached the tool before the duplicate arrives.
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        while !ran.exists() {
            assert!(
                !held.is_finished(),
                "the first call ended before its tool ran"
            );
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the first call reached its tool");

    let mut sink = |_l: &str| {};
    // The first call holds the file until the test lets it go, so the
    // duplicate's deadline is all that ends its wait. The clock is
    // paused for the wait ([`crate::held::paused_once`]), so it returns
    // at the deadline it applies, which must be the one it is given.
    let deadline = std::time::Duration::from_millis(300);
    let queued = crate::held::paused_once(
        tokio::time::timeout(
            // Only a guard against hanging the suite.
            std::time::Duration::from_secs(5),
            spawn_download_tool(
                &StreamSource {
                    master_url: "https://cdn.example/x/master.m3u8".into(),
                    referer: None,
                    subtitles: Vec::new(),
                    separate_audio: false,
                },
                &dir,
                "Queued Show Episode 1",
                None,
                &path_env,
                deadline,
                &mut sink,
            ),
        ),
        std::future::ready(()),
    )
    .await
    .ended_by(deadline, "the queued download's wait");
    let queued = queued.expect("the queued download must end at its own deadline");
    assert!(
        matches!(queued, Err(ref e) if e.key() == "error.download.transfer_timeout"),
        "a download that spends its deadline waiting for a same-process holder \
         has timed out, exactly as it would waiting for another instance: {queued:?}"
    );
    std::fs::write(&release, "").expect("release the first download");
    held.await.expect("join").expect("the first download runs");
    // The discriminating assertion. Timeout alone proves nothing here:
    // a queued call handed a fresh deadline still spawns its tool and
    // still times out on the transfer. What separates the two is
    // whether it spawned at all.
    let runs = std::fs::read_to_string(&ran).expect("the stub logged");
    assert_eq!(
        runs.lines().count(),
        1,
        "the queued download spent its deadline waiting, so it must never have \
         reached the tool: {runs:?}"
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn waiting_for_another_instance_is_bounded_by_the_transfer_deadline() {
    // `flock` parks the thread that calls it, and a parked thread is
    // not a future: cancelling the download drops the JoinHandle while
    // the closure stays inside the call. The dock's Cancel then looks
    // like it worked and the blocking pool is one thread down, so
    // repeated start-and-cancel walks the pool towards starving every
    // other blocking caller — and none of it is visible.
    //
    // The wait therefore belongs on the async side, where it has to be
    // bounded by something. The transfer deadline is the obvious
    // bound: a download blocked on another instance is spending the
    // same wait the transfer itself was given.
    //
    // The case wraps its own timeout around the call so an unbounded
    // wait fails the assertion instead of hanging the suite with
    // nothing to read.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let ran = dest.path().join("ran");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "echo ran >> {ran}\nexit 0",
            ran = crate::stub_file::sh_quote(&ran)
        ),
    );
    let target = dest.path().join("Contended Show Episode 1.mp4");
    let lock_path = target_lock_path(&target).expect("a lock path for the target");
    std::fs::create_dir_all(lock_path.parent().expect("lock dir")).expect("stage the lock dir");
    let foreign = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&lock_path)
        .expect("lock file");
    fs4::FileExt::lock(&foreign).expect("foreign lock");

    let mut sink = |_l: &str| {};
    let outcome = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        spawn_download_tool(
            &StreamSource {
                master_url: "https://cdn.example/x/master.m3u8".into(),
                referer: None,
                subtitles: Vec::new(),
                separate_audio: false,
            },
            dest.path(),
            "Contended Show Episode 1",
            None,
            &bin.path().display().to_string(),
            std::time::Duration::from_millis(300),
            &mut sink,
        ),
    )
    .await;
    fs4::FileExt::unlock(&foreign).expect("unlock");

    let outcome = outcome.expect(
        "waiting for another instance must end at the transfer deadline, not park a thread \
         until the holder releases",
    );
    assert!(
        matches!(outcome, Err(ref e) if e.key() == "error.download.transfer_timeout"),
        "a wait that runs out of deadline is a timeout: {outcome:?}"
    );
    assert!(
        !ran.exists(),
        "the tool ran without the cross-instance lock being held"
    );
}

#[test]
fn the_cross_instance_lock_lives_beside_the_file_it_guards() {
    // A lock is only worth holding if every contender takes the same
    // one, so its location may not depend on anything a process can be
    // configured with. Two attempts at this failed that test: the app
    // cache directory moves with the build profile, and the profile
    // fix still left it under `$XDG_CACHE_HOME`, which is an
    // environment variable — an installed release and a source build
    // launched with different cache roots write the same download
    // folder and take different locks.
    //
    // The one location that cannot diverge is the one derived from
    // what they are contending for. Both instances were handed the
    // same destination directory, or they would not be racing at all.
    let dest = std::path::Path::new("/tmp/ani-gui-lock-probe");
    let target = dest.join("Show Episode 1.mp4");
    let path = target_lock_path(&target).expect("a lock path for the target");
    assert!(
        path.starts_with(dest),
        "the lock must sit under the target's own directory, or no \
         environment-dependent root can be trusted to match: {}",
        path.display()
    );
}

#[cfg(unix)]
#[tokio::test]
async fn an_episode_already_in_the_folder_is_not_downloaded_again() {
    // Publication keeps whatever is already at the name, so a transfer
    // into a folder that has the episode cannot change the outcome. It
    // can still spend an episode's worth of the user's bandwidth and
    // most of the hour it is allowed, and then throw the result away.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let ran = dest.path().join("ran");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "echo ran >> {ran}\n{writer}\nexit 0",
            ran = crate::stub_file::sh_quote(&ran),
            writer = writes_its_output("replacement")
        ),
    );
    let target = dest.path().join("Owned Show Episode 1.mp4");
    std::fs::write(&target, b"already here").expect("stage the episode");

    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Owned Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("having the episode already is not a failure");

    assert!(
        !ran.exists(),
        "no tool should run for a file that cannot be replaced"
    );
    assert_eq!(
        std::fs::read_to_string(&target).ok().as_deref(),
        Some("already here"),
        "and the episode there is untouched"
    );
    assert!(
        lines.iter().any(|l| l.contains("already")),
        "the dock is told why nothing happened: {lines:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_publish_that_fails_still_takes_the_scratch_with_it() {
    // The guard was disarmed before publication rather than after, so
    // a publish that could not install the file left the finished
    // transfer sitting in the download folder — a whole episode, under
    // a hidden name, with nothing that would ever remove it.
    //
    // A target name past what the filesystem accepts is the cheap way
    // to make publication fail: the scratch name is short and gets
    // written normally, and only the install is impossible.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("a whole episode")),
    );
    let stem = "n".repeat(300);
    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        &stem,
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |_l: &str| {},
    )
    .await;
    assert!(got.is_err(), "a file that cannot be installed is a failure");

    let leftovers: Vec<String> = std::fs::read_dir(dest.path())
        .expect("dest")
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.contains("part"))
        .collect();
    assert!(
        leftovers.is_empty(),
        "a transfer that could not be published must not be left behind: {leftovers:?}"
    );
}

#[tokio::test]
async fn a_failed_link_free_publish_leaves_no_claim_behind() {
    // The no-hard-links path claims the name by creating it and then
    // renames onto its own empty file. If that rename does not happen,
    // the claim IS the episode as far as everything downstream can
    // tell: zero bytes at the target, which the next download reads as
    // somebody else's finished file and stands down from. One failure
    // poisons that name for good.
    let dest = tempfile::tempdir().expect("dest");
    let target = dest.path().join("Show Episode 1.mp4");
    let missing = dest.path().join("never-written.part.mp4");
    let got = publish_without_links(&missing, &target).await;
    assert!(
        got.is_err(),
        "a publish with nothing to install is a failure"
    );
    assert!(
        !target.exists(),
        "and it must not leave its own claim standing as an episode"
    );
}

#[tokio::test]
async fn colliding_with_a_claim_is_not_finding_the_episode() {
    // Another publisher's claim lands between this one's look at the
    // target and its own attempt to create the name. The collision
    // proves only that the name is taken — not that an episode holds
    // it. The claimant can still die before its rename, and standing
    // down on the collision alone discards a finished transfer in
    // favor of an empty file, reported as the episode being here.
    let dest = tempfile::tempdir().expect("dest");
    let target = dest.path().join("Show Episode 1.mp4");
    std::fs::write(&target, b"").expect("the other publisher's claim");
    let scratch = dest.path().join("finished.part.mp4");
    std::fs::write(&scratch, b"the whole episode").expect("scratch");

    let got = publish_without_links(&scratch, &target).await;
    assert!(
        got.is_err(),
        "a name held by a claim that never became an episode is not \
         an episode already here: {got:?}"
    );
    assert_eq!(
        std::fs::metadata(&target).expect("claim").len(),
        0,
        "and the claim is not this publisher's to touch"
    );
}

#[tokio::test]
async fn a_claim_that_dissolves_returns_the_name_to_the_collider() {
    // The claimant's rename can fail, and it takes its claim with it
    // when that happens. A publisher that collided with the claim and
    // waited it out then sees the name free — and a free name with a
    // finished transfer in hand is a download to complete, not one to
    // surrender.
    let dest = tempfile::tempdir().expect("dest");
    let target = dest.path().join("Show Episode 1.mp4");
    std::fs::write(&target, b"").expect("the other publisher's claim");
    let scratch = dest.path().join("finished.part.mp4");
    std::fs::write(&scratch, b"the whole episode").expect("scratch");
    // The claim dissolves once the publisher is waiting it out: one
    // that came to the name after the claim had gone would find it
    // free, wait for nothing, and prove nothing.
    let claim = target.clone();
    let queue = crate::held::queue(target.display().to_string());
    let _cleanup = tokio::spawn(async move {
        queue.joined().await;
        let _ = std::fs::remove_file(&claim);
    });

    let got = publish_without_links(&scratch, &target).await;
    assert!(
        matches!(got, Ok(Published::Installed)),
        "a name that came free again is this publisher's to take: {got:?}"
    );
    assert_eq!(
        std::fs::read(&target).expect("episode"),
        b"the whole episode",
        "and the finished transfer is what landed there"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_scratch_that_survived_its_removal_is_still_the_guards_to_take() {
    // Publication can deliver while the scratch's removal fails —
    // on Windows another process holding the file open without
    // delete sharing, here a directory whose permissions changed
    // under it. The download has still delivered, so it does not
    // become an error; but standing the guard down on the report
    // alone leaves an episode-sized hidden file behind forever,
    // under a download that said success. The guard stands down
    // only for a scratch that is provably gone.
    let dest = tempfile::tempdir().expect("dest");
    let target = dest.path().join("Show Episode 1.mp4");
    std::fs::write(&target, b"the episode").expect("episode");
    let scratch = Scratch::new(dest.path()).expect("scratch");
    std::fs::write(&scratch.path, b"the whole episode").expect("scratch");
    let scratch_path = scratch.path.clone();
    // A directory nothing can unlink from: every read inside
    // publication succeeds and the removal fails.
    let folder = scratch_path.parent().expect("working folder").to_path_buf();
    let chmod = |mode: u32| {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = std::fs::metadata(&folder).expect("meta").permissions();
        perms.set_mode(mode);
        std::fs::set_permissions(&folder, perms).expect("chmod");
    };
    chmod(0o555);

    let mut sink = |_l: &str| {};
    let got = finish(&scratch, &target, &mut sink).await;
    chmod(0o755);
    assert!(got.is_ok(), "the episode is delivered: {got:?}");
    assert!(
        scratch_path.exists(),
        "the removal failed inside publication, so the scratch is still here"
    );

    drop(scratch);
    assert!(
        !scratch_path.exists(),
        "a scratch the publisher could not remove is still the guard's to take"
    );
}

#[cfg(unix)]
fn dir_chmod(dir: &std::path::Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    let mut perms = std::fs::metadata(dir).expect("meta").permissions();
    perms.set_mode(mode);
    std::fs::set_permissions(dir, perms).expect("chmod");
}

#[cfg(unix)]
#[tokio::test]
async fn a_retired_scratch_the_retry_could_not_remove_is_swept_at_the_end() {
    // The retry discards the condemned output and points at a fresh
    // name — and the discard can fail without saying so, a file still
    // held open without delete sharing on Windows, a directory gone
    // read-only here. Forgetting the old prefix at that moment means
    // the final sweep only knows the new one, and the partial the
    // failed tool left — most of an episode — hides in the folder
    // for good. A name this guard condemned stays its to remove
    // until the end.
    let dest = tempfile::tempdir().expect("dest");
    let mut scratch = Scratch::new(dest.path()).expect("scratch");
    let old_partial = std::path::PathBuf::from(format!("{}.part", scratch.path.display()));
    std::fs::write(&old_partial, b"most of an episode").expect("partial");

    let folder = scratch.path.parent().expect("working folder").to_path_buf();
    dir_chmod(&folder, 0o555);
    scratch.renew();
    dir_chmod(&folder, 0o755);
    assert!(
        old_partial.exists(),
        "the retirement's own removal failed, which is the premise"
    );

    drop(scratch);
    assert!(
        !old_partial.exists(),
        "what the retry could not remove is swept when the guard goes"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn publication_does_not_orphan_what_a_retry_left_behind() {
    // The success path stands the guard down — and a retry may have
    // retired a name whose removal failed. Delivered episode or not,
    // that name was condemned by this download and nothing else will
    // ever remove it.
    let dest = tempfile::tempdir().expect("dest");
    let target = dest.path().join("Retried Show Episode 1.mp4");
    let mut scratch = Scratch::new(dest.path()).expect("scratch");
    let old_partial = std::path::PathBuf::from(format!("{}.part", scratch.path.display()));
    std::fs::write(&old_partial, b"the condemned first attempt").expect("partial");

    let folder = scratch.path.parent().expect("working folder").to_path_buf();
    dir_chmod(&folder, 0o555);
    scratch.renew();
    dir_chmod(&folder, 0o755);
    assert!(old_partial.exists(), "the retirement's removal failed");

    std::fs::write(&scratch.path, b"the whole episode").expect("retry output");
    let mut sink = |_l: &str| {};
    finish(&scratch, &target, &mut sink)
        .await
        .expect("the retry delivered");
    assert_eq!(
        std::fs::read(&target).expect("episode"),
        b"the whole episode"
    );

    drop(scratch);
    assert!(
        !old_partial.exists(),
        "a delivered episode does not license orphaning the retired name"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_claim_that_arrives_mid_transfer_is_reported_like_one_found_before_it() {
    // The preflight names an abandoned claim and tells the user what
    // to delete. The same claim arriving while the transfer runs hit
    // publication instead, which refused with a bare error — right
    // refusal, no sentence, so the dock showed a generic failure and
    // the one line carrying the path never existed. The claim is
    // never taken, so it is still standing to be looked at when the
    // refusal comes back.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let target = dest.path().join("Ambushed Show Episode 1.mp4");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "{writer}\n: > {claim}\ntouch -t 202001010000 {claim}\nexit 0",
            writer = writes_its_output("video"),
            claim = crate::stub_file::sh_quote(&target)
        ),
    );

    let mut lines = Vec::new();
    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Ambushed Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await;
    assert!(got.is_err(), "nothing was published, so this is a failure");

    let want = format!("status.download.abandoned_claim {}", target.display());
    assert!(
        lines.contains(&want),
        "the refusal names the file at publication time too, got: {lines:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_live_claim_at_publication_time_is_reported_as_pending() {
    // The fresh variant of the same ambush: the claim is moments old,
    // publication waits it out, and its owner never comes back. The
    // preflight's sentence for that state — another download holds
    // the name, try again shortly — is just as true here.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let target = dest.path().join("Contested Show Episode 1.mp4");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "{writer}\n: > {claim}\nexit 0",
            writer = writes_its_output("video"),
            claim = crate::stub_file::sh_quote(&target)
        ),
    );

    let mut lines = Vec::new();
    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Contested Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await;
    assert!(got.is_err(), "a claim that never resolves is not a success");

    let want = format!("status.download.claim_pending {}", target.display());
    assert!(
        lines.contains(&want),
        "the pending-claim sentence is said at publication time too, got: {lines:?}"
    );
}

#[tokio::test]
async fn the_already_here_report_is_a_stable_key_not_display_copy() {
    // The progress stream reaches the dock verbatim, so a sentence
    // composed here is UI copy smuggled past Paraglide — three
    // locales would read English. The backend's side of that line is
    // a stable dotted key; the sentence lives in the message bundles,
    // once per locale, where every other user-visible string lives.
    let bin = dir_with_a_findable_tool();
    let dest = tempfile::tempdir().expect("dest");
    let target = dest.path().join("Owned Show Episode 1.mp4");
    std::fs::write(&target, b"already here").expect("stage the episode");

    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Owned Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("having the episode already is not a failure");

    assert!(
        lines.iter().any(|l| l == "status.download.already_here"),
        "the report is the key the frontend translates, got: {lines:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_refusal_names_the_file_after_a_stable_key() {
    // The abandoned-claim refusal is the one line whose content the
    // user acts on — it carries the path to delete. The path rides
    // after the key, separated by the first space, so the frontend
    // can translate the sentence and keep the path verbatim,
    // whatever characters the title brought with it.
    let bin = dir_with_a_findable_tool();
    let dest = tempfile::tempdir().expect("dest");
    let target = dest.path().join("Stalled Show Episode 1.mp4");
    std::fs::write(&target, b"").expect("stage the claim");
    age_it(&target);

    let mut lines = Vec::new();
    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Stalled Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await;
    assert!(got.is_err(), "an abandoned claim still refuses");

    let want = format!("status.download.abandoned_claim {}", target.display());
    assert!(
        lines.contains(&want),
        "the refusal is a key with the path after the first space, got: {lines:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_successful_download_leaves_only_the_episode() {
    // A file the tool derived from the scratch name and left behind
    // is in the working folder with it, under the download's key, and
    // goes when the download does — published or not. The destination
    // itself is never walked: what is read is the working folder.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        concat!(
            "prev=\"\"\n",
            "for a in \"$@\"; do\n",
            "  if [ \"$prev\" = \"-o\" ]; then a=$(printf '%s' \"$a\" | sed 's/%%/%/g'); printf 'video' > \"$a\"; : > \"$a.probe\"; fi\n",
            "  prev=\"$a\"\n",
            "done\n",
            "exit 0"
        ),
    );

    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Swept Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |_l: &str| {},
    )
    .await
    .expect("the download succeeds");

    let target = dest.path().join("Swept Show Episode 1.mp4");
    assert_eq!(
        std::fs::read_to_string(&target).ok().as_deref(),
        Some("video"),
        "the episode is published"
    );
    // What the tool derived from the scratch name lives in the
    // working folder with it, and goes with it: the folder the user
    // sees holds the episode and nothing else, and no walk of it was
    // needed to get there.
    let left: Vec<String> = std::fs::read_dir(dest.path())
        .expect("dest")
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n != ".ani-gui-locks")
        .collect();
    assert_eq!(left, vec!["Swept Show Episode 1.mp4".to_string()]);
}

#[cfg(unix)]
#[tokio::test]
async fn a_download_publishes_even_when_the_lock_cannot_be_taken() {
    // The lock stopped being the thing that makes this safe when
    // publishing took over. It is an optimization — it saves a second
    // click the bandwidth — so failing to take one is a reason to skip
    // the saving, not to refuse a download the filesystem would have
    // accepted. A destination deep enough that the target fits and the
    // lock path does not is the case that used to be refused outright.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("video")),
    );
    let target = dest.path().join("Unlockable Show Episode 1.mp4");
    let lock_path = target_lock_path(&target).expect("a lock path");
    // A directory where the lock file belongs: it cannot be opened for
    // writing, which is what an unusable lock location looks like.
    std::fs::create_dir_all(&lock_path).expect("stage the obstruction");

    let mut sink = |_l: &str| {};
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Unlockable Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut sink,
    )
    .await
    .expect("an unusable lock must not refuse the download");
    assert_eq!(
        std::fs::read_to_string(&target).ok().as_deref(),
        Some("video"),
        "the episode is published without the lock's help"
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelling_takes_the_tools_own_temporaries_with_it() {
    // The transfer does not write to the `-o` path while it runs.
    // yt-dlp's `--part` is on by default — "use .part files instead of
    // writing directly into output file" — so the bytes land in
    // `<out>.part`, with `<out>.ytdl` holding fragment-resume state
    // and a `<out>.part-FragN` per in-flight fragment beside it. A
    // guard that removes the exact `-o` path removes the one name
    // nothing was ever written to, and the episode-sized file stays.
    //
    // The fix is not to enumerate a tool's naming conventions. That is
    // the same mistake as reconstructing which spellings are one file,
    // and it ends the same way: right until the tool adds a suffix. The
    // scratch name carries a uuid this run generated, so anything
    // derived from it is ours by construction.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        "prev=\"\"\nfor a in \"$@\"; do \
         if [ \"$prev\" = \"-o\" ]; then a=$(printf '%s' \"$a\" | sed 's/%%/%/g'); \
         printf 'half an episode' > \"$a.part\"; \
         printf 'resume state' > \"$a.ytdl\"; \
         printf 'a fragment' > \"$a.part-Frag7\"; \
         fi; prev=\"$a\"; done\nsleep 30\nexit 0",
    );
    let path_env = bin.path().display().to_string();
    let dir = dest.path().to_path_buf();
    let running = tokio::spawn(async move {
        let mut sink = |_l: &str| {};
        spawn_download_tool(
            &StreamSource {
                master_url: "https://cdn.example/x/master.m3u8".into(),
                referer: None,
                subtitles: Vec::new(),
                separate_audio: false,
            },
            &dir,
            "Interrupted Show Episode 1",
            None,
            &path_env,
            std::time::Duration::from_secs(60),
            &mut sink,
        )
        .await
    });
    // Everything the tool writes is on disk before the cancel: a cancel
    // that comes before it has nothing to leave behind, and proves
    // nothing.
    until_dir(&parts_dir(dest.path()), "the tool's temporaries", |names| {
        [".part", ".ytdl", ".part-Frag7"]
            .iter()
            .all(|end| names.iter().any(|n| n.ends_with(end)))
    })
    .await;
    running.abort();
    // The transfer is dropped, its tool taken down and its scratch
    // swept, before the join returns.
    let _ = running.await;

    let leftovers = ours_in(dest.path());
    assert!(
        leftovers.is_empty(),
        "the tool's own temporaries are the transfer too: {leftovers:?}"
    );
}

/// The names in `dir`, once `cond` holds of them.
#[cfg(unix)]
async fn until_dir(
    dir: &std::path::Path,
    what: &str,
    cond: impl Fn(&[String]) -> bool,
) -> Vec<String> {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        // A folder not created yet has no names in it.
        let names: Vec<String> = std::fs::read_dir(dir)
            .map(|entries| {
                entries
                    .filter_map(|e| e.ok())
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default();
        if cond(&names) {
            return names;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for {what}: {names:?}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
}

/// Every file in `dir` this app's transfer could have put there. The
/// scratch name is `.ani-gui-<pid>-<id>-<n>…`, and nothing a tool
/// derives from it loses that prefix.
///
/// Files only, because `.ani-gui-locks` shares the prefix and is not
/// transfer data — it is the lock directory, which has to sit on the
/// destination's own volume and stays while any download in it runs. The
/// production sweep is narrower still: it matches the full scratch
/// file name, which no other entry can begin with.
///
/// The scratch and everything derived from it live in the working
/// folder, so its files count too, and so does the folder itself: a
/// download that is over leaves none of it.
#[cfg(unix)]
fn ours_in(dir: &std::path::Path) -> Vec<String> {
    let files = |dir: &std::path::Path| -> Vec<String> {
        std::fs::read_dir(dir)
            .map(|entries| {
                entries
                    .filter_map(|e| e.ok())
                    .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .filter(|n| n.starts_with(".ani-gui-"))
                    .collect()
            })
            .unwrap_or_default()
    };
    let mut ours = files(dir);
    let parts = parts_dir(dir);
    if parts.exists() {
        ours.push(format!("{}/", super::parts::PARTS_DIR));
        ours.extend(files(&parts));
    }
    ours
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelling_a_download_takes_its_scratch_file_with_it() {
    // Cancel drops the future mid-transfer. None of the error branches
    // run, so nothing below the await gets to clean up — and what is
    // left is not a stray marker but most of an episode, tens or
    // hundreds of megabytes, hidden in the user's download folder.
    // Cancel a few times and it is gigabytes.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nsleep 30\nexit 0", writes_its_output("half an episode")),
    );
    let path_env = bin.path().display().to_string();
    let dir = dest.path().to_path_buf();
    let running = tokio::spawn(async move {
        let mut sink = |_l: &str| {};
        spawn_download_tool(
            &StreamSource {
                master_url: "https://cdn.example/x/master.m3u8".into(),
                referer: None,
                subtitles: Vec::new(),
                separate_audio: false,
            },
            &dir,
            "Cancelled Show Episode 1",
            None,
            &path_env,
            std::time::Duration::from_secs(60),
            &mut sink,
        )
        .await
    });
    // The partial file is on disk before the cancel: a cancel that
    // comes before it has nothing to leave behind, and proves nothing.
    until_dir(&parts_dir(dest.path()), "the partial file", |names| {
        names.iter().any(|n| n.contains(".part"))
    })
    .await;
    running.abort();
    // The transfer is dropped, its tool taken down and its scratch
    // swept, before the join returns.
    let _ = running.await;

    let leftovers = ours_in(dest.path());
    assert!(
        leftovers.is_empty(),
        "a cancelled transfer must not leave its partial file behind: {leftovers:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn the_tool_writes_somewhere_other_than_the_target() {
    // Writing straight to the final name is what made every
    // concurrency question here a question about names. While the
    // transfer is in flight the file is incomplete, and it is sitting
    // at the name the user's file manager, the dock, and any other
    // download are all looking at.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let argv = dest.path().join("argv");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf '%s\n' \"$@\" > {argv}\nprev=\"\"\nfor a in \"$@\"; do \
             if [ \"$prev\" = \"-o\" ]; then a=$(printf '%s' \"$a\" | sed 's/%%/%/g'); printf 'video' > \"$a\"; fi; prev=\"$a\"; done\nexit 0",
            argv = crate::stub_file::sh_quote(&argv)
        ),
    );
    let mut sink = |_l: &str| {};
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Scratch Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut sink,
    )
    .await
    .expect("the download succeeds");

    let target = dest.path().join("Scratch Show Episode 1.mp4");
    let seen = std::fs::read_to_string(&argv).expect("the stub recorded its argv");
    assert!(
        !seen.lines().any(|a| a == target.to_string_lossy()),
        "the tool must be handed a scratch path, not the target: {seen}"
    );
    assert_eq!(
        std::fs::read_to_string(&target).ok().as_deref(),
        Some("video"),
        "and what it wrote has to end up at the target"
    );
}

#[test]
fn yt_dlp_runs_in_the_scratch_folder_by_an_absolute_path_with_no_update_check() {
    // yt-dlp expands variables in its -o, so the folder never goes in
    // it; and in another working folder anything relative the app
    // found through its search path has to have been made absolute.
    let dest = tempfile::tempdir().expect("dest");
    let hold = parts::Hold::take(dest.path(), false).expect("hold");
    let scratch = super::scratch::scratch_path(&hold);
    let search = std::env::join_paths([
        std::path::PathBuf::from("relative-bin"),
        dest.path().to_path_buf(),
    ])
    .expect("a search path");
    let cmd = ytdlp_command(
        std::path::Path::new("relative-bin/yt-dlp"),
        Some(search.as_os_str()),
        None,
        "https://cdn.example/x/master.m3u8",
        &scratch,
        "",
        None,
        1,
        None,
        false,
    );
    let cmd = cmd.as_std();
    assert!(
        std::path::Path::new(cmd.get_program()).is_absolute(),
        "{:?}",
        cmd.get_program()
    );
    assert_eq!(cmd.get_current_dir(), scratch.parent());
    let args: Vec<&std::ffi::OsStr> = cmd.get_args().collect();
    let output = args
        .iter()
        .skip_while(|a| **a != "-o")
        .nth(1)
        .expect("an -o");
    assert_eq!(Some(*output), scratch.file_name());
    assert!(args.iter().any(|a| *a == "--no-update"), "{args:?}");
    let path = cmd
        .get_envs()
        .find(|(k, _)| *k == "PATH")
        .and_then(|(_, v)| v)
        .expect("the search path is the tool's PATH");
    for entry in std::env::split_paths(path) {
        assert!(entry.is_absolute(), "{}", entry.display());
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_tool_that_exits_cleanly_having_written_nothing_fails_the_download() {
    // Nothing at the scratch after a clean exit is no episode where
    // the user asked for one, and a success would mark it done. It is
    // never yt-dlp skipping a file it already has: a skip leaves that
    // file at the scratch, which publishes, and an episode already at
    // its name ends the download before a tool is spawned. With no
    // ffmpeg to fall back to, the download fails.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(bin.path(), "yt-dlp", "exit 0");
    let mut sink = |_l: &str| {};
    let err = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Empty Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut sink,
    )
    .await
    .expect_err("a download with no file is not done");
    assert!(
        matches!(
            err,
            AniError::Scraper {
                failure: crate::error::DownloadToolFailure::Exited
            }
        ),
        "the downloader stopped before the file was finished: {err:?}"
    );
    assert!(!dest.path().join("Empty Show Episode 1.mp4").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_file_that_appears_mid_transfer_is_not_replaced() {
    // The race, staged exactly: the stub publishes a rival file at the
    // target while this transfer is still running, which is what
    // another download finishing first looks like from in here.
    // Whoever lands first owns the name; the one that arrives second
    // discards its own copy rather than deleting a finished file.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let target = dest.path().join("Contested Show Episode 1.mp4");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf 'winner' > {target}\nprev=\"\"\nfor a in \"$@\"; do \
             if [ \"$prev\" = \"-o\" ]; then a=$(printf '%s' \"$a\" | sed 's/%%/%/g'); printf 'loser' > \"$a\"; fi; prev=\"$a\"; done\nexit 0",
            target = crate::stub_file::sh_quote(&target)
        ),
    );
    let mut sink = |_l: &str| {};
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Contested Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut sink,
    )
    .await
    .expect("losing the race is not a failure — the episode is there");
    assert_eq!(
        std::fs::read_to_string(&target).ok().as_deref(),
        Some("winner"),
        "the file that got there first must survive"
    );
    let leftovers: Vec<_> = std::fs::read_dir(dest.path())
        .expect("dest")
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.contains("part"))
        .collect();
    assert!(
        leftovers.is_empty(),
        "the discarded copy must not be left behind: {leftovers:?}"
    );
}

/// Backdate `path` far enough that the grace period has passed.
///
/// Unix-gated with its caller. The two cases that used it on every
/// platform asserted the claim could be taken, and went when it
/// stopped being taken.
#[cfg(unix)]
fn age_it(path: &std::path::Path) {
    let old = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000);
    std::fs::File::options()
        .write(true)
        .open(path)
        .expect("open to backdate")
        .set_modified(old)
        .expect("backdate");
}

#[tokio::test]
async fn a_claim_another_publisher_is_still_using_is_left_alone() {
    // The claim is only abandoned once nobody is coming back for it.
    // Between another publisher's `create_new` and its `rename` the
    // claim is live, and deleting it there lets both transfers install
    // — each one's rename replacing the other's file, and the loser's
    // error cleanup deleting a target it no longer owns.
    //
    // That is not two copies of one thing. The target name is
    // `<title> Episode <n>.mp4` and carries neither mode nor quality,
    // so the sub and the dub of an episode collide on it, and so do
    // 1080p and 720p. What is lost is a different file.
    //
    // Nothing here can ask who owns a path. What it can ask is how
    // long the claim has been sitting there: a live one is two
    // syscalls old, an abandoned one is as old as the crash.
    let dir = tempfile::tempdir().expect("dir");
    let scratch = dir.path().join(".ani-gui-test.part.mp4");
    let target = dir.path().join("Contended Show Episode 1.mp4");
    std::fs::write(&scratch, b"the dub").expect("a finished transfer");
    std::fs::write(&target, b"").expect("another publisher's live claim");

    // Reporting the episode present would be a guess about someone
    // else's next syscall. This claim's owner never makes it, and
    // saying the download succeeded leaves the user with an empty file
    // the next attempt refuses.
    assert!(
        publish(&scratch, &target).await.is_err(),
        "a claim that never becomes an episode is not a finished download"
    );
    assert_eq!(
        std::fs::metadata(&target).expect("target").len(),
        0,
        "and it is still not this transfer's to take"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn an_abandoned_claim_is_reported_and_never_taken() {
    // Third shape for this case, and the last, because the first two
    // were attempts to make taking the claim safe and it cannot be
    // made safe. Gating on the lock was insufficient and blocking;
    // renaming onto the claim closed the empty-name gap but still
    // acted on a classification that could be stale by the time it
    // acted, so two publishers could each replace the other's
    // finished file.
    //
    // Every version of the fix was trying to hold the same two
    // guarantees at once: never leave a name blocked, and never
    // replace a file this app cannot prove is its own. On a filesystem
    // with no conditional replace, they do not both fit.
    //
    // The repository already says which one gives way. The confirm
    // dialog asks for a directory and never for permission to
    // overwrite, and the download path has spent this whole branch
    // making that true. So the claim is reported, not taken: the app
    // says exactly what is in the way and where, and the file it did
    // not write stays where it is.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let ran = dest.path().join("ran");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("echo ran >> {}\nexit 0", crate::stub_file::sh_quote(&ran)),
    );
    let target = dest.path().join("Abandoned Show Episode 1.mp4");
    std::fs::write(&target, b"").expect("a claim from an earlier crash");
    age_it(&target);

    let mut lines = Vec::new();
    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Abandoned Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await;

    assert!(got.is_err(), "the episode cannot be installed at that name");
    assert!(
        !ran.exists(),
        "and nothing transfers to discover what was knowable first"
    );
    assert!(
        std::fs::metadata(&target).is_ok_and(|m| m.len() == 0),
        "the file this app did not finish writing is still not its own to delete"
    );
    let said = lines.join(" ");
    assert!(
        said.contains("Abandoned Show Episode 1.mp4") && said.contains("abandoned_claim"),
        "the dock has to name the file and say why, or the user cannot act: {lines:?}"
    );
}

#[cfg(unix)]
#[test]
fn a_path_that_cannot_be_read_is_not_a_path_that_is_free() {
    // Every error from `symlink_metadata` mapped to "nothing here",
    // which is right for `NotFound` and wrong for the rest. Permissions
    // change, a network folder goes away, the volume errors — and the
    // classifier reports the name free.
    //
    // Asked of the scratch path, that becomes the wrong report: the
    // finished-transfer check reads "not an episode" as the tool having
    // written nothing. That used to end the download happily, so an
    // unreadable folder published no file and said the download was
    // done; an unreadable folder is a filesystem failure all the same.
    let dir = tempfile::tempdir().expect("dir");
    let sealed = dir.path().join("sealed");
    std::fs::create_dir(&sealed).expect("sealed dir");
    let inside = sealed.join("Show Episode 1.mp4");
    std::fs::write(&inside, b"the episode").expect("a file inside it");
    std::fs::set_permissions(&sealed, std::os::unix::fs::PermissionsExt::from_mode(0o000))
        .expect("seal it");

    let seen = at_target(&inside);

    // Restored first, so the temp directory can still be cleaned up
    // whatever the assertion does.
    std::fs::set_permissions(&sealed, std::os::unix::fs::PermissionsExt::from_mode(0o755))
        .expect("unseal");
    assert_ne!(
        seen,
        AtTarget::Nothing,
        "a path this process cannot look at is not a path it may write to"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_claim_that_never_resolves_is_not_a_finished_download() {
    // Standing down for a live claim assumes its owner is two syscalls
    // from installing the episode. Usually true. When it is not — the
    // owner crashed between creating the claim and renaming onto it —
    // nothing lands, and this transfer was discarded on the strength of
    // a promise nobody kept.
    //
    // Reporting that as a completed download is the worst of the
    // options: the user is told the episode is in the folder, and what
    // is actually there is an empty file that the next attempt will
    // refuse.
    //
    // A claim resolves in microseconds or not at all, so waiting a
    // moment separates the two without a lock and without guessing.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("the episode")),
    );
    let target = dest.path().join("Contended Show Episode 1.mp4");
    std::fs::write(&target, b"").expect("a claim whose owner never returns");

    let mut lines = Vec::new();
    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Contended Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(30),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await;

    assert!(
        got.is_err(),
        "no episode was installed, so this download did not succeed"
    );
    assert!(
        lines.iter().any(|l| l.contains("claim_pending")),
        "and the dock says another download holds the name: {lines:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_dangling_symlink_at_the_target_is_an_obstruction() {
    // `metadata` follows links, so a dangling one answers NotFound and
    // the name reads as free. The transfer then runs to completion and
    // `hard_link` fails with the same `AlreadyExists` an episode gives
    // — reported as a finished download, with nothing playable at the
    // path.
    //
    // A link that resolves is no better. Publishing through it writes
    // wherever it points, which is not the folder the user picked in
    // the confirm dialog. Neither is ours to install over.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("the episode")),
    );
    std::os::unix::fs::symlink(
        dest.path().join("gone.mp4"),
        dest.path().join("Linked Show Episode 1.mp4"),
    )
    .expect("a dangling link");

    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Linked Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |_l: &str| {},
    )
    .await;
    assert!(
        got.is_err(),
        "nothing playable can be installed at that name"
    );
}

#[tokio::test]
async fn a_directory_at_the_target_is_a_failure_not_a_download() {
    // `AlreadyExists` from the link is not always another episode.
    // A directory, a fifo, anything that is not a regular file gives
    // the same error, and reporting that as a completed download tells
    // the user their episode is in a folder where there is nothing
    // playable at all.
    let dir = tempfile::tempdir().expect("dir");
    let scratch = dir.path().join(".ani-gui-test.part.mp4");
    let target = dir.path().join("Blocked Show Episode 1.mp4");
    std::fs::write(&scratch, b"the episode").expect("a finished transfer");
    std::fs::create_dir(&target).expect("something else holds the name");

    assert!(
        publish(&scratch, &target).await.is_err(),
        "nothing playable is at the target, so this did not succeed"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_directory_at_the_target_refuses_before_the_transfer() {
    // And it refuses up front, for the same reason the already-here
    // case does: the outcome cannot change, so an episode of the
    // user's bandwidth should not be spent finding that out.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let ran = dest.path().join("ran");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("echo ran >> {}\nexit 0", crate::stub_file::sh_quote(&ran)),
    );
    std::fs::create_dir(dest.path().join("Blocked Show Episode 1.mp4")).expect("an obstruction");

    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Blocked Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |_l: &str| {},
    )
    .await;
    assert!(got.is_err(), "the episode cannot land at that name");
    assert!(!ran.exists(), "and no tool should have run to discover it");
}

#[cfg(unix)]
#[tokio::test]
async fn a_tool_that_writes_an_empty_file_installs_nothing() {
    // And the app must not create the poison itself. A tool that exits
    // cleanly having written an empty file has downloaded nothing;
    // installing that under the episode's name would put a file there
    // that no later attempt could replace under the old rule, and that
    // the user would have to delete by hand.
    //
    // The neighbouring case for a tool that writes no file at all fails
    // the download with nothing installed. This is the same event with
    // one more syscall in it, and it fails the same way.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("")),
    );
    let err = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Empty Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |_l: &str| {},
    )
    .await
    .expect_err("a download with no episode is not done");
    assert!(
        matches!(
            err,
            AniError::Scraper {
                failure: crate::error::DownloadToolFailure::Exited
            }
        ),
        "{err:?}"
    );
    assert!(
        !dest.path().join("Empty Show Episode 1.mp4").exists(),
        "an empty transfer must not take the episode's name"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_file_that_predates_the_download_is_kept() {
    // The other half. I first wrote this asserting the opposite —
    // that re-downloading replaces what is there — and the repository
    // already said otherwise: the confirm dialog asks for a directory
    // and never for permission to overwrite, so a file at that name is
    // one the user did not agree to lose. That rule was enforced on
    // the ffmpeg path alone, by withholding `-y`, while a yt-dlp run
    // wrote straight over the same file. Publishing applies it to
    // both.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let target = dest.path().join("Redownloaded Show Episode 1.mp4");
    std::fs::write(&target, b"earlier").expect("stage an earlier download");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("fresh")),
    );
    let mut sink = |_l: &str| {};
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Redownloaded Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut sink,
    )
    .await
    .expect("finding the episode already there is not a failure");
    assert_eq!(
        std::fs::read_to_string(&target).ok().as_deref(),
        Some("earlier"),
        "a file the user already had is not one they agreed to lose"
    );
}

// ── the referer reaches whichever tool transfers ────────────────────

/// yt-dlp takes the referer as its own flag; ffmpeg takes raw request
/// headers. A stream whose CDN checks the referer downloads with
/// neither tool unless each gets it in the shape it understands.
#[test]
fn each_tool_gets_the_referer_in_its_own_flag_shape() {
    assert_eq!(
        ytdlp_referer_args(Some("https://embed.example/")),
        vec![
            "--referer".to_string(),
            "https://embed.example/".to_string()
        ]
    );
    assert!(ytdlp_referer_args(None).is_empty());
    assert_eq!(
        ffmpeg_referer_args(Some("https://embed.example/")),
        vec![
            "-headers".to_string(),
            "Referer: https://embed.example/\r\n".to_string()
        ]
    );
    assert!(ffmpeg_referer_args(None).is_empty());
}

// ── sidecar tracks land beside the media ────────────────────────────

/// A sub episode from a provider that lists its subtitles as sidecar
/// tracks is raw video on disk unless each track lands beside the
/// media, fetched with the source's referer. A track the CDN refuses
/// is skipped: the episode downloaded, and that is the transfer.
#[tokio::test]
async fn sidecar_tracks_are_written_beside_the_media_with_the_referer() {
    use crate::scraper::provider::SubtitleTrack;
    use wiremock::matchers::{header, method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .and(header("referer", "https://embed.example/"))
        .respond_with(
            ResponseTemplate::new(200).set_body_string("WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n"),
        )
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(wm_path("/subs/es.vtt"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;
    let dest = tempfile::tempdir().expect("dest");
    let tracks = vec![
        SubtitleTrack {
            lang: "en".into(),
            label: "English".into(),
            default: true,
            url: format!("{}/subs/en.vtt", server.uri()),
        },
        SubtitleTrack {
            lang: "es".into(),
            label: "Español".into(),
            default: false,
            url: format!("{}/subs/es.vtt", server.uri()),
        },
    ];
    let written = write_sidecar_subtitles(
        &reqwest::Client::new(),
        &tracks,
        Some("https://embed.example/"),
        dest.path(),
        "Show Episode 2",
    )
    .await;
    let en = dest.path().join("Show Episode 2.en.vtt");
    assert_eq!(written, vec![en.clone()]);
    assert_eq!(
        std::fs::read_to_string(&en).expect("track on disk"),
        "WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n"
    );
    assert!(
        !dest.path().join("Show Episode 2.es.vtt").exists(),
        "a refused track is skipped, not written empty"
    );
}

/// A track file already beside the media is the user's — a corrected
/// subtitle from an earlier download — and stays as found; the
/// tracks with no file there still land.
#[tokio::test]
async fn a_sidecar_the_user_already_has_is_preserved() {
    use crate::scraper::provider::SubtitleTrack;
    use wiremock::matchers::{method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    for lang in ["en", "es"] {
        Mock::given(method("GET"))
            .and(wm_path(format!("/subs/{lang}.vtt")))
            .respond_with(ResponseTemplate::new(200).set_body_string("WEBVTT\n\nfrom the CDN\n"))
            .mount(&server)
            .await;
    }
    let dest = tempfile::tempdir().expect("dest");
    let en = dest.path().join("Show Episode 2.en.vtt");
    std::fs::write(&en, "WEBVTT\n\nthe user's own\n").expect("existing sidecar");
    let tracks = ["en", "es"]
        .iter()
        .map(|lang| SubtitleTrack {
            lang: (*lang).into(),
            label: (*lang).into(),
            default: false,
            url: format!("{}/subs/{lang}.vtt", server.uri()),
        })
        .collect::<Vec<_>>();
    let written = write_sidecar_subtitles(
        &reqwest::Client::new(),
        &tracks,
        None,
        dest.path(),
        "Show Episode 2",
    )
    .await;
    assert_eq!(
        std::fs::read_to_string(&en).expect("still there"),
        "WEBVTT\n\nthe user's own\n",
        "the file the user had is left as found"
    );
    assert_eq!(
        written,
        vec![dest.path().join("Show Episode 2.es.vtt")],
        "only the track with no file at its name is written"
    );
}

/// A link can land at the name while the scratch alias's removal
/// fails — on Windows a scanner holding the file open without delete
/// sharing, here a directory nothing can unlink from — and the
/// install has still delivered the track, so it is not an error. But
/// a claim stood down on that report leaves a `.ani-gui-….part.vtt`
/// beside the media for good, and on Windows such a name is not
/// hidden. The claim stands down only for a scratch that is provably
/// gone; otherwise the guard keeps it and tries again at the end,
/// the way the media transfer's own scratch guard does.
#[cfg(unix)]
#[tokio::test]
async fn a_sidecar_scratch_that_survived_its_removal_is_still_the_claims_to_take() {
    let dest = tempfile::tempdir().expect("dest");
    let hold = super::parts::Hold::take(dest.path(), false).expect("hold");
    let pen = hold.dir().to_path_buf();
    let target = dest.path().join("Show Episode 9.en.vtt");
    let scratch = hold.part(".part.vtt");
    std::fs::write(&scratch, b"WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n").expect("scratch");
    let mut claim = SidecarClaim {
        target: target.clone(),
        scratch: scratch.clone(),
        file: None,
        installed: false,
        finished: false,
        _hold: hold,
    };
    // The link needs the target's directory writable and the removal
    // the scratch's; only the latter is refused.
    dir_chmod(&pen, 0o555);
    let got = claim.install();
    assert!(got.is_ok(), "the track is delivered: {got:?}");
    assert_eq!(
        std::fs::read(&target).expect("installed"),
        b"WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n",
        "the link landed the complete track at the name"
    );
    assert!(
        scratch.exists(),
        "the removal failed inside the install, so the scratch is still here"
    );
    dir_chmod(&pen, 0o755);
    drop(claim);
    assert!(
        !scratch.exists(),
        "a scratch the install could not remove is still the claim's to take"
    );
    assert!(target.exists(), "and the installed track stays");
}

/// A sidecar's name carries only a complete file. The bytes go to a
/// scratch sibling first, and the name is taken — never replaced —
/// only once they are all there; a claim that is not finished takes
/// its scratch with it and the name stays free. A crash between the
/// two leaves the scratch behind, not a partial file at the name that
/// every later download would keep as the user's own.
#[tokio::test]
async fn a_sidecar_claim_dropped_before_it_is_finished_leaves_no_file() {
    let dest = tempfile::tempdir().expect("dest");
    let path = dest.path().join("Show Episode 3.en.vtt");
    let claim = claim_new(&path).await.expect("claimed");
    assert!(
        !path.exists(),
        "the name is not taken until the file is complete"
    );
    let scratch: Vec<_> = std::fs::read_dir(dest.path())
        .expect("dir")
        .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(
        scratch.len(),
        1,
        "the bytes go to one scratch sibling: {scratch:?}"
    );
    assert!(
        scratch[0].starts_with('.'),
        "a hidden scratch name: {scratch:?}"
    );
    drop(claim);
    assert!(
        !path.exists(),
        "an unfinished claim leaves nothing at the name"
    );
    assert_eq!(
        std::fs::read_dir(dest.path()).expect("dir").count(),
        0,
        "and takes its scratch with it"
    );
}

#[tokio::test]
async fn a_finished_sidecar_claim_leaves_only_the_complete_file() {
    let dest = tempfile::tempdir().expect("dest");
    let path = dest.path().join("Show Episode 3.en.vtt");
    write_new(&path, b"WEBVTT\n\nhi\n").await.expect("written");
    let names: Vec<_> = std::fs::read_dir(dest.path())
        .expect("dir")
        .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(
        names,
        vec!["Show Episode 3.en.vtt".to_string()],
        "no scratch remains"
    );
}

#[tokio::test]
async fn a_finished_sidecar_claim_keeps_its_file() {
    let dest = tempfile::tempdir().expect("dest");
    let path = dest.path().join("Show Episode 3.en.vtt");
    write_new(&path, b"WEBVTT\n\nhi\n").await.expect("written");
    assert_eq!(
        std::fs::read_to_string(&path).expect("file"),
        "WEBVTT\n\nhi\n"
    );
    let again = claim_new(&path).await.expect_err("taken");
    assert_eq!(again.kind(), std::io::ErrorKind::AlreadyExists);
    assert_eq!(
        std::fs::read_to_string(&path).expect("file"),
        "WEBVTT\n\nhi\n",
        "a refused claim touches nothing"
    );
}

/// A zero-length file at a sidecar's name is a claim abandoned by an
/// install that stopped between creating the name and filling it —
/// the fallback where the filesystem offers no hard links — and
/// never the user's subtitle, since a WebVTT file is never empty.
/// Refusing it kept the name empty for good, every later download
/// reading the refusal as the user's own file. It is taken over; a
/// file with bytes at the name is still the user's and still refused.
#[tokio::test]
async fn an_empty_file_at_a_sidecar_name_is_an_abandoned_claim_and_is_taken() {
    let dest = tempfile::tempdir().expect("dest");
    let path = dest.path().join("Show Episode 4.en.vtt");
    std::fs::write(&path, b"").expect("abandoned claim");
    write_new(&path, b"WEBVTT\n\nhi\n")
        .await
        .expect("an empty name is free");
    assert_eq!(
        std::fs::read_to_string(&path).expect("file"),
        "WEBVTT\n\nhi\n",
        "the complete file is at the name"
    );
    let names: Vec<_> = std::fs::read_dir(dest.path())
        .expect("dir")
        .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(
        names,
        vec!["Show Episode 4.en.vtt".to_string()],
        "no scratch remains"
    );
}

/// The install that fills the name by a rename — the path taken where
/// the filesystem offers no hard links — takes over an abandoned
/// empty name the same way, and still refuses a name with bytes.
#[test]
fn the_rename_install_takes_an_abandoned_claim_and_refuses_a_file_with_bytes() {
    let dest = tempfile::tempdir().expect("dest");
    let abandoned = dest.path().join("Show Episode 4.en.vtt");
    std::fs::write(&abandoned, b"").expect("abandoned claim");
    let scratch = dest.path().join(".ani-gui-0-scratch.part.vtt");
    std::fs::write(&scratch, b"WEBVTT\n\nhi\n").expect("scratch");
    install_by_rename(&scratch, &abandoned).expect("an empty name is free");
    assert_eq!(
        std::fs::read_to_string(&abandoned).expect("file"),
        "WEBVTT\n\nhi\n"
    );
    assert!(!scratch.exists(), "the scratch moved to the name");

    let users = dest.path().join("Show Episode 5.en.vtt");
    std::fs::write(&users, b"WEBVTT\n\nthe user's own\n").expect("the user's file");
    std::fs::write(&scratch, b"WEBVTT\n\nhi\n").expect("scratch");
    let err = install_by_rename(&scratch, &users).expect_err("refused");
    assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
    assert_eq!(
        std::fs::read_to_string(&users).expect("file"),
        "WEBVTT\n\nthe user's own\n",
        "a refused install touches nothing at the name"
    );
    assert!(
        scratch.exists(),
        "a refused install leaves the scratch to its claim"
    );
}

/// A name held by anything but a regular file is the user's,
/// whatever the entry's length: a symlink — dangling, or to an empty
/// file — or a directory. The classifier must not follow a link to an
/// empty file and take the name, nor read a dangling link as an
/// absent file; either way the rename would replace the user's entry.
#[cfg(unix)]
#[tokio::test]
async fn a_name_held_by_a_symlink_or_a_directory_is_taken() {
    let dest = tempfile::tempdir().expect("dest");

    let dangling = dest.path().join("Show Episode 11.en.vtt");
    std::os::unix::fs::symlink(dest.path().join("nowhere.vtt"), &dangling).expect("symlink");
    let err = write_new(&dangling, b"WEBVTT\n\nhi\n")
        .await
        .expect_err("a dangling link is not a free name");
    assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
    assert!(
        std::fs::symlink_metadata(&dangling)
            .expect("the link is still there")
            .file_type()
            .is_symlink(),
        "the user's link survives"
    );
    assert!(
        !dest.path().join("nowhere.vtt").exists(),
        "nothing was written through the link"
    );

    let real = dest.path().join("empty.vtt");
    std::fs::write(&real, b"").expect("empty file");
    let linked = dest.path().join("Show Episode 12.en.vtt");
    std::os::unix::fs::symlink(&real, &linked).expect("symlink");
    let err = write_new(&linked, b"WEBVTT\n\nhi\n")
        .await
        .expect_err("a link to an empty file is not a free name");
    assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
    assert!(
        std::fs::symlink_metadata(&linked)
            .expect("the link is still there")
            .file_type()
            .is_symlink(),
        "the user's link survives"
    );
    assert_eq!(
        std::fs::metadata(&real).expect("the linked file").len(),
        0,
        "the linked file is untouched"
    );

    let dir = dest.path().join("Show Episode 13.en.vtt");
    std::fs::create_dir(&dir).expect("dir");
    let err = write_new(&dir, b"WEBVTT\n\nhi\n")
        .await
        .expect_err("a directory is not a free name");
    assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
    assert!(dir.is_dir(), "the directory survives");

    let leftovers: Vec<_> = std::fs::read_dir(dest.path())
        .expect("dir")
        .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with(".ani-gui-"))
        .collect();
    assert!(leftovers.is_empty(), "no scratch remains: {leftovers:?}");
}

/// The sidecar phase runs after the media tool has finished and is
/// bounded as a whole: the tracks are fetched together, and one
/// deadline covers them all, so a CDN that stalls cannot keep the
/// download "active" for a per-request timeout per track. Tracks
/// that do not arrive in time are skipped like refused ones.
#[tokio::test]
async fn tracks_that_stall_past_the_sidecar_deadline_are_skipped_and_the_phase_returns() {
    use crate::scraper::provider::SubtitleTrack;
    use wiremock::matchers::{method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    // Both tracks are held for the whole phase ([`crate::held`]): a
    // phase that waited on either would never return.
    let (hold, stalled) = crate::held::gate();
    for route in ["/subs/en.vtt", "/subs/es.vtt"] {
        Mock::given(method("GET"))
            .and(wm_path(route))
            .respond_with(crate::held::Held::new(
                hold.clone(),
                ResponseTemplate::new(200).set_body_string("WEBVTT\n\nlate\n"),
            ))
            .mount(&server)
            .await;
    }
    let dest = tempfile::tempdir().expect("dest");
    let track = |lang: &str, route: &str| SubtitleTrack {
        lang: lang.into(),
        label: lang.into(),
        default: false,
        url: format!("{}{route}", server.uri()),
    };
    let tracks = vec![track("en", "/subs/en.vtt"), track("es", "/subs/es.vtt")];
    // The tracks are held until after the phase, so its deadline is all
    // that ends it; a call that waited on them would never return. The
    // clock stands still until a track is held
    // ([`crate::held::frozen_until`]), so the deadline cannot run out
    // before the phase has asked for its tracks, however slow the
    // machine, and the phase returns at the deadline it applies, which
    // must be the one it is given.
    let deadline = std::time::Duration::from_millis(300);
    let client = reqwest::Client::new();
    let written = crate::held::frozen_until(
        tokio::time::timeout(
            // Only a guard against hanging the suite.
            std::time::Duration::from_secs(10),
            write_sidecar_subtitles_within(
                &client,
                &tracks,
                None,
                dest.path(),
                "Show Episode 14",
                deadline,
            ),
        ),
        stalled.asked(),
    )
    .await
    .ended_by(deadline, "the sidecar phase")
    .expect("the phase returned at its deadline, its tracks still held");
    stalled.release();
    assert!(written.is_empty(), "nothing arrived in time: {written:?}");
    assert!(!dest.path().join("Show Episode 14.en.vtt").exists());
    assert!(!dest.path().join("Show Episode 14.es.vtt").exists());
}

/// A track that answers in time lands even when another stalls: the
/// deadline skips the late one, not the phase.
#[tokio::test]
async fn a_track_that_answers_in_time_lands_beside_one_that_stalls() {
    use crate::scraper::provider::SubtitleTrack;
    use wiremock::matchers::{method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .respond_with(ResponseTemplate::new(200).set_body_string("WEBVTT\n\nquick\n"))
        .mount(&server)
        .await;
    // The late track is held for the whole phase ([`crate::held`]), on
    // a server of its own so the quick one is not held behind it.
    let stalling = MockServer::start().await;
    let (hold, stalled) = crate::held::gate();
    Mock::given(method("GET"))
        .and(wm_path("/subs/es.vtt"))
        .respond_with(crate::held::Held::new(
            hold,
            ResponseTemplate::new(200).set_body_string("WEBVTT\n\nlate\n"),
        ))
        .mount(&stalling)
        .await;
    let dest = tempfile::tempdir().expect("dest");
    let track = |lang: &str, server: &MockServer, route: &str| SubtitleTrack {
        lang: lang.into(),
        label: lang.into(),
        default: false,
        url: format!("{}{route}", server.uri()),
    };
    let tracks = vec![
        track("en", &server, "/subs/en.vtt"),
        track("es", &stalling, "/subs/es.vtt"),
    ];
    // The late track is held until after the phase, so its deadline is
    // all that ends it. The clock stands still until it is held and the
    // quick track has been staged ([`crate::held::frozen_until`]), so the
    // deadline cannot run out before the quick track lands, however slow
    // the machine, and the phase returns at the deadline it applies,
    // which must be the one it is given. The late one never answers
    // inside it, however long it is.
    let deadline = std::time::Duration::from_secs(2);
    let client = reqwest::Client::new();
    let dir = dest.path().to_path_buf();
    let staged = async {
        stalled.asked().await;
        // Watched off the runtime: a timer would not fire while the
        // clock stands still.
        tokio::task::spawn_blocking(move || {
            // Bounded, and a track that never lands fails here by name:
            // a watch that gave up and returned would let the clock run
            // on without it.
            let until = std::time::Instant::now() + std::time::Duration::from_secs(30);
            loop {
                if std::fs::read_dir(&dir).is_ok_and(|mut d| d.next().is_some()) {
                    return;
                }
                assert!(
                    std::time::Instant::now() < until,
                    "the quick track never landed"
                );
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        })
        .await
        .expect("the quick track lands");
    };
    let written = crate::held::frozen_until(
        tokio::time::timeout(
            // Only a guard against hanging the suite.
            std::time::Duration::from_secs(10),
            write_sidecar_subtitles_within(
                &client,
                &tracks,
                None,
                dest.path(),
                "Show Episode 15",
                deadline,
            ),
        ),
        staged,
    )
    .await
    .ended_by(deadline, "the sidecar phase")
    .expect("the phase returned at its deadline, the late track still held");
    stalled.release();
    let en = dest.path().join("Show Episode 15.en.vtt");
    assert_eq!(
        written,
        vec![en.clone()],
        "only the track that answered lands"
    );
    assert_eq!(
        std::fs::read_to_string(&en).expect("track"),
        "WEBVTT\n\nquick\n"
    );
    assert!(!dest.path().join("Show Episode 15.es.vtt").exists());
}

/// A track URL can point at something far larger than a subtitle
/// file — the video itself, behind a malformed descriptor. The writer
/// reads a body only up to the subtitle cap, skips one that proves
/// larger, and still lands the track beside it that fits.
#[tokio::test]
async fn a_body_over_the_subtitle_cap_is_skipped_and_the_track_beside_it_lands() {
    use crate::scraper::provider::SubtitleTrack;
    use wiremock::matchers::{method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    let mut oversized = b"WEBVTT\n\n".to_vec();
    oversized.resize(crate::proxy::upstream::SUBTITLE_BODY_CAP + 1, b'x');
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(oversized))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(wm_path("/subs/es.vtt"))
        .respond_with(ResponseTemplate::new(200).set_body_string("WEBVTT\n\nhola\n"))
        .mount(&server)
        .await;
    let dest = tempfile::tempdir().expect("dest");
    let track = |lang: &str, route: &str| SubtitleTrack {
        lang: lang.into(),
        label: lang.into(),
        default: false,
        url: format!("{}{route}", server.uri()),
    };
    let tracks = vec![track("en", "/subs/en.vtt"), track("es", "/subs/es.vtt")];
    let written = write_sidecar_subtitles(
        &reqwest::Client::new(),
        &tracks,
        None,
        dest.path(),
        "Show Episode 16",
    )
    .await;
    let es = dest.path().join("Show Episode 16.es.vtt");
    assert_eq!(written, vec![es.clone()], "only the track that fits lands");
    assert!(
        !dest.path().join("Show Episode 16.en.vtt").exists(),
        "an oversized body claims no name"
    );
}

/// A track's name follows its place in the listing, not which
/// tracks happened to arrive: when the first of two tracks in a
/// language fails, the second still lands under its suffixed name,
/// so a retry that brings the first one in does not find its name
/// taken by the second and write the second twice.
#[tokio::test]
async fn a_later_track_in_a_language_keeps_its_suffix_when_an_earlier_one_fails() {
    use crate::scraper::provider::SubtitleTrack;
    use wiremock::matchers::{method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/subs/en-a.vtt"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(wm_path("/subs/en-b.vtt"))
        .respond_with(ResponseTemplate::new(200).set_body_string("WEBVTT\n\nsecond\n"))
        .mount(&server)
        .await;
    let dest = tempfile::tempdir().expect("dest");
    let track = |route: &str| SubtitleTrack {
        lang: "en".into(),
        label: "English".into(),
        default: false,
        url: format!("{}{route}", server.uri()),
    };
    let tracks = vec![track("/subs/en-a.vtt"), track("/subs/en-b.vtt")];
    let written = write_sidecar_subtitles(
        &reqwest::Client::new(),
        &tracks,
        None,
        dest.path(),
        "Show Episode 17",
    )
    .await;
    let second = dest.path().join("Show Episode 17.en-1.vtt");
    assert_eq!(
        written,
        vec![second.clone()],
        "the second track keeps the name its place in the listing gives it"
    );
    assert!(
        !dest.path().join("Show Episode 17.en.vtt").exists(),
        "the first track's name stays free for it"
    );
}

/// A CDN in front of the subtitles can answer a challenge page with
/// 200. Written as a sidecar it would sit at the track's name for
/// good, since every later download keeps what it finds there. Only
/// a body that is a subtitle track claims the name.
#[tokio::test]
async fn a_body_that_is_not_webvtt_is_not_written_as_a_sidecar() {
    use crate::scraper::provider::SubtitleTrack;
    use wiremock::matchers::{method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string("<html><title>Just a moment...</title></html>")
                .insert_header("content-type", "text/html"),
        )
        .mount(&server)
        .await;
    let dest = tempfile::tempdir().expect("dest");
    let tracks = vec![SubtitleTrack {
        lang: "en".into(),
        label: "English".into(),
        default: true,
        url: format!("{}/subs/en.vtt", server.uri()),
    }];
    let written = write_sidecar_subtitles(
        &reqwest::Client::new(),
        &tracks,
        None,
        dest.path(),
        "Show Episode 4",
    )
    .await;
    assert!(written.is_empty(), "nothing claims the name: {written:?}");
    assert!(
        !dest.path().join("Show Episode 4.en.vtt").exists(),
        "a challenge page is not a subtitle track"
    );
}

mod sidecar_suffix_props {
    use super::sidecar_suffixes;
    use proptest::prelude::*;

    proptest! {
        /// A name follows the listing alone: the first track of a
        /// language is the language, every later one carries the
        /// count of the same language ahead of it, and no two tracks
        /// share a name.
        #[test]
        fn names_follow_the_listing_and_never_collide(
            langs in proptest::collection::vec("[a-z]{2,3}", 0..8)
        ) {
            let names = sidecar_suffixes(langs.iter().map(String::as_str));
            prop_assert_eq!(names.len(), langs.len());
            for (i, (lang, name)) in langs.iter().zip(&names).enumerate() {
                let earlier = langs[..i].iter().filter(|l| *l == lang).count();
                let expected = if earlier == 0 { lang.clone() } else { format!("{lang}-{earlier}") };
                prop_assert_eq!(name, &expected);
            }
            let mut distinct = names.clone();
            distinct.sort();
            distinct.dedup();
            prop_assert_eq!(distinct.len(), names.len());
        }

        /// Two names are the same file on a case-insensitive
        /// filesystem, so no two tracks share a name once case is
        /// folded, and the first track of a language keeps the tag's
        /// own spelling.
        #[test]
        fn names_never_collide_under_case_folding(
            langs in proptest::collection::vec("[pPtT]{2}", 0..8)
        ) {
            let names = sidecar_suffixes(langs.iter().map(String::as_str));
            prop_assert_eq!(names.len(), langs.len());
            for (i, (lang, name)) in langs.iter().zip(&names).enumerate() {
                let earlier = langs[..i]
                    .iter()
                    .filter(|l| l.to_lowercase() == lang.to_lowercase())
                    .count();
                let expected = if earlier == 0 { lang.clone() } else { format!("{lang}-{earlier}") };
                prop_assert_eq!(name, &expected);
            }
            let mut folded: Vec<String> = names.iter().map(|n| n.to_lowercase()).collect();
            folded.sort();
            folded.dedup();
            prop_assert_eq!(folded.len(), names.len());
        }
    }

    /// The packaged platforms differ here: Linux keeps `pt-BR.vtt`
    /// and `pt-br.vtt` apart, Windows does not, and a listing that
    /// tags two tracks that way would lose one there. The second
    /// takes a suffix on both.
    #[test]
    fn tags_differing_only_by_case_take_distinct_names() {
        let names = sidecar_suffixes(["pt-BR", "pt-br", "en", "EN"].into_iter());
        assert_eq!(names, vec!["pt-BR", "pt-br-1", "en", "EN-1"]);
    }

    /// A tag can itself look like a generated name: `en-1` listed
    /// beside `en` and `EN` would otherwise hand the third track the
    /// name the second already holds, once case is folded. A name is
    /// checked against every name given so far, and the count moves
    /// on until the name is free.
    #[test]
    fn a_tag_shaped_like_a_generated_name_does_not_take_another_tracks_name() {
        let names = sidecar_suffixes(["en", "en-1", "EN"].into_iter());
        assert_eq!(names, vec!["en", "en-1", "EN-2"]);
        let names = sidecar_suffixes(["en-1", "en", "en"].into_iter());
        assert_eq!(names, vec!["en-1", "en", "en-2"]);
    }

    proptest! {
        /// Tags drawn from a pool that includes generated-looking
        /// names and case variants: every name starts with its own
        /// tag, and no two names collide once case is folded.
        #[test]
        fn names_stay_distinct_when_tags_look_like_generated_names(
            langs in proptest::collection::vec(
                proptest::sample::select(vec!["en", "EN", "en-1", "En-1", "en-2", "pt", "PT-1"]),
                0..8,
            )
        ) {
            let names = sidecar_suffixes(langs.iter().copied());
            prop_assert_eq!(names.len(), langs.len());
            for (lang, name) in langs.iter().zip(&names) {
                prop_assert!(name.starts_with(lang), "{name} does not start with {lang}");
            }
            let mut folded: Vec<String> = names.iter().map(|n| n.to_lowercase()).collect();
            folded.sort();
            folded.dedup();
            prop_assert_eq!(folded.len(), names.len());
        }
    }

    /// A name's identity is portable: the packaged platforms fold
    /// case by different tables — Windows' calls Greek sigma and
    /// final sigma one name, the case fold here does not — and a
    /// table can only be wrong one entry at a time, as this file's
    /// target-lock rationale records. So a name is spelled in a
    /// portable ASCII alphabet, and two tags that leave nothing of
    /// it take their place in the listing as the name; two spellings
    /// the folds disagree on can then never meet in one file.
    #[test]
    fn tags_outside_the_portable_alphabet_take_positional_names() {
        let names = sidecar_suffixes(["σ", "ς"].into_iter());
        assert_eq!(names, vec!["track-1", "track-2"]);
        let names = sidecar_suffixes(["pt-BR", "pt-br"].into_iter());
        assert_eq!(
            names,
            vec!["pt-BR", "pt-br-1"],
            "an ASCII tag keeps its own spelling"
        );
    }

    proptest! {
        /// Whatever the tags are, every name is spelled in the
        /// portable alphabet — ASCII letters, digits and hyphens —
        /// and no two collide once folded by the one table every
        /// platform agrees on, ASCII's.
        #[test]
        fn names_are_portable_and_never_collide_under_ascii_folding(
            langs in proptest::collection::vec("\\PC{0,6}", 0..8)
        ) {
            let names = sidecar_suffixes(langs.iter().map(String::as_str));
            prop_assert_eq!(names.len(), langs.len());
            for name in &names {
                prop_assert!(!name.is_empty(), "a name is never empty");
                prop_assert!(
                    name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'),
                    "{name:?} is outside the portable alphabet"
                );
            }
            let mut folded: Vec<String> = names.iter().map(|n| n.to_ascii_lowercase()).collect();
            folded.sort();
            folded.dedup();
            prop_assert_eq!(folded.len(), names.len());
        }
    }
}

// ── the sidecar phase is bounded in count and in flight ────────────

/// The sidecar writer is a backstop behind the resolve, which has
/// already cut every listing it builds to the cap by the user's
/// preference: a listing that reaches the writer longer than the cap
/// did not come through the resolve, and only its first cap-many are
/// fetched, in listing order.
#[tokio::test]
async fn a_listing_beyond_the_track_cap_writes_only_the_first_cap_many() {
    use crate::proxy::upstream::SUBTITLE_TRACK_CAP;
    use crate::scraper::provider::SubtitleTrack;
    use wiremock::matchers::{method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    let total = SUBTITLE_TRACK_CAP + 3;
    for i in 0..total {
        Mock::given(method("GET"))
            .and(wm_path(format!("/subs/l{i:02}.vtt")))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(format!("WEBVTT\n\ncue {i}\n")),
            )
            .mount(&server)
            .await;
    }
    let dest = tempfile::tempdir().expect("dest");
    let tracks: Vec<SubtitleTrack> = (0..total)
        .map(|i| SubtitleTrack {
            lang: format!("l{i:02}"),
            label: format!("Language {i}"),
            default: false,
            url: format!("{}/subs/l{i:02}.vtt", server.uri()),
        })
        .collect();
    // The host's budget would pace the fetches past its burst at a
    // token a second and a half, and this test is about the cap, not
    // the pacing: the host here lets every request through at once.
    let budget = crate::proxy::host_budget::HostBudget::new(
        u32::try_from(total).expect("small"),
        crate::proxy::host_budget::SEGMENT_REFILL,
    );
    let staged = stage_sidecar_subtitles_with(
        &reqwest::Client::new(),
        &budget,
        &crate::commands::download_pacing::SidecarGate::never(),
        &tracks,
        None,
        dest.path(),
        "Show Episode 16",
        SIDECAR_PHASE_DEADLINE,
        SIDECAR_FETCH_CONCURRENCY,
    )
    .await;
    let written = crate::commands::download_transfer::install_staged(staged);
    let expected: Vec<std::path::PathBuf> = (0..SUBTITLE_TRACK_CAP)
        .map(|i| dest.path().join(format!("Show Episode 16.l{i:02}.vtt")))
        .collect();
    assert_eq!(
        written, expected,
        "the first cap-many land, in listing order"
    );
    for i in SUBTITLE_TRACK_CAP..total {
        assert!(
            !dest
                .path()
                .join(format!("Show Episode 16.l{i:02}.vtt"))
                .exists(),
            "track {i} is past the cap and never fetched"
        );
    }
    assert_eq!(
        server.received_requests().await.expect("recorded").len(),
        SUBTITLE_TRACK_CAP,
        "no request is made for a track past the cap"
    );
}

/// The tracks are fetched a few at a time, not all at once. A
/// server of the test's own counts the requests it holds open at
/// once: with one in flight it never sees a second, and with three
/// in flight over six tracks it sees more than one and never a
/// fourth. Counting in-flight requests holds on any machine; the
/// wall clock does not.
#[tokio::test]
async fn no_more_tracks_are_in_flight_than_the_fetch_concurrency_allows() {
    use crate::scraper::provider::SubtitleTrack;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("a port");
    let port = listener.local_addr().expect("addr").port();
    let in_flight = Arc::new(AtomicUsize::new(0));
    let most_at_once = Arc::new(AtomicUsize::new(0));
    {
        let in_flight = Arc::clone(&in_flight);
        let most_at_once = Arc::clone(&most_at_once);
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let in_flight = Arc::clone(&in_flight);
                let most_at_once = Arc::clone(&most_at_once);
                tokio::spawn(async move {
                    let now = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
                    most_at_once.fetch_max(now, Ordering::SeqCst);
                    // The request head, then a beat held open so the
                    // other fetches of the batch overlap it.
                    let mut head = Vec::new();
                    let mut byte = [0u8; 1];
                    while socket.read(&mut byte).await.is_ok_and(|n| n == 1) {
                        head.push(byte[0]);
                        if head.ends_with(b"\r\n\r\n") {
                            break;
                        }
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                    let body = "WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n";
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/vtt\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(response.as_bytes()).await;
                    let _ = socket.shutdown().await;
                    in_flight.fetch_sub(1, Ordering::SeqCst);
                });
            }
        });
    }
    let track = |lang: &str| SubtitleTrack {
        lang: lang.into(),
        label: lang.into(),
        default: false,
        url: format!("http://127.0.0.1:{port}/subs/{lang}.vtt"),
    };
    let phase = |langs: &[&str], concurrency: usize| {
        let tracks: Vec<SubtitleTrack> = langs.iter().map(|l| track(l)).collect();
        let most_at_once = Arc::clone(&most_at_once);
        async move {
            most_at_once.store(0, Ordering::SeqCst);
            let dest = tempfile::tempdir().expect("dest");
            let written = write_sidecar_subtitles_with(
                &reqwest::Client::new(),
                &tracks,
                None,
                dest.path(),
                "Show Episode 17",
                std::time::Duration::from_secs(30),
                concurrency,
            )
            .await;
            assert_eq!(
                written.len(),
                tracks.len(),
                "every track lands: {written:?}"
            );
            most_at_once.load(Ordering::SeqCst)
        }
    };
    let one_at_a_time = phase(&["en", "es", "fr"], 1).await;
    assert_eq!(
        one_at_a_time, 1,
        "one in flight never lets the server see a second"
    );
    let three_at_a_time = phase(&["en", "es", "fr", "de", "it", "pt"], 3).await;
    assert!(
        (2..=3).contains(&three_at_a_time),
        "three in flight overlap and never exceed three: {three_at_a_time}"
    );
}

// ── the immediate writer, the tests' seam over staging and install ──

// The downloads stage the sidecar phase beside the transfer and
// install afterwards; the tests drive the phase whole, so the
// immediate form — the staging followed by the install, a claim
// filled and installed in one step — lives here beside them.

/// Fetch each sidecar track with the source's referer and write it
/// beside the media as `<stem>.<lang>.vtt`. A track the CDN refuses,
/// or has not served by [`SIDECAR_PHASE_DEADLINE`], is logged and
/// skipped: the episode downloaded, and that is the transfer.
/// Returns the paths written.
async fn write_sidecar_subtitles(
    client: &reqwest::Client,
    tracks: &[crate::scraper::provider::SubtitleTrack],
    referer: Option<&str>,
    dest: &std::path::Path,
    file_stem: &str,
) -> Vec<PathBuf> {
    write_sidecar_subtitles_within(
        client,
        tracks,
        referer,
        dest,
        file_stem,
        SIDECAR_PHASE_DEADLINE,
    )
    .await
}

/// [`write_sidecar_subtitles`] under a caller's deadline, with the
/// tracks fetched [`SIDECAR_FETCH_CONCURRENCY`] at a time.
async fn write_sidecar_subtitles_within(
    client: &reqwest::Client,
    tracks: &[crate::scraper::provider::SubtitleTrack],
    referer: Option<&str>,
    dest: &std::path::Path,
    file_stem: &str,
    deadline: std::time::Duration,
) -> Vec<PathBuf> {
    write_sidecar_subtitles_with(
        client,
        tracks,
        referer,
        dest,
        file_stem,
        deadline,
        SIDECAR_FETCH_CONCURRENCY,
    )
    .await
}

/// The sidecar phase in full: [`stage_sidecar_subtitles_with`], then
/// every staged track installed at its name.
async fn write_sidecar_subtitles_with(
    client: &reqwest::Client,
    tracks: &[crate::scraper::provider::SubtitleTrack],
    referer: Option<&str>,
    dest: &std::path::Path,
    file_stem: &str,
    deadline: std::time::Duration,
    concurrency: usize,
) -> Vec<PathBuf> {
    let staged = stage_sidecar_subtitles_with(
        client,
        &crate::proxy::host_budget::HostBudget::fresh(),
        &crate::commands::download_pacing::SidecarGate::never(),
        tracks,
        referer,
        dest,
        file_stem,
        deadline,
        concurrency,
    )
    .await;
    crate::commands::download_transfer::install_staged(staged)
}

/// Write `body` to a file whose name is free (see [`name_is_taken`]):
/// a claim staged and installed in one step.
async fn write_new(path: &std::path::Path, body: &[u8]) -> std::io::Result<()> {
    claim_new(path).await?.finish(body).await
}

impl SidecarClaim {
    /// Write the whole body to the scratch and install it at the name:
    /// [`Self::fill`] and [`Self::install`] in one step.
    ///
    /// # Errors
    /// The write's own; `AlreadyExists` when the name was taken in
    /// the meantime. The scratch is removed on every way out.
    async fn finish(mut self, body: &[u8]) -> std::io::Result<()> {
        self.fill(body).await?;
        self.install()
    }
}

/// A primary whose catalogue answers but whose stream chain is
/// broken: every stream answers a block. Search and listing are the
/// range stub's.
#[cfg(unix)]
fn stub_range_show_with_a_broken_stream_chain(
    provider: crate::scraper::provider::ProviderId,
) -> std::sync::Arc<TableProvider> {
    let blocked =
        || crate::scraper::table_provider::Answer::fails(|| AniError::Upstream { status: 503 });
    std::sync::Arc::new(
        TableProvider::one_show(
            "",
            ("range-show-21", "Range Show"),
            &[(2101, 1), (2102, 2)],
            &[],
            "",
        )
        .answering_as(provider)
        .stream_from(2101, "sub", blocked())
        .stream_from(2102, "sub", blocked()),
    )
}

/// A fallback carrying the same two-episode show, each episode
/// streaming in sub.
#[cfg(unix)]
fn stub_fallback_range_show(
    provider: crate::scraper::provider::ProviderId,
) -> std::sync::Arc<TableProvider> {
    std::sync::Arc::new(
        TableProvider::one_show(
            "",
            ("range-show-21", "Range Show"),
            &[(9101, 1), (9102, 2)],
            &[],
            "",
        )
        .answering_as(provider)
        .stream(9101, "sub", "https://cdn.example/h/9101/master.m3u8")
        .stream(9102, "sub", "https://cdn.example/h/9102/master.m3u8"),
    )
}

/// A range commits to a provider only once that provider has served
/// the range's first stream, not once it has answered a search: a
/// primary whose catalogue pages work but whose stream chain is
/// broken hands the range to the fallback, as a single download
/// would, instead of aborting it.
#[cfg(unix)]
#[tokio::test]
async fn a_range_download_fails_over_when_the_primarys_stream_chain_is_broken() {
    let primary =
        stub_range_show_with_a_broken_stream_chain(crate::scraper::provider::ProviderId::TestA);
    let fallback = stub_fallback_range_show(crate::scraper::provider::ProviderId::TestB);
    let td = tempfile::tempdir().expect("td");
    let mut state = native_test_state(&td, &primary);
    state.providers.set_order(vec![
        crate::scraper::provider::ProviderId::TestA,
        crate::scraper::provider::ProviderId::TestB,
    ]);
    state.providers.set_stub(std::sync::Arc::clone(&fallback));
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"$*\" >> {}\n{}\nexit 0",
            crate::stub_file::sh_quote(&log),
            writes_its_output("video")
        ),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Range Show",
        "episode": "1-2",
        "mode": "sub",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    download_with_tools(&state, &args, &path_env, |_p| {})
        .await
        .expect("the range completes through the fallback");
    let calls = std::fs::read_to_string(&log).expect("both episodes ran");
    assert_eq!(
        calls.lines().count(),
        2,
        "one transfer per episode: {calls}"
    );
    assert!(
        calls.contains("/h/9101/master.m3u8") && calls.contains("/h/9102/master.m3u8"),
        "both streams came from the fallback: {calls}"
    );
}

/// A resolve that served a stream is a positive availability fact
/// naming the provider that served it, on the download path as on
/// the play path: the next operation for the show starts from that
/// provider instead of from the primary, whose clean miss would end
/// the walk before the provider already proven to work is asked.
#[cfg(unix)]
#[tokio::test]
async fn a_download_remembers_the_provider_that_served_it() {
    let server = stub_range_show();
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("video")),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Range Show",
        "episode": "1",
        "mode": "sub",
        "kitsu_id": "3821",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    assert_eq!(
        crate::commands::availability::cached_provider(&state, "3821", "sub"),
        None,
        "nothing is remembered before the resolve"
    );
    download_with_tools(&state, &args, &path_env, |_p| {})
        .await
        .expect("the download completes");
    assert_eq!(
        crate::commands::availability::cached_provider(&state, "3821", "sub"),
        Some(crate::scraper::provider::ProviderId::TestA),
        "the provider that served the stream is remembered"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_range_download_through_the_fallback_remembers_the_fallback() {
    let primary =
        stub_range_show_with_a_broken_stream_chain(crate::scraper::provider::ProviderId::TestA);
    let fallback = stub_fallback_range_show(crate::scraper::provider::ProviderId::TestB);
    let td = tempfile::tempdir().expect("td");
    let mut state = native_test_state(&td, &primary);
    state.providers.set_order(vec![
        crate::scraper::provider::ProviderId::TestA,
        crate::scraper::provider::ProviderId::TestB,
    ]);
    state.providers.set_stub(std::sync::Arc::clone(&fallback));
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("video")),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Range Show",
        "episode": "1-2",
        "mode": "sub",
        "kitsu_id": "3821",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    download_with_tools(&state, &args, &path_env, |_p| {})
        .await
        .expect("the range completes through the fallback");
    assert_eq!(
        crate::commands::availability::cached_provider(&state, "3821", "sub"),
        Some(crate::scraper::provider::ProviderId::TestB),
        "the fallback that served the range is remembered"
    );
}

// ── the walk's clean miss on a single download ────────────────────

/// A single download that misses cleanly stamps the miss as the
/// provider's negative row, as the play path does: the lists stop
/// re-probing a show the provider searched and has not got.
#[tokio::test]
async fn a_download_stamps_the_walks_clean_miss_as_the_providers_negative_row() {
    // A catalogue that answers every search with nothing.
    let server = std::sync::Arc::new(TableProvider::new());
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let dest = tempfile::tempdir().expect("dest");
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Ghost Show",
        "episode": "1",
        "mode": "sub",
        "kitsu_id": "3807",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let bin = dir_with_a_findable_tool();
    let err = download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {})
        .await
        .expect_err("nothing matches");
    assert!(matches!(err, AniError::NoResults));
    let cached = crate::commands::availability::batch_cached(
        &state,
        &crate::commands::availability::AvailabilityBatchArgs {
            kitsu_ids: vec!["3807".into()],
            mode: "sub".into(),
        },
    );
    assert_eq!(
        cached.cached.get("3807"),
        Some(&false),
        "the clean miss is the provider's negative row"
    );
}

// ── the sidecar writer's other ways out ───────────────────────────

/// A track whose fetch fails at the connection is skipped like a
/// refused one: nothing lands at its name.
#[tokio::test]
async fn a_subtitle_fetch_that_fails_is_skipped() {
    use crate::scraper::provider::SubtitleTrack;
    let dest = tempfile::tempdir().expect("dest");
    let tracks = vec![SubtitleTrack {
        lang: "en".into(),
        label: "English".into(),
        default: true,
        url: "http://127.0.0.1:1/subs/en.vtt".into(),
    }];
    let written = write_sidecar_subtitles(
        &reqwest::Client::new(),
        &tracks,
        None,
        dest.path(),
        "Show Episode 6",
    )
    .await;
    assert!(written.is_empty());
    assert!(!dest.path().join("Show Episode 6.en.vtt").exists());
}

/// Two tracks in one language keep both files: the second is
/// suffixed by its position, so neither overwrites the other.
#[tokio::test]
async fn two_tracks_in_one_language_keep_both_files() {
    use crate::scraper::provider::SubtitleTrack;
    use wiremock::matchers::{method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    for (route, cue) in [("/subs/en-a.vtt", "first"), ("/subs/en-b.vtt", "second")] {
        Mock::given(method("GET"))
            .and(wm_path(route))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_string(format!("WEBVTT\n\n00:00.000 --> 00:01.000\n{cue}\n")),
            )
            .mount(&server)
            .await;
    }
    let dest = tempfile::tempdir().expect("dest");
    let track = |route: &str| SubtitleTrack {
        lang: "en".into(),
        label: "English".into(),
        default: false,
        url: format!("{}{route}", server.uri()),
    };
    let tracks = vec![track("/subs/en-a.vtt"), track("/subs/en-b.vtt")];
    let written = write_sidecar_subtitles(
        &reqwest::Client::new(),
        &tracks,
        None,
        dest.path(),
        "Show Episode 7",
    )
    .await;
    let first = dest.path().join("Show Episode 7.en.vtt");
    let second = dest.path().join("Show Episode 7.en-1.vtt");
    assert_eq!(written, vec![first.clone(), second.clone()]);
    assert!(std::fs::read_to_string(&first)
        .expect("first")
        .ends_with("first\n"));
    assert!(std::fs::read_to_string(&second)
        .expect("second")
        .ends_with("second\n"));
}

/// A write that fails for a reason other than a taken name — the
/// destination directory is gone — skips the track and writes
/// nothing anywhere.
#[tokio::test]
async fn a_subtitle_write_that_fails_is_skipped() {
    use crate::scraper::provider::SubtitleTrack;
    use wiremock::matchers::{method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .respond_with(ResponseTemplate::new(200).set_body_string("WEBVTT\n\nhi\n"))
        .mount(&server)
        .await;
    let parent = tempfile::tempdir().expect("parent");
    let gone = parent.path().join("gone");
    let tracks = vec![SubtitleTrack {
        lang: "en".into(),
        label: "English".into(),
        default: true,
        url: format!("{}/subs/en.vtt", server.uri()),
    }];
    let written = write_sidecar_subtitles(
        &reqwest::Client::new(),
        &tracks,
        None,
        &gone,
        "Show Episode 8",
    )
    .await;
    assert!(written.is_empty());
    assert!(!gone.exists(), "a failed write creates nothing");
}

/// Where the rename install cannot claim the name for a reason other
/// than a taken one, it fails with that reason and leaves the
/// scratch; and the empty claim it makes does not outlive a rename
/// that fails because the scratch is gone.
#[test]
fn the_rename_install_fails_plainly_where_it_cannot_claim_and_keeps_no_claim_without_a_scratch() {
    let dest = tempfile::tempdir().expect("dest");
    let scratch = dest.path().join(".ani-gui-0-scratch.part.vtt");
    std::fs::write(&scratch, b"WEBVTT\n\nhi\n").expect("scratch");
    let unclaimable = dest.path().join("gone").join("Show Episode 9.en.vtt");
    let err = install_by_rename(&scratch, &unclaimable).expect_err("no directory to claim in");
    assert_eq!(err.kind(), std::io::ErrorKind::NotFound);
    assert!(scratch.exists(), "the scratch stays with its claim");

    let target = dest.path().join("Show Episode 10.en.vtt");
    let missing = dest.path().join(".ani-gui-0-missing.part.vtt");
    let err = install_by_rename(&missing, &target).expect_err("nothing to move");
    assert_eq!(err.kind(), std::io::ErrorKind::NotFound);
    assert!(
        !target.exists(),
        "the empty claim made for the rename is removed with it"
    );
}

// ── a range's first episode the remembered provider lacks ─────────

/// A range whose first episode the remembered provider does not
/// carry, on a title the other provider lacks, is the episode's
/// verdict — the show is there, this episode is not — and not the
/// title miss the other provider answered: the positive row that
/// remembered the provider stands, and nothing writes an absence
/// over it.
#[cfg(unix)]
#[tokio::test]
async fn a_range_start_the_remembered_provider_lacks_keeps_the_episode_verdict_and_the_row() {
    // A catalogue that answers every search with nothing.
    let primary = std::sync::Arc::new(
        TableProvider::new().answering_as(crate::scraper::provider::ProviderId::TestA),
    );
    let fallback = stub_fallback_range_show(crate::scraper::provider::ProviderId::TestB);
    let td = tempfile::tempdir().expect("td");
    let mut state = native_test_state(&td, &primary);
    state.providers.set_order(vec![
        crate::scraper::provider::ProviderId::TestA,
        crate::scraper::provider::ProviderId::TestB,
    ]);
    state.providers.set_stub(std::sync::Arc::clone(&fallback));
    crate::commands::availability::write_cache(
        &state,
        "3821",
        "sub",
        true,
        Some(crate::scraper::provider::ProviderId::TestB),
    );
    let dest = tempfile::tempdir().expect("dest");
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Range Show",
        "episode": "3-4",
        "mode": "sub",
        "kitsu_id": "3821",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let bin = dir_with_a_findable_tool();
    let err = download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {})
        .await
        .expect_err("the remembered provider lists two episodes, not a third");
    assert!(matches!(err, AniError::EpisodeUnavailable), "{err:?}");
    assert_eq!(
        crate::commands::availability::cached_provider(&state, "3821", "sub"),
        Some(crate::scraper::provider::ProviderId::TestB),
        "the row that remembered the provider stands; an episode verdict writes no absence"
    );
}

// ── a download yields to live playback ──────────────────────────────

/// A yt-dlp stub that logs its pid, its arguments and the folder it
/// runs in, then waits for
/// `go` before writing its output and logging that it finished — so a
/// test can watch which spawn ran with which concurrency, release the
/// one it wants to finish, and tell a spawn that was killed (it never
/// logs `done`) from one that ran to the end.
#[cfg(unix)]
fn stage_waiting_ytdlp(bin: &std::path::Path, log: &std::path::Path, go: &std::path::Path) {
    stage_tool(
        bin,
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"$$ $* @ $PWD\" >> {log}\nwhile [ ! -f {go} ]; do sleep 0.05; done\n{write}\nprintf '%s\\n' \"done $$\" >> {log}\nexit 0",
            log = crate::stub_file::sh_quote(log),
            go = crate::stub_file::sh_quote(go),
            write = writes_its_output("video")),
    );
}

/// Polls `log` until `cond` holds over its lines, within a bound.
#[cfg(unix)]
async fn until_log(
    log: &std::path::Path,
    what: &str,
    cond: impl Fn(&[String]) -> bool,
) -> Vec<String> {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        let lines: Vec<String> = std::fs::read_to_string(log)
            .unwrap_or_default()
            .lines()
            .map(str::to_string)
            .collect();
        if cond(&lines) {
            return lines;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for {what}: {lines:?}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
}

/// Returns once a transfer has queued behind the lane `queue` watches.
/// A second spawn in `log` first is the lane let through while held.
#[cfg(unix)]
async fn queued_behind_the_lane(queue: &crate::held::Queue, log: &std::path::Path) {
    tokio::select! {
        () = queue.joined() => {}
        lines = until_log(log, "a second spawn", |l| {
            l.iter().filter(|l| !l.starts_with("done")).count() > 1
        }) => panic!("a second transfer spawned while the lane was held: {lines:?}"),
    }
}

/// Returns once the process `pid` is gone: no such process, or one
/// that has exited and waits only to be reaped.
#[cfg(unix)]
async fn until_gone(pid: &str, what: &str) {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        let signalled = std::process::Command::new("kill")
            .args(["-0", pid])
            .stderr(std::process::Stdio::null())
            .status()
            .expect("kill -0")
            .success();
        let exited = || {
            std::process::Command::new("ps")
                .args(["-o", "stat=", "-p", pid])
                .output()
                .is_ok_and(|o| {
                    String::from_utf8_lossy(&o.stdout)
                        .trim_start()
                        .starts_with('Z')
                })
        };
        if !signalled || exited() {
            return;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for {what} ({pid}) to be gone"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
}

/// The byte-rate limit a logged spawn carries, if any.
#[cfg(unix)]
fn rate_limit_of(line: &str) -> Option<&str> {
    let mut parts = line.split_whitespace();
    while let Some(p) = parts.next() {
        if p == "--limit-rate" {
            return parts.next();
        }
    }
    None
}

#[cfg(unix)]
fn concurrency_of(line: &str) -> Option<&str> {
    let mut parts = line.split_whitespace();
    while let Some(p) = parts.next() {
        if p == "-N" {
            return parts.next();
        }
    }
    None
}

/// A download running unpaced sends its fragments past the host's
/// budget; once it ends, a host the player then fetches from starts
/// where the download's requests in flight left it — for yt-dlp's
/// sixteen, four of the burst — not full.
#[cfg(unix)]
#[tokio::test]
async fn an_unpaced_download_is_charged_to_the_hosts_budget() {
    // The fallback's case runs the failed yt-dlp first; the hold that
    // matters is its sixteen.
    for ytdlp in [true, false] {
        let bin = tempfile::tempdir().expect("bin");
        let dest = tempfile::tempdir().expect("dest");
        if ytdlp {
            stage_tool(
                bin.path(),
                "yt-dlp",
                &format!("{}\nexit 0", writes_its_output("video")),
            );
        } else {
            stage_tool(bin.path(), "yt-dlp", "echo boom >&2; exit 1");
            stage_tool(
                bin.path(),
                "ffmpeg",
                "last=\"\"\nfor a in \"$@\"; do last=\"$a\"; done\nprintf 'GOODMP4' > \"$last\"\nexit 0",
            );
        }
        let budget = crate::proxy::host_budget::HostBudget::fresh();
        let is_live = || false;
        let lane = tokio::sync::Semaphore::new(1);
        let pacing = crate::commands::download_pacing::Pacing::new(
            &is_live,
            std::time::Duration::from_millis(50),
            &lane,
        )
        .charged_to(&budget);
        let started = std::time::Instant::now();
        spawn_download_tool_paced(
            &StreamSource {
                master_url: "https://cdn.example/x/master.m3u8".into(),
                referer: None,
                subtitles: Vec::new(),
                separate_audio: false,
            },
            dest.path(),
            "Show Episode 1",
            None,
            &bin.path().display().to_string(),
            std::time::Duration::from_secs(10),
            &mut |_l: &str| {},
            &pacing,
        )
        .await
        .expect("the transfer completes");
        let mut admitted = 0;
        while tokio::time::timeout(
            std::time::Duration::from_millis(100),
            budget.admit("seg.example:443"),
        )
        .await
        .is_ok()
        {
            admitted += 1;
            assert!(admitted <= 20, "ytdlp={ytdlp}: nothing held");
        }
        // Four, and one more for every refill that matured since the
        // hold first applied, which was after `started`: the clock is
        // real, so a slow runner sees more.
        let refills = started.elapsed().as_secs_f64()
            / crate::proxy::host_budget::SEGMENT_REFILL.as_secs_f64();
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let most = 4 + refills.ceil() as usize;
        assert!(
            (4..=most.min(19)).contains(&admitted),
            "ytdlp={ytdlp}: {admitted}, at most {most}"
        );
    }
}

/// While a download's tool runs, every host's tokens are held to what
/// its requests in flight leave: sixteen for a free run, one for a run
/// paced while playback is live.
#[cfg(unix)]
#[tokio::test]
async fn a_running_download_holds_the_budget_to_what_its_tool_leaves() {
    for (playing, left) in [(false, 4usize), (true, 19usize)] {
        let bin = tempfile::tempdir().expect("bin");
        let dest = tempfile::tempdir().expect("dest");
        let log = dest.path().join("calls.log");
        let go = dest.path().join("go");
        stage_waiting_ytdlp(bin.path(), &log, &go);
        let budget = crate::proxy::host_budget::HostBudget::fresh();
        let live = std::sync::atomic::AtomicBool::new(playing);
        let is_live = || live.load(std::sync::atomic::Ordering::Relaxed);
        let lane = tokio::sync::Semaphore::new(1);
        let pacing = crate::commands::download_pacing::Pacing::new(
            &is_live,
            std::time::Duration::from_millis(50),
            &lane,
        )
        .charged_to(&budget);
        let path_env = bin.path().display().to_string();
        let mut on_line = |_l: &str| {};
        let source = StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        };
        let transfer = spawn_download_tool_paced(
            &source,
            dest.path(),
            "Show Episode 1",
            None,
            &path_env,
            std::time::Duration::from_secs(10),
            &mut on_line,
            &pacing,
        );
        let drive = async {
            until_log(&log, "the run", |l| !l.is_empty()).await;
            // The budget's clock is paused from the host's first request
            // until the one that waits has been seen to. On the real
            // clock the host's bucket refills from that first request,
            // and a runner that let a refill's worth pass before the last
            // look found a token rightly matured, which the test read as
            // the hold letting one through. Paused,
            // the clock moves only to a timer, while the runtime waits:
            // the requests within what is left take no time, and the one
            // past it waits on the deadline here, which comes before the
            // refill does. The tool runs on its own clock meanwhile; its
            // run's deadline is seconds past where these timers take the
            // paused one.
            tokio::time::pause();
            for i in 0..left {
                tokio::time::timeout(
                    std::time::Duration::from_millis(200),
                    budget.admit("seg.example:443"),
                )
                .await
                .unwrap_or_else(|_| panic!("playing={playing}: request {i} within what is left"));
            }
            assert!(
                tokio::time::timeout(
                    std::time::Duration::from_millis(300),
                    budget.admit("seg.example:443"),
                )
                .await
                .is_err(),
                "playing={playing}: the next waits"
            );
            tokio::time::resume();
            std::fs::write(&go, b"").expect("go");
        };
        let (got, ()) = tokio::join!(transfer, drive);
        got.expect("the transfer completes");
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_download_started_while_playback_is_live_runs_paced() {
    // Sixteen fragments in flight against the host the player is
    // streaming from starve the player's next segment; a download
    // that starts while segments are flowing asks for one.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    let go = dest.path().join("go");
    std::fs::write(&go, b"").expect("go");
    stage_waiting_ytdlp(bin.path(), &log, &go);
    let live = std::sync::atomic::AtomicBool::new(true);
    let is_live = || live.load(std::sync::atomic::Ordering::Relaxed);
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    );
    let mut lines = Vec::new();
    let got = spawn_download_tool_paced(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 3",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
        &pacing,
    )
    .await
    .expect("the paced transfer completes");
    assert_eq!(got, Transferred::Episode);
    let calls = std::fs::read_to_string(&log).expect("the tool ran");
    let spawns: Vec<&str> = calls.lines().filter(|l| !l.starts_with("done")).collect();
    assert_eq!(spawns.len(), 1, "one spawn: {calls}");
    assert_eq!(
        concurrency_of(spawns[0]),
        Some("1"),
        "paced while playback is live: {calls}"
    );
    assert!(dest.path().join("Show Episode 3.mp4").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_running_download_yields_when_playback_starts_and_resumes_paced() {
    // The download was running sixteen wide with nothing playing;
    // the user starts an episode. yt-dlp cannot change its
    // concurrency mid-run, so the supervisor takes it down and
    // starts it again paced, on the same output: yt-dlp resumes from
    // the fragments it already has, and the killed run never
    // finishes anything.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    let go = dest.path().join("go");
    stage_waiting_ytdlp(bin.path(), &log, &go);
    let live = std::sync::atomic::AtomicBool::new(false);
    let is_live = || live.load(std::sync::atomic::Ordering::Relaxed);
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    );
    let mut lines = Vec::new();
    let source = StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let path_env = bin.path().display().to_string();
    let mut on_line = |l: &str| lines.push(l.to_string());
    let transfer = spawn_download_tool_paced(
        &source,
        dest.path(),
        "Show Episode 4",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut on_line,
        &pacing,
    );
    let drive = async {
        let first = until_log(&log, "the first spawn", |l| l.len() == 1).await;
        assert_eq!(
            concurrency_of(&first[0]),
            Some("16"),
            "nothing playing: full speed"
        );
        live.store(true, std::sync::atomic::Ordering::Relaxed);
        let second = until_log(&log, "the paced respawn", |l| l.len() == 2).await;
        assert_eq!(
            concurrency_of(&second[1]),
            Some("1"),
            "playback started: paced"
        );
        std::fs::write(&go, b"").expect("go");
    };
    let (got, ()) = tokio::join!(transfer, drive);
    assert_eq!(
        got.expect("the resumed transfer completes"),
        Transferred::Episode
    );
    // The first run is gone before its log is read: a first run that
    // was left going, and has not got round to finishing yet, has not
    // logged it either, and proves nothing.
    let first_pid = std::fs::read_to_string(&log)
        .expect("the tool ran")
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().next())
        .expect("the first run's pid")
        .to_string();
    until_gone(&first_pid, "the first run").await;
    let calls = std::fs::read_to_string(&log).expect("the tool ran");
    let done: Vec<&str> = calls.lines().filter(|l| l.starts_with("done")).collect();
    let second_pid = calls
        .lines()
        .nth(1)
        .and_then(|l| l.split_whitespace().next());
    assert_eq!(
        done.len(),
        1,
        "only the respawn finished; the first was taken down: {calls}"
    );
    assert_eq!(
        done[0].split_whitespace().nth(1),
        second_pid,
        "the run that finished is the paced one: {calls}"
    );
    assert!(dest.path().join("Show Episode 4.mp4").exists());
}

/// A tree kill that lands late: the teardown's command returns at
/// once and the process group dies a moment later, as a real kill
/// does — a kill only asks, and a process exits when the kernel gets
/// to it. Stretching that moment is what lets a case
/// see whether the supervisor waited for the exit or only for the
/// request. Holds the probe's scope for as long as it is registered.
#[cfg(unix)]
struct SlowTreeKill {
    _scope: tokio::sync::MutexGuard<'static, ()>,
    _dir: tempfile::TempDir,
}

#[cfg(unix)]
impl SlowTreeKill {
    async fn register(delay: &str) -> Self {
        Self::register_script(&format!(
            "( sleep {delay}; kill -s KILL -- -\"$1\" ) >/dev/null 2>&1 &\nexit 0"
        ))
        .await
    }

    /// The late kill for the trees of the tools staged in `bin` only —
    /// a group with a process whose command line names `bin`, the tool
    /// itself or a helper that names it; any other tree is killed at
    /// once. For a delay past the teardown's
    /// ceiling, which would fail any other test's teardown that the
    /// probe happened to serve.
    async fn register_for(delay: &str, bin: &std::path::Path) -> Self {
        Self::register_script(&format!(
            "if pgrep -g \"$1\" -f -- {bin} >/dev/null; then\n\
             ( sleep {delay}; kill -s KILL -- -\"$1\" ) >/dev/null 2>&1 &\n\
             else kill -s KILL -- -\"$1\"; fi\nexit 0",
            // `pgrep -f` takes a regular expression: the directory's
            // name is matched as written, whatever it holds.
            bin = crate::stub_file::sh_quote(crate::stub_file::ere_literal(bin))
        ))
        .await
    }

    async fn register_script(script: &str) -> Self {
        let scope = crate::spawn::TREE_KILL_PROBE_SCOPE.lock().await;
        let dir = tempfile::tempdir().expect("probe dir");
        stage_tool(dir.path(), "slow-kill", script);
        *crate::spawn::TREE_KILL_PROBE.lock().expect("probe lock") =
            Some(dir.path().join("slow-kill"));
        Self {
            _scope: scope,
            _dir: dir,
        }
    }
}

#[cfg(unix)]
impl Drop for SlowTreeKill {
    fn drop(&mut self) {
        *crate::spawn::TREE_KILL_PROBE.lock().expect("probe lock") = None;
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_respawn_at_the_other_pace_waits_for_the_old_tree_to_exit() {
    // The respawn resumes from the fragments and resume state the
    // run it replaces left behind, at the same path. Asking for the
    // old tree's death is not its death: a replacement started on the
    // request has two yt-dlps writing one `.part` and one `.ytdl`
    // until the old one is gone. The replacement starts only once the
    // old tree has exited.
    let _slow = SlowTreeKill::register("0.4").await;
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    let go = dest.path().join("go");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "for p in $(cut -d' ' -f1 {log} 2>/dev/null); do case \"$p\" in *[!0-9]*) ;; *) kill -s 0 -- -\"$p\" 2>/dev/null && printf '%s\\n' \"overlap $p\" >> {log};; esac; done\n\
             sleep 3 >/dev/null 2>&1 &\n\
             printf '%s\\n' \"$$ $*\" >> {log}\nwhile [ ! -f {go} ]; do sleep 0.05; done\n{write}\nprintf '%s\\n' \"done $$\" >> {log}\nexit 0",
            log = crate::stub_file::sh_quote(&log),
            go = crate::stub_file::sh_quote(&go),
            write = writes_its_output("video")),
    );
    let live = std::sync::atomic::AtomicBool::new(false);
    let is_live = || live.load(std::sync::atomic::Ordering::Relaxed);
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    );
    let source = StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let path_env = bin.path().display().to_string();
    let mut on_line = |_l: &str| {};
    let transfer = spawn_download_tool_paced(
        &source,
        dest.path(),
        "Show Episode 5",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut on_line,
        &pacing,
    );
    let spawns = |l: &[String]| {
        l.iter()
            .filter(|l| !l.starts_with("done") && !l.starts_with("overlap"))
            .count()
    };
    let drive = async {
        until_log(&log, "the first spawn", |l| spawns(l) == 1).await;
        live.store(true, std::sync::atomic::Ordering::Relaxed);
        until_log(&log, "the paced respawn", |l| spawns(l) == 2).await;
        std::fs::write(&go, b"").expect("go");
    };
    let (got, ()) = tokio::join!(transfer, drive);
    assert_eq!(
        got.expect("the resumed transfer completes"),
        Transferred::Episode
    );
    let calls = std::fs::read_to_string(&log).expect("the tool ran");
    assert!(
        !calls.contains("overlap"),
        "the respawn started while the run it replaces was still alive: {calls}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn the_ffmpeg_retry_waits_for_the_condemned_ytdlp_to_exit() {
    // A run condemned by its own report is taken down and the retry
    // goes to ffmpeg. Until the old tree has exited it is still a
    // connection to the host and a writer in the destination, so the
    // fallback starts only once it is gone.
    let _slow = SlowTreeKill::register("0.4").await;
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let pidf = bin.path().join("ytdlp.pid");
    let seen = bin.path().join("overlap");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "sleep 30 &\necho $! > {pidf}\n\
             echo 'WARNING: out: Possible MPEG-TS in MP4 container or malformed AAC timestamps. Install ffmpeg to fix this automatically' >&2\n\
             wait",
            pidf = crate::stub_file::sh_quote(&pidf)
        ),
    );
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "kill -0 \"$(cat {pidf})\" 2>/dev/null && echo overlap > {seen}\n\
             last=\"\"\nfor a in \"$@\"; do last=\"$a\"; done\nprintf 'GOODMP4' > \"$last\"\nexit 0",
            pidf = crate::stub_file::sh_quote(&pidf),
            seen = crate::stub_file::sh_quote(&seen)
        ),
    );
    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 6",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |_l: &str| {},
    )
    .await;
    assert_eq!(got.expect("the retry publishes"), Transferred::Episode);
    assert!(
        !seen.exists(),
        "ffmpeg started while the condemned yt-dlp was still alive"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_cancelled_download_leaves_nothing_its_dying_tool_wrote() {
    // Cancel drops the transfer: the tool's tree is taken down and the
    // scratch files are swept. A sweep that runs between the kill and
    // the exit misses whatever the tool writes in that moment, and
    // nothing will ever know to remove it. The sweep comes after the
    // exit.
    let _slow = SlowTreeKill::register("0.4").await;
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let started = bin.path().join("started");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "out=\"\"\nprev=\"\"\nfor a in \"$@\"; do if [ \"$prev\" = \"-o\" ]; then a=$(printf '%s' \"$a\" | sed 's/%%/%/g'); out=\"$a\"; fi; prev=\"$a\"; done\n\
             touch {started}\n\
             ( while :; do printf x >> \"$out.part\"; sleep 0.02; done ) &\nwait",
            started = crate::stub_file::sh_quote(&started)
        ),
    );
    let path_env = bin.path().display().to_string();
    let dest_dir = dest.path().to_path_buf();
    let task = tokio::spawn(async move {
        let _ = spawn_download_tool(
            &StreamSource {
                master_url: "https://cdn.example/x/master.m3u8".into(),
                referer: None,
                subtitles: Vec::new(),
                separate_audio: false,
            },
            &dest_dir,
            "Show Episode 7",
            None,
            &path_env,
            std::time::Duration::from_secs(60),
            &mut |_l: &str| {},
        )
        .await;
    });
    let mut waited_ms = 0u32;
    while !started.exists() {
        assert!(waited_ms < 5_000, "the tool never started");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        waited_ms += 20;
    }
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    task.abort();
    let _ = task.await;
    // Past the slow kill: whatever the tool could write, it has.
    tokio::time::sleep(std::time::Duration::from_millis(700)).await;
    let left: Vec<_> = std::fs::read_dir(dest.path())
        .expect("dest")
        .filter_map(|e| e.ok().map(|e| e.file_name()))
        .filter(|n| n != ".ani-gui-locks")
        .collect();
    assert!(left.is_empty(), "the cancelled run left {left:?} behind");
}

#[cfg(unix)]
#[tokio::test]
async fn a_tree_that_outlives_its_teardown_gets_no_retry_beside_it() {
    // The wait for a taken-down tree is bounded. A tree still running
    // past it is still a writer in the destination and a connection
    // to the host, so the download ends there: no ffmpeg retry is
    // started beside it, as none would be beside a tree still alive
    // for any other reason.
    let bin = tempfile::tempdir().expect("bin");
    let _slow = SlowTreeKill::register_for("3", bin.path()).await;
    let dest = tempfile::tempdir().expect("dest");
    let ran = bin.path().join("ffmpeg-ran");
    stage_tool(
        bin.path(),
        "yt-dlp",
        "sleep 30 >/dev/null 2>&1 &\n\
         echo 'WARNING: out: Possible MPEG-TS in MP4 container or malformed AAC timestamps. Install ffmpeg to fix this automatically' >&2\n\
         wait",
    );
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "touch {ran}\nlast=\"\"\nfor a in \"$@\"; do last=\"$a\"; done\nprintf 'GOODMP4' > \"$last\"\nexit 0",
            ran = crate::stub_file::sh_quote(&ran)
        ),
    );
    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 8",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |_l: &str| {},
    )
    .await;
    assert!(got.is_err(), "the download ends: {got:?}");
    // The tool would not go away: the dock says so, and does not blame
    // the download folder, which did nothing wrong.
    assert_eq!(
        got.as_ref().err().map(AniError::key),
        Some("error.download.tool_lost"),
        "{got:?}"
    );
    assert!(
        !ran.exists(),
        "ffmpeg was started beside a tree that had not exited"
    );
}

/// Stage, as `name` in `bin`, a tool that marks its start with its pid
/// and then runs on far past any deadline a case sets, so the deadline
/// is what ends its run. Returns the mark's path.
#[cfg(unix)]
fn stage_a_tool_that_runs_on(bin: &std::path::Path, name: &str) -> std::path::PathBuf {
    let started = bin.join(format!("{name}-started"));
    stage_tool(
        bin,
        name,
        &format!(
            "echo $$ > {started}\nsleep 30 >/dev/null 2>&1 &\nwait",
            started = crate::stub_file::sh_quote(&started)
        ),
    );
    started
}

/// Resolves once the tool staged as `name` in `bin` has marked its
/// start in `started` ([`written`], which also sees a busy spawn of it
/// past its retry). The watch on its spawn opens at the call, before
/// the run that spawns it is first polled: a retry noted before the
/// watch opened is one it never sees.
#[cfg(unix)]
fn tool_started(
    bin: &std::path::Path,
    name: &str,
    started: &std::path::Path,
) -> impl std::future::Future<Output = ()> {
    let busy = crate::held::queue(bin.join(name).display().to_string());
    written(started.to_path_buf(), busy)
}

/// `run`, with tokio's clock given back at `deadline` and paused again
/// once `run` has ended. For a run on a paused clock
/// ([`crate::held::frozen_until`]) that tears a tool's tree down at
/// `deadline`: a teardown's ceiling is on the wall clock and its waits
/// between looks are on tokio's, which paused ends each of them at
/// once, so a teardown that waits its ceiling out would spin through
/// it. From the deadline on the teardown is timed as the app times it.
/// Paused again at the end because `frozen_until`, which paused the
/// clock, is what resumes it.
#[cfg(unix)]
async fn on_the_real_clock_from<T>(
    deadline: tokio::time::Instant,
    run: impl std::future::Future<Output = T>,
) -> T {
    let give_back = async {
        tokio::time::sleep_until(deadline).await;
        tokio::time::resume();
    };
    let (out, ()) = tokio::join!(run, give_back);
    tokio::time::pause();
    out
}

/// A whole download whose transfer deadline passes while a tool staged
/// in `bin` runs. The clock stands still until `started` resolves — the
/// tool the deadline is to cut has marked its start — and from then on
/// moves only to the next timer ([`crate::held::frozen_until`]), so the
/// deadline cannot pass before the tool runs and passes at once after,
/// however slow the machine. A download whose tool never started does
/// not answer for one that did: the wait for the mark gives up and
/// fails the case ([`written`]). The download's deadline is the moment
/// of the call plus its timeout, which the frozen clock makes the same
/// moment the clock is given back at. What the download then ends as
/// is up to the tool's tree, which the case decides.
#[cfg(unix)]
async fn a_download_cut_at_its_deadline(
    bin: &std::path::Path,
    started: impl std::future::Future<Output = ()>,
) -> Result<Transferred> {
    let dest = tempfile::tempdir().expect("dest");
    let run = async {
        let timeout = std::time::Duration::from_secs(10);
        on_the_real_clock_from(
            tokio::time::Instant::now() + timeout,
            spawn_download_tool(
                &StreamSource {
                    master_url: "https://cdn.example/x/master.m3u8".into(),
                    referer: None,
                    subtitles: Vec::new(),
                    separate_audio: false,
                },
                dest.path(),
                "Show Episode 9",
                None,
                &bin.display().to_string(),
                timeout,
                &mut |_l: &str| {},
            ),
        )
        .await
    };
    crate::held::frozen_until(run, started).await.out
}

/// The deadline and a tool that will not go away, both at once, from
/// end to end: the download's error is the lost tool's, "the downloader
/// stopped responding", not the transfer's timeout. The order between
/// the two is decided in `tool_end::run_end`, whose own cases hold it
/// on every platform; this holds that a real run is wired to it — a
/// tree that really outlives its teardown, at a deadline that really
/// passed, reaches the dock as that key. This is yt-dlp's run, and
/// [`a_fallback_past_the_deadline_that_will_not_go_away_says_the_tool_was_lost`]
/// is ffmpeg's, which reaches the dock by a mapping of its own.
///
/// Unix only, for the harness: the shell stub and the probe that makes
/// a kill land late exist only there.
#[cfg(unix)]
#[tokio::test]
async fn a_download_past_its_deadline_whose_tool_will_not_go_away_says_the_tool_was_lost() {
    let bin = tempfile::tempdir().expect("bin");
    let _slow = SlowTreeKill::register_for("3", bin.path()).await;
    let started = stage_a_tool_that_runs_on(bin.path(), "yt-dlp");
    let got =
        a_download_cut_at_its_deadline(bin.path(), tool_started(bin.path(), "yt-dlp", &started))
            .await;
    let key = got.as_ref().err().map(AniError::key);
    assert_ne!(
        key,
        Some("error.download.transfer_timeout"),
        "the deadline passed and the tool would not go away: the dock says the tool was lost, \
         not that the transfer timed out"
    );
    assert_eq!(key, Some("error.download.tool_lost"), "{got:?}");
}

/// Its sibling: the same download, past the same deadline, whose tool
/// goes away when it is killed says the transfer timed out.
#[cfg(unix)]
#[tokio::test]
async fn a_download_past_its_deadline_whose_tool_goes_away_says_the_transfer_timed_out() {
    // The tree must die when it is asked to: no other case's probe may
    // make the kill land late meanwhile.
    let _probe_scope = crate::spawn::TREE_KILL_PROBE_SCOPE.lock().await;
    let bin = tempfile::tempdir().expect("bin");
    let started = stage_a_tool_that_runs_on(bin.path(), "yt-dlp");
    let got =
        a_download_cut_at_its_deadline(bin.path(), tool_started(bin.path(), "yt-dlp", &started))
            .await;
    assert_eq!(
        got.as_ref().err().map(AniError::key),
        Some("error.download.transfer_timeout"),
        "a tool cut at the deadline that went away is the transfer's timeout: {got:?}"
    );
    let pid = std::fs::read_to_string(&started).expect("the tool's pid");
    until_gone(pid.trim(), "the tool cut at its deadline").await;
}

/// The ffmpeg fallback's run, which reaches the dock by a mapping of
/// its own: past the deadline with a tree that will not go away it
/// says the tool was lost too. Like yt-dlp's case it holds the wiring
/// of a real run, on Unix for its harness; the order is
/// `tool_end::run_end`'s, held there on every platform. Its sibling is
/// [`the_ffmpeg_fallback_shares_the_transfer_deadline`], whose
/// fallback is cut at the deadline, goes away, and is the transfer's
/// timeout.
#[cfg(unix)]
#[tokio::test]
async fn a_fallback_past_the_deadline_that_will_not_go_away_says_the_tool_was_lost() {
    let bin = tempfile::tempdir().expect("bin");
    let _slow = SlowTreeKill::register_for("3", bin.path()).await;
    // yt-dlp fails at once, so the tool the deadline cuts is ffmpeg.
    let ytdlp_started = bin.path().join("yt-dlp-started");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "echo $$ > {started}\necho boom >&2\nexit 1",
            started = crate::stub_file::sh_quote(&ytdlp_started)
        ),
    );
    let started = stage_a_tool_that_runs_on(bin.path(), "ffmpeg");
    let (ytdlp_running, ffmpeg_running) = (
        tool_started(bin.path(), "yt-dlp", &ytdlp_started),
        tool_started(bin.path(), "ffmpeg", &started),
    );
    let fallback_started = async {
        ytdlp_running.await;
        // A run reads its tool's output from its first speed tick on,
        // a timer, which does not fire while the clock stands still:
        // yt-dlp's run would never see it fail. The clock is moved on
        // past the tick — two milliseconds, since tokio rounds a timer
        // up to the next one and the clock may sit between two.
        tokio::time::advance(std::time::Duration::from_millis(2)).await;
        ffmpeg_running.await;
    };
    let got = a_download_cut_at_its_deadline(bin.path(), fallback_started).await;
    let key = got.as_ref().err().map(AniError::key);
    assert_ne!(
        key,
        Some("error.download.transfer_timeout"),
        "the deadline passed and the fallback would not go away: the dock says the tool was \
         lost, not that the transfer timed out"
    );
    assert_eq!(key, Some("error.download.tool_lost"), "{got:?}");
}

#[cfg(unix)]
#[tokio::test]
async fn a_failed_tools_helpers_are_gone_before_the_retry_starts() {
    // yt-dlp can fail with a helper of its own still running — the
    // ffmpeg it spawned for a merge, outliving a crash. The tool's
    // exit is not its tree's: the retry starts only once the rest of
    // the group is gone too.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let pidf = bin.path().join("helper.pid");
    let seen = bin.path().join("overlap");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "sleep 30 >/dev/null 2>&1 &\necho $! > {pidf}\nexit 1",
            pidf = crate::stub_file::sh_quote(&pidf)
        ),
    );
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "kill -0 \"$(cat {pidf})\" 2>/dev/null && echo overlap > {seen}\n\
             last=\"\"\nfor a in \"$@\"; do last=\"$a\"; done\nprintf 'GOODMP4' > \"$last\"\nexit 0",
            pidf = crate::stub_file::sh_quote(&pidf),
            seen = crate::stub_file::sh_quote(&seen)
        ),
    );
    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 9",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |_l: &str| {},
    )
    .await;
    let helper = std::fs::read_to_string(&pidf).unwrap_or_default();
    let _ = std::process::Command::new("kill")
        .args(["-9", helper.trim()])
        .status();
    assert_eq!(got.expect("the retry publishes"), Transferred::Episode);
    assert!(
        !seen.exists(),
        "ffmpeg started while the failed yt-dlp's helper was still running"
    );
}

/// Two transfers over one stub, told apart in the log by the
/// destination each spawn's output path sits in.
#[cfg(unix)]
fn spawn_into<'a>(lines: &'a [String], dest: &std::path::Path) -> Option<&'a String> {
    // A yt-dlp given its whole output path names `dest` in its -o, read
    // as yt-dlp reads it: every `%%` a single `%`. One run in the folder
    // it writes to names it in the folder the stub logs, which the shell
    // reads with every link resolved.
    let named = format!("-o {}/", dest.display());
    let real = dest.canonicalize().unwrap_or_else(|_| dest.to_path_buf());
    let ran_in = format!("@ {}/", real.display());
    lines.iter().find(|l| {
        let l = l.replace("%%", "%");
        !l.starts_with("done") && (l.contains(&named) || l.contains(&ran_in))
    })
}

#[cfg(unix)]
#[tokio::test]
async fn paced_downloads_take_the_lane_one_at_a_time() {
    // Two episodes downloading while one plays: each yt-dlp on its
    // own would keep one fragment in flight, and two beside the
    // player is the load that lost its segment request. The paced
    // lane is one per app — the second download's yt-dlp does not
    // spawn until the first's has finished.
    let bin = tempfile::tempdir().expect("bin");
    let dest_a = tempfile::tempdir().expect("dest a");
    let dest_b = tempfile::tempdir().expect("dest b");
    let log = bin.path().join("calls.log");
    let go = bin.path().join("go");
    stage_waiting_ytdlp(bin.path(), &log, &go);
    let live = std::sync::atomic::AtomicBool::new(true);
    let is_live = || live.load(std::sync::atomic::Ordering::Relaxed);
    let lane = tokio::sync::Semaphore::new(1);
    // Behind the lane, not merely not there yet: a download that has
    // not reached the lane has not spawned either, and proves nothing.
    let queue = crate::held::queue(crate::held::lock_key(&lane));
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    );
    let source = StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let path_env = bin.path().display().to_string();
    let mut lines_a = Vec::new();
    let mut lines_b = Vec::new();
    let mut on_line_a = |l: &str| lines_a.push(l.to_string());
    let mut on_line_b = |l: &str| lines_b.push(l.to_string());
    let first = spawn_download_tool_paced(
        &source,
        dest_a.path(),
        "Show Episode 6",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut on_line_a,
        &pacing,
    );
    let second = spawn_download_tool_paced(
        &source,
        dest_b.path(),
        "Show Episode 7",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut on_line_b,
        &pacing,
    );
    let drive = async {
        let one = until_log(&log, "the first spawn", |l| l.len() == 1).await;
        assert_eq!(concurrency_of(&one[0]), Some("1"), "paced: {one:?}");
        queued_behind_the_lane(&queue, &log).await;
        let still = std::fs::read_to_string(&log).expect("log");
        assert_eq!(
            still.lines().count(),
            1,
            "the second download waits for the lane: {still}"
        );
        std::fs::write(&go, b"").expect("go");
    };
    let (a, b, ()) = tokio::join!(first, second, drive);
    assert_eq!(
        a.expect("the first transfer completes"),
        Transferred::Episode
    );
    assert_eq!(
        b.expect("the second transfer completes"),
        Transferred::Episode
    );
    let calls: Vec<String> = std::fs::read_to_string(&log)
        .expect("log")
        .lines()
        .map(str::to_string)
        .collect();
    assert_eq!(calls.len(), 4, "two spawns, two exits: {calls:?}");
    assert!(
        calls[1].starts_with("done"),
        "the first run finished before the second spawned: {calls:?}"
    );
    assert_eq!(
        concurrency_of(&calls[2]),
        Some("1"),
        "the second is paced too: {calls:?}"
    );
    assert!(dest_a.path().join("Show Episode 6.mp4").exists());
    assert!(dest_b.path().join("Show Episode 7.mp4").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_download_waiting_for_the_lane_runs_free_once_playback_stops() {
    // The second download is queued behind the first's paced run
    // when playback stops. Nothing is left to yield to, so it spawns
    // at full speed without waiting for the lane.
    let bin = tempfile::tempdir().expect("bin");
    let dest_a = tempfile::tempdir().expect("dest a");
    let dest_b = tempfile::tempdir().expect("dest b");
    let log = bin.path().join("calls.log");
    let go = bin.path().join("go");
    stage_waiting_ytdlp(bin.path(), &log, &go);
    let live = std::sync::atomic::AtomicBool::new(true);
    let is_live = || live.load(std::sync::atomic::Ordering::Relaxed);
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    );
    let source = StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let path_env = bin.path().display().to_string();
    let mut lines_a = Vec::new();
    let mut lines_b = Vec::new();
    let mut on_line_a = |l: &str| lines_a.push(l.to_string());
    let mut on_line_b = |l: &str| lines_b.push(l.to_string());
    let first = spawn_download_tool_paced(
        &source,
        dest_a.path(),
        "Show Episode 8",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut on_line_a,
        &pacing,
    );
    let second = spawn_download_tool_paced(
        &source,
        dest_b.path(),
        "Show Episode 9",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut on_line_b,
        &pacing,
    );
    let drive = async {
        // Whichever download took the lane first is running; the
        // other is the one queued behind it.
        let first = until_log(&log, "the first spawn", |l| l.len() == 1).await;
        let queued_dest = if spawn_into(&first, dest_a.path()).is_some() {
            dest_b.path()
        } else {
            dest_a.path()
        };
        live.store(false, std::sync::atomic::Ordering::Relaxed);
        let lines = until_log(&log, "the queued download spawning", |l| {
            spawn_into(l, queued_dest).is_some()
        })
        .await;
        let queued = spawn_into(&lines, queued_dest).expect("its spawn");
        assert_eq!(concurrency_of(queued), Some("16"), "free: {lines:?}");
        assert!(
            !lines.iter().any(|l| l.starts_with("done")),
            "it spawned while the first was still running: {lines:?}"
        );
        std::fs::write(&go, b"").expect("go");
    };
    let (a, b, ()) = tokio::join!(first, second, drive);
    assert_eq!(
        a.expect("the first transfer completes"),
        Transferred::Episode
    );
    assert_eq!(
        b.expect("the second transfer completes"),
        Transferred::Episode
    );
}

/// An ffmpeg stub that logs its pid and arguments, waits for `go`,
/// then writes its output — ffmpeg's is its last argument — and logs
/// that it finished.
#[cfg(unix)]
fn stage_waiting_ffmpeg(bin: &std::path::Path, log: &std::path::Path, go: &std::path::Path) {
    stage_tool(
        bin,
        "ffmpeg",
        &format!(
            "printf '%s\\n' \"$$ $*\" >> {log}\nwhile [ ! -f {go} ]; do sleep 0.05; done\nfor a in \"$@\"; do last=\"$a\"; done\nprintf 'video' > \"$last\"\nprintf '%s\\n' \"done $$\" >> {log}\nexit 0",
            log = crate::stub_file::sh_quote(log),
            go = crate::stub_file::sh_quote(go)),
    );
}

#[cfg(unix)]
#[tokio::test]
async fn ffmpeg_fallbacks_take_the_paced_lane_one_at_a_time() {
    // No yt-dlp on this install: the transfer is ffmpeg's alone. One
    // connection is the paced allowance itself, and the allowance is
    // one beside the player for the whole app — so while playback is
    // live the second fallback waits for the first's ffmpeg to finish
    // before it spawns its own.
    let bin = tempfile::tempdir().expect("bin");
    let dest_a = tempfile::tempdir().expect("dest a");
    let dest_b = tempfile::tempdir().expect("dest b");
    let log = bin.path().join("calls.log");
    let go = bin.path().join("go");
    stage_waiting_ffmpeg(bin.path(), &log, &go);
    let live = std::sync::atomic::AtomicBool::new(true);
    let is_live = || live.load(std::sync::atomic::Ordering::Relaxed);
    let lane = tokio::sync::Semaphore::new(1);
    // Behind the lane, not merely not there yet: a download that has
    // not reached the lane has not spawned either, and proves nothing.
    let queue = crate::held::queue(crate::held::lock_key(&lane));
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    );
    let source = StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let path_env = bin.path().display().to_string();
    let mut lines_a = Vec::new();
    let mut lines_b = Vec::new();
    let mut on_line_a = |l: &str| lines_a.push(l.to_string());
    let mut on_line_b = |l: &str| lines_b.push(l.to_string());
    let first = spawn_download_tool_paced(
        &source,
        dest_a.path(),
        "Show Episode 10",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut on_line_a,
        &pacing,
    );
    let second = spawn_download_tool_paced(
        &source,
        dest_b.path(),
        "Show Episode 11",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut on_line_b,
        &pacing,
    );
    let drive = async {
        until_log(&log, "the first ffmpeg", |l| l.len() == 1).await;
        queued_behind_the_lane(&queue, &log).await;
        let still = std::fs::read_to_string(&log).expect("log");
        assert_eq!(
            still.lines().count(),
            1,
            "the second fallback waits for the lane: {still}"
        );
        std::fs::write(&go, b"").expect("go");
    };
    let (a, b, ()) = tokio::join!(first, second, drive);
    assert_eq!(
        a.expect("the first transfer completes"),
        Transferred::Episode
    );
    assert_eq!(
        b.expect("the second transfer completes"),
        Transferred::Episode
    );
    let calls: Vec<String> = std::fs::read_to_string(&log)
        .expect("log")
        .lines()
        .map(str::to_string)
        .collect();
    assert_eq!(calls.len(), 4, "two runs, two exits: {calls:?}");
    assert!(
        calls[1].starts_with("done"),
        "the first run finished before the second spawned: {calls:?}"
    );
    assert!(dest_a.path().join("Show Episode 10.mp4").exists());
    assert!(dest_b.path().join("Show Episode 11.mp4").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn an_ffmpeg_fallback_started_while_idle_holds_the_lane_when_playback_starts() {
    // The live-start variant of the idle case: ffmpeg started with
    // nothing playing, the user starts an episode, and a second
    // download begins during playback. The fallback keeps running —
    // it cannot resume, and one connection is the allowance — and it
    // holds the lane from its start, so the second download waits for
    // it whether it begins during playback, as here, or before.
    let bin = tempfile::tempdir().expect("bin");
    let dest_a = tempfile::tempdir().expect("dest a");
    let dest_b = tempfile::tempdir().expect("dest b");
    let log = bin.path().join("calls.log");
    let go = bin.path().join("go");
    stage_waiting_ffmpeg(bin.path(), &log, &go);
    let live = std::sync::atomic::AtomicBool::new(false);
    let is_live = || live.load(std::sync::atomic::Ordering::Relaxed);
    let lane = tokio::sync::Semaphore::new(1);
    // Behind the lane, not merely not there yet: a download that has
    // not reached the lane has not spawned either, and proves nothing.
    let queue = crate::held::queue(crate::held::lock_key(&lane));
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    );
    let source = StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let path_env = bin.path().display().to_string();
    let mut lines_a = Vec::new();
    let mut lines_b = Vec::new();
    let mut on_line_a = |l: &str| lines_a.push(l.to_string());
    let mut on_line_b = |l: &str| lines_b.push(l.to_string());
    let first = spawn_download_tool_paced(
        &source,
        dest_a.path(),
        "Show Episode 12",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut on_line_a,
        &pacing,
    );
    let drive = async {
        until_log(&log, "the free ffmpeg", |l| l.len() == 1).await;
        live.store(true, std::sync::atomic::Ordering::Relaxed);
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        let second = spawn_download_tool_paced(
            &source,
            dest_b.path(),
            "Show Episode 13",
            None,
            &path_env,
            std::time::Duration::from_secs(10),
            &mut on_line_b,
            &pacing,
        );
        let release = async {
            queued_behind_the_lane(&queue, &log).await;
            let still = std::fs::read_to_string(&log).expect("log");
            assert_eq!(
                still.lines().count(),
                1,
                "the second download waits behind the running fallback: {still}"
            );
            std::fs::write(&go, b"").expect("go");
        };
        let (b, ()) = tokio::join!(second, release);
        assert_eq!(
            b.expect("the second transfer completes"),
            Transferred::Episode
        );
    };
    let (a, ()) = tokio::join!(first, drive);
    assert_eq!(
        a.expect("the first transfer completes"),
        Transferred::Episode
    );
    let calls: Vec<String> = std::fs::read_to_string(&log)
        .expect("log")
        .lines()
        .map(str::to_string)
        .collect();
    assert_eq!(calls.len(), 4, "two runs, two exits: {calls:?}");
    assert!(
        calls[1].starts_with("done"),
        "the fallback finished before the second spawned: {calls:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn ffmpeg_fallbacks_run_one_at_a_time_even_with_nothing_playing() {
    // Two fallbacks running free when an episode starts would be two
    // connections beside the player, and neither can change its rate
    // mid-run or be taken down and resumed. So a fallback holds the
    // lane from its start whether or not anything plays: fallbacks
    // run one
    // after the other, and whichever is running when playback starts
    // is already the one connection the allowance grants.
    let bin = tempfile::tempdir().expect("bin");
    let dest_a = tempfile::tempdir().expect("dest a");
    let dest_b = tempfile::tempdir().expect("dest b");
    let log = bin.path().join("calls.log");
    let go = bin.path().join("go");
    stage_waiting_ffmpeg(bin.path(), &log, &go);
    let live = std::sync::atomic::AtomicBool::new(false);
    let is_live = || live.load(std::sync::atomic::Ordering::Relaxed);
    let lane = tokio::sync::Semaphore::new(1);
    // Behind the lane, not merely not there yet: a download that has
    // not reached the lane has not spawned either, and proves nothing.
    let queue = crate::held::queue(crate::held::lock_key(&lane));
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    );
    let source = StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let path_env = bin.path().display().to_string();
    let mut lines_a = Vec::new();
    let mut lines_b = Vec::new();
    let mut on_line_a = |l: &str| lines_a.push(l.to_string());
    let mut on_line_b = |l: &str| lines_b.push(l.to_string());
    let first = spawn_download_tool_paced(
        &source,
        dest_a.path(),
        "Show Episode 14",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut on_line_a,
        &pacing,
    );
    let second = spawn_download_tool_paced(
        &source,
        dest_b.path(),
        "Show Episode 15",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut on_line_b,
        &pacing,
    );
    let drive = async {
        until_log(&log, "the first ffmpeg", |l| l.len() == 1).await;
        queued_behind_the_lane(&queue, &log).await;
        let still = std::fs::read_to_string(&log).expect("log");
        assert_eq!(
            still.lines().count(),
            1,
            "the second fallback waits for the first: {still}"
        );
        std::fs::write(&go, b"").expect("go");
    };
    let (a, b, ()) = tokio::join!(first, second, drive);
    assert_eq!(
        a.expect("the first transfer completes"),
        Transferred::Episode
    );
    assert_eq!(
        b.expect("the second transfer completes"),
        Transferred::Episode
    );
    let calls: Vec<String> = std::fs::read_to_string(&log)
        .expect("log")
        .lines()
        .map(str::to_string)
        .collect();
    assert_eq!(calls.len(), 4, "two runs, two exits: {calls:?}");
    assert!(
        calls[1].starts_with("done"),
        "the first run finished before the second spawned: {calls:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_paced_download_also_limits_its_byte_rate() {
    // The host counts requests per address. One fragment at a time
    // still asks for one as fast as the host answers, which with
    // small segments is several a second — so the paced run also
    // limits its byte rate, which spaces its requests out, and the
    // free run does neither.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = bin.path().join("calls.log");
    let go = bin.path().join("go");
    std::fs::write(&go, b"").expect("go");
    stage_waiting_ytdlp(bin.path(), &log, &go);
    let source = StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let path_env = bin.path().display().to_string();
    for (live, stem) in [(true, "Show Episode 16"), (false, "Show Episode 17")] {
        let flag = std::sync::atomic::AtomicBool::new(live);
        let is_live = || flag.load(std::sync::atomic::Ordering::Relaxed);
        let lane = tokio::sync::Semaphore::new(1);
        let pacing = crate::commands::download_pacing::Pacing::new(
            &is_live,
            std::time::Duration::from_millis(50),
            &lane,
        );
        let mut lines = Vec::new();
        let mut on_line = |l: &str| lines.push(l.to_string());
        spawn_download_tool_paced(
            &source,
            dest.path(),
            stem,
            None,
            &path_env,
            std::time::Duration::from_secs(10),
            &mut on_line,
            &pacing,
        )
        .await
        .expect("the transfer completes");
    }
    let calls = std::fs::read_to_string(&log).expect("the tool ran");
    let spawns: Vec<&str> = calls.lines().filter(|l| !l.starts_with("done")).collect();
    assert_eq!(spawns.len(), 2, "one spawn each: {calls}");
    assert_eq!(
        rate_limit_of(spawns[0]),
        Some(crate::commands::download_pacing::PACED_RATE_LIMIT),
        "paced: the byte rate is limited: {calls}"
    );
    assert_eq!(
        rate_limit_of(spawns[1]),
        None,
        "free: no byte-rate limit: {calls}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_download_waiting_for_the_lane_during_playback_outlives_its_ceiling() {
    // The transfer's ceiling guards a hung tool. Waiting for the lane
    // while playback is live is the same kind of time as a paced run —
    // it lasts as long as playback does and ends the moment playback
    // stops — so the ceiling does not run against it either: a
    // download queued behind another's paced run past its own deadline
    // still runs once the lane opens.
    let bin = tempfile::tempdir().expect("bin");
    let dest_a = tempfile::tempdir().expect("dest a");
    let dest_b = tempfile::tempdir().expect("dest b");
    let log = bin.path().join("calls.log");
    let go = bin.path().join("go");
    stage_waiting_ytdlp(bin.path(), &log, &go);
    let live = std::sync::atomic::AtomicBool::new(true);
    let is_live = || live.load(std::sync::atomic::Ordering::Relaxed);
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    );
    let source = StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let path_env = bin.path().display().to_string();
    let mut lines_a = Vec::new();
    let mut lines_b = Vec::new();
    let mut on_line_a = |l: &str| lines_a.push(l.to_string());
    let mut on_line_b = |l: &str| lines_b.push(l.to_string());
    let first = spawn_download_tool_paced(
        &source,
        dest_a.path(),
        "Show Episode 18",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut on_line_a,
        &pacing,
    );
    let drive = async {
        until_log(&log, "the first spawn", |l| l.len() == 1).await;
        let second = spawn_download_tool_paced(
            &source,
            dest_b.path(),
            "Show Episode 19",
            None,
            &path_env,
            std::time::Duration::from_millis(400),
            &mut on_line_b,
            &pacing,
        );
        let release = async {
            tokio::time::sleep(std::time::Duration::from_millis(700)).await;
            std::fs::write(&go, b"").expect("go");
        };
        let (b, ()) = tokio::join!(second, release);
        assert_eq!(
            b.expect("the queued download completes once the lane opens"),
            Transferred::Episode
        );
    };
    let (a, ()) = tokio::join!(first, drive);
    assert_eq!(
        a.expect("the first transfer completes"),
        Transferred::Episode
    );
}

#[cfg(unix)]
#[tokio::test]
async fn an_ffmpeg_fallback_waiting_for_the_lane_fails_at_its_deadline() {
    // The same ceiling for the fallback: one ffmpeg holds the lane
    // for as long as it runs, and a second whose deadline passes while
    // it waits fails there.
    let bin = tempfile::tempdir().expect("bin");
    let dest_a = tempfile::tempdir().expect("dest a");
    let dest_b = tempfile::tempdir().expect("dest b");
    let log = bin.path().join("calls.log");
    let go = bin.path().join("go");
    stage_waiting_ffmpeg(bin.path(), &log, &go);
    let live = std::sync::atomic::AtomicBool::new(false);
    let is_live = || live.load(std::sync::atomic::Ordering::Relaxed);
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    );
    let source = StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let path_env = bin.path().display().to_string();
    let mut lines_a = Vec::new();
    let mut lines_b = Vec::new();
    let mut on_line_a = |l: &str| lines_a.push(l.to_string());
    let mut on_line_b = |l: &str| lines_b.push(l.to_string());
    let first = spawn_download_tool_paced(
        &source,
        dest_a.path(),
        "Show Episode 20",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut on_line_a,
        &pacing,
    );
    let drive = async {
        until_log(&log, "the first ffmpeg", |l| l.len() == 1).await;
        let started = tokio::time::Instant::now();
        let second = spawn_download_tool_paced(
            &source,
            dest_b.path(),
            "Show Episode 21",
            None,
            &path_env,
            std::time::Duration::from_millis(400),
            &mut on_line_b,
            &pacing,
        )
        .await;
        assert!(
            matches!(second, Err(ref e) if e.key() == "error.download.transfer_timeout"),
            "the queued fallback fails at its own deadline: {second:?}"
        );
        assert!(started.elapsed() < std::time::Duration::from_secs(3));
        std::fs::write(&go, b"").expect("go");
    };
    let (a, ()) = tokio::join!(first, drive);
    assert_eq!(
        a.expect("the first transfer completes"),
        Transferred::Episode
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_paced_run_outlives_the_transfers_ceiling() {
    // The transfer's ceiling guards a hung tool. A paced run is slow
    // by design — one fragment at a limited rate for as long as the
    // user watches — and ends the moment playback stops, so the
    // ceiling does not apply to it: a transfer whose paced run takes
    // longer than the ceiling still completes.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = bin.path().join("calls.log");
    let go = bin.path().join("go");
    stage_waiting_ytdlp(bin.path(), &log, &go);
    let live = std::sync::atomic::AtomicBool::new(true);
    let is_live = || live.load(std::sync::atomic::Ordering::Relaxed);
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    );
    let source = StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let path_env = bin.path().display().to_string();
    let mut lines = Vec::new();
    let mut on_line = |l: &str| lines.push(l.to_string());
    let transfer = spawn_download_tool_paced(
        &source,
        dest.path(),
        "Show Episode 22",
        None,
        &path_env,
        std::time::Duration::from_millis(400),
        &mut on_line,
        &pacing,
    );
    let drive = async {
        until_log(&log, "the paced spawn", |l| l.len() == 1).await;
        tokio::time::sleep(std::time::Duration::from_millis(700)).await;
        std::fs::write(&go, b"").expect("go");
    };
    let (got, ()) = tokio::join!(transfer, drive);
    assert_eq!(
        got.expect("the paced transfer completes past the ceiling"),
        Transferred::Episode
    );
    assert!(dest.path().join("Show Episode 22.mp4").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_paced_download_runs_free_again_once_playback_stops() {
    // The player paused or the episode ended: after the window of
    // silence the download is taken down and started again at full
    // speed, resuming where it was.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    let go = dest.path().join("go");
    stage_waiting_ytdlp(bin.path(), &log, &go);
    let live = std::sync::atomic::AtomicBool::new(true);
    let is_live = || live.load(std::sync::atomic::Ordering::Relaxed);
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    );
    let mut lines = Vec::new();
    let source = StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    };
    let path_env = bin.path().display().to_string();
    let mut on_line = |l: &str| lines.push(l.to_string());
    let transfer = spawn_download_tool_paced(
        &source,
        dest.path(),
        "Show Episode 5",
        None,
        &path_env,
        std::time::Duration::from_secs(10),
        &mut on_line,
        &pacing,
    );
    let drive = async {
        let first = until_log(&log, "the first spawn", |l| l.len() == 1).await;
        assert_eq!(concurrency_of(&first[0]), Some("1"));
        live.store(false, std::sync::atomic::Ordering::Relaxed);
        let second = until_log(&log, "the full-speed respawn", |l| l.len() == 2).await;
        assert_eq!(concurrency_of(&second[1]), Some("16"));
        std::fs::write(&go, b"").expect("go");
    };
    let (got, ()) = tokio::join!(transfer, drive);
    assert_eq!(
        got.expect("the resumed transfer completes"),
        Transferred::Episode
    );
    assert!(dest.path().join("Show Episode 5.mp4").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn the_download_command_paces_on_the_proxys_record_of_playback() {
    // End to end: the proxy noted a media fetch moments ago, so the
    // command's transfer spawns through the relay, on the app's proxy,
    // with the relayed fragments in flight; with nothing noted it
    // spawns against the host at full speed.
    for (live, want) in [(true, "4"), (false, "16")] {
        let server = stub_range_show();
        let td = tempfile::tempdir().expect("td");
        let state = native_test_state(&td, &server);
        if live {
            state.sessions.note_media_fetch();
        }
        let bin = tempfile::tempdir().expect("bin");
        let dest = tempfile::tempdir().expect("dest");
        let log = dest.path().join("calls.log");
        stage_tool(
            bin.path(),
            "yt-dlp",
            &format!(
                "printf '%s\\n' \"$*\" >> {}\n{}\nexit 0",
                crate::stub_file::sh_quote(&log),
                writes_its_output("video")
            ),
        );
        let args: DownloadArgs = serde_json::from_value(serde_json::json!({
            "title": "Range Show",
            "episode": "1",
            "mode": "sub",
            "download_dir": dest.path().to_string_lossy(),
        }))
        .expect("args");
        download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {})
            .await
            .expect("the episode downloads");
        let calls = std::fs::read_to_string(&log).expect("the tool ran");
        let spawn = calls.lines().next().expect("one spawn");
        assert_eq!(concurrency_of(spawn), Some(want), "live={live}: {calls}");
        assert_eq!(
            spawn.contains(&format!("{}/s/", state.proxy_origin.base)),
            live,
            "through the relay exactly when live: {calls}"
        );
    }
}

/// The subtitle tracks a download stages beside its transfer reach
/// the host from the address the player fetches from, and the host
/// counts them with the player's requests: each is charged to the
/// host's budget.
#[tokio::test]
async fn sidecar_fetches_spend_the_hosts_budget() {
    use crate::proxy::host_budget::{host_key, HostBudget, SEGMENT_BURST};
    use crate::scraper::provider::SubtitleTrack;
    use wiremock::matchers::{method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    for lang in ["en", "es"] {
        Mock::given(method("GET"))
            .and(wm_path(format!("/subs/{lang}.vtt")))
            .respond_with(ResponseTemplate::new(200).set_body_string("WEBVTT\n\n"))
            .mount(&server)
            .await;
    }
    let dest = tempfile::tempdir().expect("dest");
    let tracks: Vec<_> = ["en", "es"]
        .into_iter()
        .map(|lang| SubtitleTrack {
            lang: lang.into(),
            label: lang.into(),
            default: lang == "en",
            url: format!("{}/subs/{lang}.vtt", server.uri()),
        })
        .collect();
    // The two tracks take their tokens a moment apart, and the app's
    // refill would top the second up by that moment: a budget that
    // does not refill counts the fetches alone.
    let budget = HostBudget::fresh_without_refill();
    let staged = stage_sidecar_subtitles_with(
        &reqwest::Client::new(),
        &budget,
        &crate::commands::download_pacing::SidecarGate::never(),
        &tracks,
        Some("https://embed.example/"),
        dest.path(),
        "Show Episode 2",
        SIDECAR_PHASE_DEADLINE,
        SIDECAR_FETCH_CONCURRENCY,
    )
    .await;
    assert_eq!(staged.len(), 2, "both tracks staged");
    let key = host_key(&url::Url::parse(&server.uri()).expect("server url"));
    let on_hand = budget.on_hand(&key).expect("the host was fetched from");
    assert!(
        (on_hand - (f64::from(SEGMENT_BURST) - 2.0)).abs() < 1e-3,
        "two tracks spent two tokens: {on_hand}"
    );
}

/// A sidecar fetched for a stream whose CDN wants no referer sends
/// none — not an empty one — as every other fetch the app makes.
#[tokio::test]
async fn a_sidecar_fetch_without_a_referer_sends_no_referer_header() {
    use crate::proxy::host_budget::HostBudget;
    use crate::scraper::provider::SubtitleTrack;
    use wiremock::matchers::{method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .respond_with(ResponseTemplate::new(200).set_body_string("WEBVTT\n\n"))
        .mount(&server)
        .await;
    let dest = tempfile::tempdir().expect("dest");
    let tracks = vec![SubtitleTrack {
        lang: "en".into(),
        label: "English".into(),
        default: true,
        url: format!("{}/subs/en.vtt", server.uri()),
    }];
    let staged = stage_sidecar_subtitles_with(
        &reqwest::Client::new(),
        &HostBudget::fresh(),
        &crate::commands::download_pacing::SidecarGate::never(),
        &tracks,
        Some(""),
        dest.path(),
        "Show Episode 2",
        SIDECAR_PHASE_DEADLINE,
        SIDECAR_FETCH_CONCURRENCY,
    )
    .await;
    assert_eq!(staged.len(), 1, "the track staged");
    let requests = server.received_requests().await.expect("requests recorded");
    assert!(
        requests.iter().all(|r| !r.headers.contains_key("referer")),
        "an empty referer was announced instead of none"
    );
}

/// A fallback started while playback is live reads its input at the
/// stream's own rate — one segment per segment's duration, the rate
/// the player consumes it at — rather than as fast as the host
/// answers: holding the lane keeps a second downloader out, and this
/// keeps the fallback's own requests from spending the host's
/// allowance.
#[cfg(unix)]
#[tokio::test]
async fn an_ffmpeg_fallback_started_while_playback_is_live_reads_at_the_streams_rate() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(bin.path(), "yt-dlp", "echo boom >&2; exit 1");
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "printf '%s\\n' \"ffmpeg $*\" >&2; {}; exit 0",
            writes_its_last_argument("video")
        ),
    );
    let is_live = || true;
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    );
    let mut lines = Vec::new();
    spawn_download_tool_paced(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
        &pacing,
    )
    .await
    .expect("ffmpeg fallback succeeds");
    let ffmpeg = lines
        .iter()
        .find(|l| l.starts_with("ffmpeg "))
        .expect("ffmpeg ran");
    assert!(
        ffmpeg.contains(" -re "),
        "the fallback reads at the stream's rate: {ffmpeg}"
    );
}

/// One started while nothing plays reads as fast as the host answers,
/// as before.
#[cfg(unix)]
#[tokio::test]
async fn an_ffmpeg_fallback_started_while_nothing_plays_reads_at_full_speed() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(bin.path(), "yt-dlp", "echo boom >&2; exit 1");
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "printf '%s\\n' \"ffmpeg $*\" >&2; {}; exit 0",
            writes_its_last_argument("video")
        ),
    );
    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("ffmpeg fallback succeeds");
    let ffmpeg = lines
        .iter()
        .find(|l| l.starts_with("ffmpeg "))
        .expect("ffmpeg ran");
    assert!(
        !ffmpeg.contains(" -re "),
        "the fallback reads at full speed: {ffmpeg}"
    );
}

/// A fallback reading at the stream's rate takes as long as the
/// stream plays, which the transfer's ceiling — sized for a tool
/// running free — does not allow for. Like a paced run, it has a
/// ceiling of its own: a fallback started while playback is live
/// whose run takes longer than the transfer's ceiling still completes.
#[cfg(unix)]
#[tokio::test]
async fn an_ffmpeg_fallback_started_while_playback_is_live_outlives_the_transfers_ceiling() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(bin.path(), "yt-dlp", "echo boom >&2; exit 1");
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!("sleep 0.7; {}; exit 0", writes_its_last_argument("video")),
    );
    let is_live = || true;
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    );
    let got = spawn_download_tool_paced(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_millis(400),
        &mut |_| {},
        &pacing,
    )
    .await;
    assert!(
        got.is_ok(),
        "the fallback completed under its own ceiling: {got:?}"
    );
}

mod ffmpeg_pace_props {
    use proptest::prelude::*;

    proptest! {
        /// The fallback's rate argument follows liveness alone: the
        /// native-rate flag when playback is live, nothing otherwise,
        /// and never anything else.
        #[test]
        fn the_pace_argument_is_the_native_rate_flag_exactly_when_live(live in proptest::bool::ANY) {
            let args = super::ffmpeg_pace_args(live);
            prop_assert_eq!(args.is_empty(), !live);
            if live {
                prop_assert_eq!(args, vec!["-re"]);
            }
        }
    }
}

/// A subtitle track a download stages waits behind the player: queued
/// first, with the budget spent, it still reaches the host after a
/// player's request that arrived later has had its token.
#[tokio::test]
async fn a_sidecar_fetch_queued_first_still_waits_behind_the_player() {
    use crate::proxy::host_budget::HostBudget;
    use crate::scraper::provider::SubtitleTrack;
    use wiremock::matchers::{method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .respond_with(ResponseTemplate::new(200).set_body_string("WEBVTT\n\n"))
        .mount(&server)
        .await;
    let key = crate::proxy::host_budget::host_key(&url::Url::parse(&server.uri()).expect("url"));
    let budget = HostBudget::new(1, std::time::Duration::from_millis(500));
    // The budget's clock stands still from the spend until the track
    // is seen waiting. On the real clock the token matures half a
    // second after the spend, and a runner that takes that long to
    // build the client, or between two looks at the budget, finds the
    // track served with nothing having waited: the state this test
    // waits for never comes. Paused, the token cannot mature before
    // the track asks, so the track waits, and the player sees it
    // there. The player gives the clock back before it joins the line,
    // with nothing between the two that lets the track run: from there
    // the order is the budget's, and the track's fetch goes to the
    // server on the real clock, where a paused one would jump ahead
    // while the request is out.
    tokio::time::pause();
    budget.admit(&key).await;
    let dest = tempfile::tempdir().expect("dest");
    let tracks = vec![SubtitleTrack {
        lang: "en".into(),
        label: "English".into(),
        default: true,
        url: format!("{}/subs/en.vtt", server.uri()),
    }];
    let client = reqwest::Client::new();
    let gate = crate::commands::download_pacing::SidecarGate::never();
    let sidecar = async {
        let staged = stage_sidecar_subtitles_with(
            &client,
            &budget,
            &gate,
            &tracks,
            None,
            dest.path(),
            "Show Episode 2",
            SIDECAR_PHASE_DEADLINE,
            SIDECAR_FETCH_CONCURRENCY,
        )
        .await;
        (staged, std::time::Instant::now())
    };
    // Queued first: the track is waiting at the budget before the
    // player's request arrives. Until then a player's request taken
    // first proves nothing about which waits for which.
    let player = async {
        crate::held::until("the track waiting at the budget", || {
            budget.background_waiting(&key)
        })
        .await;
        tokio::time::resume();
        budget.admit(&key).await;
        std::time::Instant::now()
    };
    let ((staged, sidecar_done), player_admitted) = tokio::join!(sidecar, player);
    assert_eq!(staged.len(), 1, "the track staged");
    assert!(
        player_admitted < sidecar_done,
        "the player's request, arriving later, was admitted before the track was fetched"
    );
}

/// Newer ffmpeg builds' hls demuxer refuses segments whose names do
/// not end in an extension it expects, which the providers' do not,
/// so the fallback turns that check off. A build without the check —
/// Ubuntu 24.04's 6.1, which the `.deb` recommends — has no such
/// option, and rejects the whole command for it: such a build gets
/// the command again without the option.
#[cfg(unix)]
#[tokio::test]
async fn an_ffmpeg_that_rejects_the_extension_option_gets_the_command_without_it() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(bin.path(), "yt-dlp", "echo boom >&2; exit 1");
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!("printf '%s\\n' \"ffmpeg $*\" >&2\nfor a in \"$@\"; do if [ \"$a\" = \"-extension_picky\" ]; then echo \"Unrecognized option 'extension_picky'.\" >&2; echo \"Error splitting the argument list: Option not found\" >&2; exit 8; fi; done\n{}\nexit 0", writes_its_last_argument("video")),
    );
    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("the fallback succeeds on the second command");
    let runs: Vec<&String> = lines.iter().filter(|l| l.starts_with("ffmpeg ")).collect();
    assert_eq!(
        runs.len(),
        2,
        "one run with the option, one without: {lines:?}"
    );
    assert!(
        runs[0].contains("-extension_picky 0"),
        "the first run turns the check off"
    );
    assert!(
        !runs[1].contains("-extension_picky"),
        "the second run carries no option the build does not know: {}",
        runs[1]
    );
}

/// A build that rejects the option and leaves a helper behind that
/// outlives the teardown gets no second run beside it: the second
/// command writes the same scratch file and reads the same host, and
/// an outlived tree ends the download as it does anywhere else.
#[cfg(unix)]
#[tokio::test]
async fn an_ffmpeg_that_rejects_the_option_and_outlives_its_teardown_is_not_run_again() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let _slow = SlowTreeKill::register_for("3", bin.path()).await;
    stage_tool(bin.path(), "yt-dlp", "echo boom >&2; exit 1");
    stage_tool(
        bin.path(),
        "ffmpeg",
        "printf '%s\\n' \"ffmpeg $*\" >&2\nd=$(dirname \"$0\")\nsh -c 'sleep 30; :' helper \"$d\" >/dev/null 2>&1 &\necho \"Unrecognized option 'extension_picky'.\" >&2\nexit 8",
    );
    let mut lines = Vec::new();
    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 3",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await;
    assert!(got.is_err(), "the download ends: {got:?}");
    assert_eq!(
        got.as_ref().err().map(AniError::key),
        Some("error.download.tool_lost"),
        "an outlived fallback is the tool's failure, not the folder's: {got:?}"
    );
    let runs = lines.iter().filter(|l| l.starts_with("ffmpeg ")).count();
    assert_eq!(runs, 1, "no second run beside the outlived tree: {lines:?}");
}

/// A build that takes the option runs once.
#[cfg(unix)]
#[tokio::test]
async fn an_ffmpeg_that_takes_the_extension_option_runs_once() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(bin.path(), "yt-dlp", "echo boom >&2; exit 1");
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "printf '%s\\n' \"ffmpeg $*\" >&2; {}; exit 0",
            writes_its_last_argument("video")
        ),
    );
    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("the fallback succeeds");
    assert_eq!(
        lines.iter().filter(|l| l.starts_with("ffmpeg ")).count(),
        1,
        "one run: {lines:?}"
    );
}

/// An ffmpeg that fails for any other reason is not run again: only
/// the line naming the option as unknown is the older build's.
#[cfg(unix)]
#[tokio::test]
async fn an_ffmpeg_that_fails_otherwise_is_not_run_again() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(bin.path(), "yt-dlp", "echo boom >&2; exit 1");
    stage_tool(
        bin.path(),
        "ffmpeg",
        "printf '%s\\n' \"ffmpeg $*\" >&2; echo \"Server returned 403 Forbidden\" >&2; exit 1",
    );
    let mut lines = Vec::new();
    let got = spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await;
    assert!(got.is_err(), "the failure surfaces");
    assert_eq!(
        lines.iter().filter(|l| l.starts_with("ffmpeg ")).count(),
        1,
        "one run: {lines:?}"
    );
}

#[test]
fn the_older_builds_rejection_is_the_line_naming_the_option_as_unknown() {
    use crate::commands::download_tool::ffmpeg_rejected_extension_picky;
    assert!(ffmpeg_rejected_extension_picky(
        "Unrecognized option 'extension_picky'."
    ));
    assert!(!ffmpeg_rejected_extension_picky(
        "Error splitting the argument list: Option not found"
    ));
    assert!(!ffmpeg_rejected_extension_picky(
        "Unrecognized option 'readrate'."
    ));
    assert!(!ffmpeg_rejected_extension_picky(
        "[hls @ 0x1] Filename extension of 'seg.jpg' is not a common multimedia extension, blocked for security reasons."
    ));
}

mod extension_option_props {
    use proptest::prelude::*;

    proptest! {
    /// Any line naming the option as unknown is the rejection, and
    /// no line without that phrase is — whatever else the line says.
    #[test]
    fn the_rejection_is_decided_by_the_phrase_alone(
        before in "[ -~]{0,40}",
        after in "[ -~]{0,40}",
        other in "[ -~]{0,80}",
    ) {
        use crate::commands::download_tool::ffmpeg_rejected_extension_picky;
        let phrase = "Unrecognized option 'extension_picky'";
        let with_phrase = format!("{before}{phrase}{after}");
        prop_assert!(ffmpeg_rejected_extension_picky(&with_phrase));
        prop_assume!(!other.contains(phrase));
        prop_assert!(!ffmpeg_rejected_extension_picky(&other));
    }
    }
}

/// Only the Unix-only transfer cases hand a pacing this relay.
#[cfg(unix)]
const RELAY: &str = "http://127.0.0.1:9/s/relay/master.m3u8";

/// A paced download spent a byte-rate cap on the host's allowance. With
/// a relay — the app's proxy, which charges the download's requests to
/// the host's budget in turn with the player's — it fetches through the
/// relay instead: no byte-rate cap, the referer left to the proxy, and
/// the patience to wait its turns beside a player filling its buffer.
#[cfg(unix)]
#[tokio::test]
async fn a_paced_download_with_a_relay_fetches_through_it() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"yt-dlp $*\" >&2; {}; exit 0",
            writes_its_output("video")
        ),
    );
    let is_live = || true;
    let relay = || Some(RELAY.to_string());
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_secs(3600),
        &lane,
    )
    .with_relay(&relay);
    let mut lines = Vec::new();
    spawn_download_tool_paced(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: Some("https://embed.example/".into()),
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
        &pacing,
    )
    .await
    .expect("the run completes");
    let run = lines
        .iter()
        .find(|l| l.starts_with("yt-dlp "))
        .expect("yt-dlp ran");
    assert!(run.contains(RELAY), "fetches through the relay: {run}");
    assert!(!run.contains("cdn.example"), "not the host directly: {run}");
    assert!(!run.contains("--limit-rate"), "no byte-rate cap: {run}");
    assert!(
        !run.contains("--referer"),
        "the proxy sends the referer: {run}"
    );
    assert!(
        run.contains(&format!(
            "--socket-timeout {}",
            crate::commands::download_pacing::RELAYED_SOCKET_TIMEOUT_S
        )),
        "waits its turns beside the player without giving up: {run}"
    );
    assert!(
        run.contains(&format!(
            "-N {}",
            crate::commands::download_pacing::RELAYED_FRAGMENTS
        )),
        "{run}"
    );
}

/// With nothing playing the relay is not asked: the download goes to
/// the host directly, at full speed.
#[cfg(unix)]
#[tokio::test]
async fn a_download_with_nothing_playing_does_not_use_the_relay() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"yt-dlp $*\" >&2; {}; exit 0",
            writes_its_output("video")
        ),
    );
    let is_live = || false;
    let asked = std::sync::atomic::AtomicBool::new(false);
    let relay = || {
        asked.store(true, std::sync::atomic::Ordering::Relaxed);
        Some(RELAY.to_string())
    };
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_secs(3600),
        &lane,
    )
    .with_relay(&relay);
    let mut lines = Vec::new();
    spawn_download_tool_paced(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
        &pacing,
    )
    .await
    .expect("the run completes");
    let run = lines
        .iter()
        .find(|l| l.starts_with("yt-dlp "))
        .expect("ran");
    assert!(run.contains("https://cdn.example/x/master.m3u8"), "{run}");
    assert!(
        !asked.load(std::sync::atomic::Ordering::Relaxed),
        "the relay was not asked"
    );
}

/// On an install with ffmpeg alone, a fallback started while playback
/// is live reads through the relay too, at whatever pace the budget
/// leaves it rather than the stream's own rate.
#[cfg(unix)]
#[tokio::test]
async fn an_ffmpeg_fallback_while_playback_is_live_reads_through_the_relay() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "printf '%s\\n' \"ffmpeg $*\" >&2; {}; exit 0",
            writes_its_last_argument("video")
        ),
    );
    let is_live = || true;
    let relay = || Some(RELAY.to_string());
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    )
    .with_relay(&relay);
    let mut lines = Vec::new();
    spawn_download_tool_paced(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: Some("https://embed.example/".into()),
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
        &pacing,
    )
    .await
    .expect("the fallback completes");
    let run = lines
        .iter()
        .find(|l| l.starts_with("ffmpeg "))
        .expect("ffmpeg ran");
    assert!(run.contains(RELAY), "{run}");
    assert!(
        !run.contains(" -re "),
        "the budget paces it, not the stream's rate: {run}"
    );
    assert!(
        !run.contains("-headers"),
        "the proxy sends the referer: {run}"
    );
}

#[test]
fn the_download_relay_is_a_background_session_on_the_proxy() {
    // A download's master is a playlist whatever its path says — the
    // resolver accepts only a body that opens as one — so the relay
    // is the playlist route, never the mp4 route, which passes bytes
    // through unrewritten.
    use crate::proxy::{MediaKind, ProxyOrigin, SessionTable};
    let sessions = SessionTable::new();
    let origin = ProxyOrigin::new("127.0.0.1", 41417);
    for master in [
        "https://cdn.example/x/master.m3u8",
        "https://cdn.example/x/episode.mp4",
    ] {
        let (id, url) =
            open_download_relay(&sessions, &origin, master, Some("https://embed.example/"))
                .expect("a URL master opens a relay");
        assert_eq!(
            url,
            format!("{}/s/{}/master.m3u8", origin.base, id.as_string()),
            "the playlist route"
        );
        let session = sessions.get(&id).expect("the session is open");
        assert!(session.background, "the download's own session");
        assert_eq!(session.upstream_url.as_str(), master);
        assert_eq!(session.referer, "https://embed.example/");
        assert_eq!(session.media_kind, MediaKind::Hls);
    }
}

#[test]
fn a_master_that_is_not_a_url_opens_no_relay() {
    // With no relay the paced run keeps its own caps; handing back the
    // master as though it were one would run uncapped at the host.
    let sessions = crate::proxy::SessionTable::new();
    let origin = crate::proxy::ProxyOrigin::new("127.0.0.1", 41417);
    assert!(open_download_relay(&sessions, &origin, "not a url", None).is_none());
    assert!(sessions.is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn the_download_closes_its_relay_when_the_transfer_ends() {
    // The relay's session is signed and lives as long as a paced run
    // may; once the transfer is over nothing should fetch through it.
    let server = stub_range_show();
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    state.sessions.note_media_fetch();
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("video")),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Range Show",
        "episode": "1",
        "mode": "sub",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {})
        .await
        .expect("the episode downloads");
    assert!(
        state.sessions.is_empty(),
        "the relay's session was closed; {} left",
        state.sessions.len()
    );
}

/// Each argument a stub was given, bracketed, so an empty one shows.
#[cfg(unix)]
const BRACKETS_ITS_ARGS: &str =
    "printf '%s ' \"$0\" >&2; for a in \"$@\"; do printf '[%s]' \"$a\" >&2; done; echo >&2";

/// The relay is on this machine. A proxy the environment or the system
/// names would carry the tools' requests to it somewhere else, so a
/// relayed run tells each tool to connect directly.
#[cfg(unix)]
#[tokio::test]
async fn a_relayed_run_connects_to_the_relay_directly() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{BRACKETS_ITS_ARGS}; exit 1"),
    );
    let is_live = || true;
    let relay = || Some(RELAY.to_string());
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_secs(3600),
        &lane,
    )
    .with_relay(&relay);
    let mut lines = Vec::new();
    let _ = spawn_download_tool_paced(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
        &pacing,
    )
    .await;
    let run = lines
        .iter()
        .find(|l| l.contains("[--proxy]"))
        .cloned()
        .unwrap_or_default();
    assert!(
        run.contains("[--proxy][]"),
        "yt-dlp connects directly: {lines:?}"
    );

    // ffmpeg alone, relayed.
    let bin = tempfile::tempdir().expect("bin");
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "{BRACKETS_ITS_ARGS}; {}; exit 0",
            writes_its_last_argument("video")
        ),
    );
    let mut lines = Vec::new();
    spawn_download_tool_paced(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 3",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
        &pacing,
    )
    .await
    .expect("the fallback completes");
    let run = lines
        .iter()
        .find(|l| l.contains("[-i]"))
        .expect("ffmpeg ran");
    assert!(
        run.contains("[-http_proxy][]"),
        "ffmpeg connects directly: {run}"
    );
    assert!(run.contains(RELAY), "{run}");
}

/// When the relayed yt-dlp run is what failed, the relay may be why:
/// the fallback does not try it again, and reads from the host directly
/// at the stream's own rate instead.
#[cfg(unix)]
#[tokio::test]
async fn a_fallback_after_a_relayed_run_failed_reads_from_the_host() {
    falls_back_to_the_host_after_a_relayed("echo boom >&2; exit 1").await;
}

/// A relayed run that exited cleanly having written nothing failed as
/// one that exited non-zero did, and the relay may be why just the
/// same: the fallback reads from the host.
#[cfg(unix)]
#[tokio::test]
async fn a_fallback_after_a_relayed_run_that_wrote_nothing_reads_from_the_host() {
    falls_back_to_the_host_after_a_relayed("exit 0").await;
}

/// A download whose relayed yt-dlp run does `ytdlp` falls back to an
/// ffmpeg that reads from the host directly, at the stream's own rate
/// and with the referer.
#[cfg(unix)]
async fn falls_back_to_the_host_after_a_relayed(ytdlp: &str) {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(bin.path(), "yt-dlp", ytdlp);
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "printf '%s\\n' \"ffmpeg $*\" >&2; {}; exit 0",
            writes_its_last_argument("video")
        ),
    );
    let is_live = || true;
    let relay = || Some(RELAY.to_string());
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    )
    .with_relay(&relay);
    let mut lines = Vec::new();
    spawn_download_tool_paced(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: Some("https://embed.example/".into()),
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
        &pacing,
    )
    .await
    .expect("the fallback completes");
    // The referer header ends in a line break, so the echoed command
    // spans lines; read it whole.
    let joined = lines.join(" ");
    let run = &joined[joined.find("ffmpeg ").expect("ffmpeg ran")..];
    assert!(
        !run.contains(RELAY),
        "not the relay that just failed: {run}"
    );
    assert!(run.contains("https://cdn.example/x/master.m3u8"), "{run}");
    assert!(run.contains(" -re "), "at the stream's own rate: {run}");
    assert!(run.contains("-headers"), "with the referer: {run}");
}

/// Each tool reports the proxy exceptions it was started with.
#[cfg(unix)]
const REPORTS_ITS_PROXY_EXCEPTIONS: &str =
    "printf '%s\\n' \"$(basename \"$0\") no_proxy=[$no_proxy] NO_PROXY=[$NO_PROXY]\" >&2";

/// The empty proxy a relayed run passes reaches only the request the
/// tool makes first: ffmpeg's playlist demuxer drops an empty option
/// when it opens the playlists and segments the relay points it at,
/// and falls back to the proxy the environment names. A relayed run's
/// tools are told, through their environment, that the relay's
/// address is never to be proxied — which every request they and
/// their own children make reads.
#[cfg(unix)]
#[tokio::test]
async fn a_relayed_runs_tools_never_proxy_the_relays_address() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{REPORTS_ITS_PROXY_EXCEPTIONS}; exit 1"),
    );
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "{REPORTS_ITS_PROXY_EXCEPTIONS}; {}; exit 0",
            writes_its_last_argument("video")
        ),
    );
    let is_live = || true;
    let relay = || Some(RELAY.to_string());
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    )
    .with_relay(&relay);
    // yt-dlp through the relay, then ffmpeg alone through it.
    let mut lines = Vec::new();
    let _ = spawn_download_tool_paced(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
        &pacing,
    )
    .await;
    let ytdlp = lines
        .iter()
        .find(|l| l.starts_with("yt-dlp "))
        .expect("yt-dlp ran");
    for var in ["no_proxy", "NO_PROXY"] {
        let expected = relay_exceptions(std::env::var(var).ok().as_deref());
        assert!(
            ytdlp.contains(&format!("{var}=[{expected}]")),
            "yt-dlp {var}: {ytdlp}"
        );
    }
    std::fs::remove_file(bin.path().join("yt-dlp")).expect("ffmpeg alone");
    let mut lines = Vec::new();
    spawn_download_tool_paced(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 3",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
        &pacing,
    )
    .await
    .expect("the fallback completes");
    let ffmpeg = lines
        .iter()
        .find(|l| l.starts_with("ffmpeg "))
        .expect("ffmpeg ran");
    for var in ["no_proxy", "NO_PROXY"] {
        let expected = relay_exceptions(std::env::var(var).ok().as_deref());
        assert!(
            ffmpeg.contains(&format!("{var}=[{expected}]")),
            "ffmpeg {var}: {ffmpeg}"
        );
    }
}

/// A relayed run that fetched everything and only left the wrong
/// container behind did not fail because of the relay: the fallback
/// that repackages it reads through the relay while playback is live,
/// in turn with the player, not from the host directly.
#[cfg(unix)]
#[tokio::test]
async fn a_repackage_after_a_relayed_run_still_reads_through_the_relay() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        "echo 'WARNING: out: Possible MPEG-TS in MP4 container or malformed AAC timestamps. Install ffmpeg to fix this automatically' >&2; exit 0",
    );
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "printf '%s\\n' \"ffmpeg $*\" >&2; {}; exit 0",
            writes_its_last_argument("video")
        ),
    );
    let is_live = || true;
    let relay = || Some(RELAY.to_string());
    let lane = tokio::sync::Semaphore::new(1);
    let pacing = crate::commands::download_pacing::Pacing::new(
        &is_live,
        std::time::Duration::from_millis(50),
        &lane,
    )
    .with_relay(&relay);
    let mut lines = Vec::new();
    spawn_download_tool_paced(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
        &pacing,
    )
    .await
    .expect("the repackage completes");
    let run = lines
        .iter()
        .find(|l| l.starts_with("ffmpeg "))
        .expect("ffmpeg ran");
    assert!(run.contains(RELAY), "through the relay: {run}");
    assert!(!run.contains(" -re "), "{run}");
}

mod relay_exception_props {
    use super::super::relay_exceptions;
    use proptest::prelude::*;

    proptest! {
        /// The relay's addresses come first, and whatever the
        /// environment already named is kept whole after them.
        #[test]
        fn the_relays_addresses_lead_and_the_existing_exceptions_follow_whole(
            existing in proptest::option::of("[a-z0-9.,*-]{0,40}"),
        ) {
            let got = relay_exceptions(existing.as_deref());
            prop_assert!(got.starts_with("127.0.0.1,localhost"));
            match existing.as_deref() {
                Some(e) if !e.is_empty() => {
                    prop_assert_eq!(got, format!("127.0.0.1,localhost,{e}"));
                }
                _ => prop_assert_eq!(got, "127.0.0.1,localhost"),
            }
        }
    }
}

mod download_rate {
    use crate::commands::download_progress::{
        ffmpeg_progress_bytes, ytdlp_progress_bytes, RateMeter, RATE_WINDOW,
    };
    use proptest::prelude::*;
    use std::time::Duration;
    use tokio::time::Instant;

    #[test]
    fn yt_dlps_progress_line_reads_as_the_bytes_downloaded() {
        assert_eq!(
            ytdlp_progress_bytes("ani-gui-progress 1048576"),
            Some(1_048_576)
        );
        // yt-dlp prints NA before it knows.
        assert_eq!(ytdlp_progress_bytes("ani-gui-progress NA"), None);
        assert_eq!(ytdlp_progress_bytes("[download]  12.0% of 300MiB"), None);
        assert_eq!(ytdlp_progress_bytes("WARNING: something"), None);
    }

    #[test]
    fn ffmpegs_progress_lines_read_as_the_bytes_written() {
        assert_eq!(ffmpeg_progress_bytes("total_size=2097152"), Some(2_097_152));
        assert_eq!(ffmpeg_progress_bytes("total_size=N/A"), None);
        assert_eq!(ffmpeg_progress_bytes("out_time_us=1000000"), None);
        assert_eq!(ffmpeg_progress_bytes("progress=continue"), None);
    }

    #[test]
    fn the_rate_is_the_bytes_gained_over_the_window() {
        let start = Instant::now();
        let mut meter = RateMeter::default();
        meter.observe(0, start);
        meter.observe(5 * 1024 * 1024, start + RATE_WINDOW);
        let rate = meter.rate_at(start + RATE_WINDOW);
        let expected = 5.0 * 1024.0 * 1024.0 / RATE_WINDOW.as_secs_f64();
        assert!((rate - expected).abs() < 1.0, "{rate} vs {expected}");
    }

    #[test]
    fn a_stalled_download_decays_to_zero() {
        // Nothing gained for a whole window: the rate is zero, not the
        // last speed seen.
        let start = Instant::now();
        let mut meter = RateMeter::default();
        meter.observe(0, start);
        meter.observe(1_000_000, start + Duration::from_secs(1));
        assert!(meter.rate_at(start + Duration::from_secs(1)) > 0.0);
        assert_eq!(
            meter.rate_at(start + Duration::from_secs(1) + RATE_WINDOW + Duration::from_millis(1)),
            0.0
        );
    }

    #[test]
    fn a_count_that_falls_is_not_a_negative_speed() {
        // A count that falls — yt-dlp counting again from a lower
        // figure — is not a negative speed.
        let start = Instant::now();
        let mut meter = RateMeter::default();
        meter.observe(10_000_000, start);
        meter.observe(100, start + Duration::from_secs(1));
        meter.observe(1_100, start + Duration::from_secs(2));
        let rate = meter.rate_at(start + Duration::from_secs(2));
        assert!(rate > 0.0 && rate <= 1_000.0 + 1.0, "{rate}");
    }

    #[test]
    fn a_recount_carries_the_speed_on_rather_than_flashing_zero() {
        // yt-dlp's own count can step back — a fragment retried counts
        // its bytes again. The speed carries on from the bytes gained
        // since, rather than reading zero until the window refills.
        let start = Instant::now();
        let mut meter = RateMeter::default();
        meter.observe(0, start);
        meter.observe(1_000_000, start + Duration::from_secs(1));
        meter.observe(2_000_000, start + Duration::from_secs(2));
        meter.observe(1_500_000, start + Duration::from_secs(3));
        assert!(
            meter.rate_at(start + Duration::from_secs(3)) > 0.0,
            "the speed carried on through the recount"
        );
    }

    #[test]
    fn the_bytes_before_a_count_falls_stay_in_the_speed() {
        // A count that falls to zero after ten mebibytes — a retried
        // fragment counted from its start — takes nothing back from
        // what was transferred before it: those bytes arrived.
        let start = Instant::now();
        let mut meter = RateMeter::default();
        meter.observe(0, start);
        meter.observe(10 * 1024 * 1024, start + Duration::from_secs(1));
        meter.observe(0, start + Duration::from_secs(2));
        let rate = meter.rate_at(start + Duration::from_secs(2));
        let expected = 10.0 * 1024.0 * 1024.0 / 2.0;
        assert!((rate - expected).abs() < 1.0, "{rate} vs {expected}");
    }

    proptest! {
        /// Whatever the tool's count does, the speed is what it gained
        /// — every rise counted, every fall counted as nothing — since
        /// the newest count before the window, or the oldest within it,
        /// over the time since, never below a second.
        #[test]
        fn any_count_reads_as_its_gains_over_the_window(
            steps in proptest::collection::vec((0u64..5_000_000, 1u64..3_000), 1..30),
            asked_after_ms in 0u64..20_000,
        ) {
            let start = Instant::now();
            let mut meter = RateMeter::default();
            let mut at = start;
            let mut gained = 0u64;
            let mut last: Option<u64> = None;
            let mut seen = Vec::new();
            for (count, gap_ms) in &steps {
                at += Duration::from_millis(*gap_ms);
                if let Some(prev) = last {
                    gained += count.saturating_sub(prev);
                }
                last = Some(*count);
                meter.observe(*count, at);
                seen.push((at, gained));
            }
            let now = at + Duration::from_millis(asked_after_ms);
            let cutoff = now.checked_sub(RATE_WINDOW).unwrap_or(now);
            let (since, from) = seen
                .iter()
                .rev()
                .find(|(t, _)| *t < cutoff)
                .or_else(|| seen.first())
                .copied()
                .expect("a count");
            let elapsed = now.saturating_duration_since(since).max(Duration::from_secs(1));
            #[allow(clippy::cast_precision_loss)]
            let expected = (gained - from) as f64 / elapsed.as_secs_f64();
            prop_assert!((meter.rate_at(now) - expected).abs() < 1e-6);
        }

        /// For a count that only grows, the speed is the bytes gained
        /// since the newest count before the window, or the oldest
        /// within it, over the time since — never below a second.
        #[test]
        fn a_growing_count_reads_as_the_window_formula(
            steps in proptest::collection::vec((0u64..5_000_000, 1u64..3_000), 1..30),
            asked_after_ms in 0u64..20_000,
        ) {
            let start = Instant::now();
            let mut meter = RateMeter::default();
            let mut at = start;
            let mut bytes = 0u64;
            let mut seen = Vec::new();
            for (gain, gap_ms) in &steps {
                at += Duration::from_millis(*gap_ms);
                bytes += gain;
                meter.observe(bytes, at);
                seen.push((at, bytes));
            }
            let now = at + Duration::from_millis(asked_after_ms);
            let cutoff = now.checked_sub(RATE_WINDOW).unwrap_or(now);
            let (since, from) = seen
                .iter()
                .rev()
                .find(|(t, _)| *t < cutoff)
                .or_else(|| seen.first())
                .copied()
                .expect("a count");
            let elapsed = now.saturating_duration_since(since).max(Duration::from_secs(1));
            let expected = (bytes - from) as f64 / elapsed.as_secs_f64();
            prop_assert!((meter.rate_at(now) - expected).abs() < 1e-6);
        }

        /// Asked more than a window after the count last grew, the
        /// speed is zero, whatever came before.
        #[test]
        fn a_whole_window_without_growth_reads_as_zero(
            steps in proptest::collection::vec((0u64..50_000_000, 1u64..3_000), 1..30),
            beyond_ms in 1u64..20_000,
        ) {
            let start = Instant::now();
            let mut meter = RateMeter::default();
            let mut at = start;
            for (bytes, gap_ms) in &steps {
                at += Duration::from_millis(*gap_ms);
                meter.observe(*bytes, at);
            }
            let now = at + RATE_WINDOW + Duration::from_millis(beyond_ms);
            prop_assert_eq!(meter.rate_at(now), 0.0);
        }

        /// Whatever the tool reports, the speed is never negative and
        /// never more than everything it gained, over a second.
        #[test]
        fn the_rate_is_never_negative_nor_more_than_a_second_of_all_it_gained(
            steps in proptest::collection::vec((0u64..50_000_000, 1u64..3_000), 1..30),
            asked_after_ms in 0u64..20_000,
        ) {
            let start = Instant::now();
            let mut meter = RateMeter::default();
            let mut at = start;
            let mut gained = 0u64;
            let mut last: Option<u64> = None;
            for (bytes, gap_ms) in &steps {
                at += Duration::from_millis(*gap_ms);
                meter.observe(*bytes, at);
                if let Some(prev) = last {
                    gained += bytes.saturating_sub(prev);
                }
                last = Some(*bytes);
            }
            let rate = meter.rate_at(at + Duration::from_millis(asked_after_ms));
            prop_assert!(rate >= 0.0 && rate.is_finite());
            #[allow(clippy::cast_precision_loss)]
            let most = gained as f64;
            prop_assert!(rate <= most + 1e-6);
        }
    }
}

/// The rates a run reported to the dock, in bytes a second.
#[cfg(unix)]
fn reported_rates(lines: &[String]) -> Vec<u64> {
    lines
        .iter()
        .filter_map(|l| l.strip_prefix("status.download.rate "))
        .filter_map(|r| r.parse().ok())
        .collect()
}

/// yt-dlp prints its progress on stdout, which the app threw away, so
/// the dock never had a speed. It is asked for a progress line of the
/// app's shape on stdout, the app reads it, and reports the run's speed
/// to the dock once a second — the progress lines themselves are not
/// the dock's to show.
#[cfg(unix)]
#[tokio::test]
async fn a_yt_dlp_run_reports_its_speed_to_the_dock() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"yt-dlp $*\" >&2\n\
             for b in 0 1048576 2097152 3145728 4194304; do printf '%s\\n' \"ani-gui-progress $b\"; sleep 0.4; done\n\
             {}\nexit 0",
            writes_its_output("video")
        ),
    );
    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("the run completes");
    let run = lines
        .iter()
        .find(|l| l.starts_with("yt-dlp "))
        .expect("ran");
    assert!(run.contains("--newline"), "{run}");
    assert!(
        run.contains(
            "--progress-template download:ani-gui-progress %(info.format_id)s %(progress.downloaded_bytes)s"
        ),
        "{run}"
    );
    let rates = reported_rates(&lines);
    assert!(
        rates.iter().any(|&r| r > 0),
        "a speed was reported: {lines:?}"
    );
    assert!(
        !lines.iter().any(|l| l.starts_with("ani-gui-progress")),
        "the progress lines are not the dock's text: {lines:?}"
    );
}

/// A run that reports progress and ends inside a second — a nearly
/// finished resume — still shows a speed: the meter is read once more
/// as the run's output closes, ahead of the zero its end reports.
#[cfg(unix)]
#[tokio::test]
async fn a_run_shorter_than_a_report_still_reports_a_speed() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "echo \"ani-gui-progress 137 1048576\"\n{}\nexit 0",
            writes_its_output("video")
        ),
    );
    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("the run completes");
    let rates = reported_rates(&lines);
    assert!(
        rates.iter().any(|&r| r > 0),
        "a speed was reported before the run's zero: {lines:?}"
    );
    assert_eq!(
        rates.last(),
        Some(&0),
        "and the run ends at zero: {lines:?}"
    );
}

/// A user's yt-dlp configuration applies to every run it does not
/// override, and a run's progress line is only one of what it can
/// change: `--no-progress` or `--quiet` in a configuration file
/// silenced the line the meter reads, so the indicators read zero for
/// the whole download, and a configured downloader silenced it even
/// past `--progress`. Every run is told to load no configuration, so
/// it is the run the app built.
#[cfg(unix)]
#[tokio::test]
async fn a_yt_dlp_run_loads_no_user_configuration() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"yt-dlp $*\" >&2\n{}\nexit 0",
            writes_its_output("video")
        ),
    );
    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("the run completes");
    let run = lines
        .iter()
        .find(|l| l.starts_with("yt-dlp "))
        .expect("ran");
    assert!(
        run.split_whitespace().any(|a| a == "--ignore-config"),
        "the run loads no user configuration: {run}"
    );
}

/// ffmpeg's -stats line is one carriage-return-separated run the app
/// read whole at the end. The fallback asks for its key=value progress
/// on stdout instead and reports the speed the same way.
#[cfg(unix)]
#[tokio::test]
async fn an_ffmpeg_run_reports_its_speed_to_the_dock() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "ffmpeg",
        &format!(
            "printf '%s\\n' \"ffmpeg $*\" >&2\n\
             for b in 0 1048576 2097152 3145728 4194304; do printf '%s\\n' \"total_size=$b\"; echo progress=continue; sleep 0.4; done\n\
             {}\nexit 0",
            writes_its_last_argument("video")
        ),
    );
    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("the run completes");
    let run = lines
        .iter()
        .find(|l| l.starts_with("ffmpeg "))
        .expect("ran");
    assert!(run.contains("-progress pipe:1"), "{run}");
    assert!(run.contains("-nostats"), "{run}");
    assert!(!run.contains(" -stats"), "{run}");
    let rates = reported_rates(&lines);
    assert!(
        rates.iter().any(|&r| r > 0),
        "a speed was reported: {lines:?}"
    );
    assert!(
        !lines
            .iter()
            .any(|l| l.starts_with("total_size=") || l.starts_with("progress=")),
        "the progress lines are not the dock's text: {lines:?}"
    );
}

/// A run that reported a speed reports zero when it ends, however it
/// ends: between runs — the next episode resolving, a paced run
/// waiting for the lane, the fallback starting — nothing is moving, and
/// the indicators must not keep showing the last speed.
#[cfg(unix)]
#[tokio::test]
async fn a_run_that_measured_reports_zero_when_it_ends() {
    for exit in ["exit 0", "exit 1"] {
        let bin = tempfile::tempdir().expect("bin");
        let dest = tempfile::tempdir().expect("dest");
        stage_tool(
            bin.path(),
            "yt-dlp",
            &format!(
                "for b in 0 1048576 2097152 3145728; do printf '%s\\n' \"ani-gui-progress $b\"; sleep 0.4; done\n{exit}"
            ),
        );
        let mut lines = Vec::new();
        let _ = spawn_download_tool(
            &StreamSource {
                master_url: "https://cdn.example/x/master.m3u8".into(),
                referer: None,
                subtitles: Vec::new(),
                separate_audio: false,
            },
            dest.path(),
            "Show Episode 1",
            None,
            &bin.path().display().to_string(),
            std::time::Duration::from_secs(10),
            &mut |l: &str| lines.push(l.to_string()),
        )
        .await;
        let rates = reported_rates(&lines);
        assert!(
            rates.iter().any(|&r| r > 0),
            "{exit}: a speed was reported: {lines:?}"
        );
        assert_eq!(
            rates.last(),
            Some(&0),
            "{exit}: the run ended on zero: {lines:?}"
        );
    }
}

/// Every download is a finished episode, never a live broadcast, but
/// yt-dlp guesses live from the first variant it checks — a guess the
/// relay's episodes met — and a live stream gets no progress line and
/// can be handed to an ffmpeg run without the app's extension option,
/// which the relay's addresses fail. yt-dlp is told the stream is not
/// live, on every run.
#[cfg(unix)]
#[tokio::test]
async fn yt_dlp_is_told_the_episode_is_not_live() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"yt-dlp $*\" >&2; {}; exit 0",
            writes_its_output("video")
        ),
    );
    let mut lines = Vec::new();
    spawn_download_tool(
        &StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |l: &str| lines.push(l.to_string()),
    )
    .await
    .expect("the run completes");
    let run = lines
        .iter()
        .find(|l| l.starts_with("yt-dlp "))
        .expect("ran");
    assert!(
        run.contains("--extractor-args generic:is_live=false"),
        "{run}"
    );
}

/// A run's speed counts from the run's start: the first progress a tool
/// reports already carries a block, and that block is part of the
/// speed — but only what this run fetched, not what an earlier run of
/// the same transfer left for it to resume from.
mod rate_from_the_runs_start {
    use crate::commands::download_progress::RateMeter;
    use std::time::Duration;
    use tokio::time::Instant;

    #[test]
    fn a_fresh_runs_first_block_counts() {
        let start = Instant::now();
        let mut meter = RateMeter::starting_from(0, start);
        meter.observe(2_000_000, start + Duration::from_secs(2));
        let rate = meter.rate_at(start + Duration::from_secs(2));
        assert!((rate - 1_000_000.0).abs() < 1.0, "{rate}");
    }

    #[test]
    fn a_resumed_runs_first_count_counts_only_what_it_fetched() {
        let start = Instant::now();
        let mut meter = RateMeter::starting_from(50_000_000, start);
        meter.observe(52_000_000, start + Duration::from_secs(2));
        let rate = meter.rate_at(start + Duration::from_secs(2));
        assert!((rate - 1_000_000.0).abs() < 1.0, "{rate}");
    }

    #[test]
    fn what_a_run_resumes_from_is_the_partial_file_ytdlp_keeps() {
        let dir = tempfile::tempdir().expect("dir");
        let out = dir.path().join("episode.part.mp4");
        let resumed = super::super::resumed_partials(&out);
        assert_eq!(
            (resumed.whole, resumed.formats.len()),
            (0, 0),
            "nothing to resume"
        );
        std::fs::write(dir.path().join("episode.part.mp4.part"), vec![0u8; 4096]).expect("write");
        assert_eq!(super::super::resumed_partials(&out).whole, 4096);
    }

    /// A stream whose video and audio yt-dlp fetches apart keeps a
    /// partial file per format, named for the format beside the
    /// output's stem, and a partial per fragment that was in flight
    /// beside it; what the run resumes from is, by format, its partial
    /// and its fragments' partials together — yt-dlp reports both as
    /// downloaded — and nothing of another output's.
    #[test]
    fn what_a_run_resumes_from_is_each_format_it_keeps_apart() {
        let dir = tempfile::tempdir().expect("dir");
        let out = dir.path().join("episode.part.mp4");
        let write = |name: &str, len: usize| {
            std::fs::write(dir.path().join(name), vec![0u8; len]).expect("write");
        };
        write("episode.part.f137.mp4.part", 4096);
        write("episode.part.f140.m4a.part", 1024);
        write("episode.part.f137.mp4.part-Frag7.part", 512);
        write("other.part.f137.mp4.part", 2048);
        let resumed = super::super::resumed_partials(&out);
        assert_eq!(resumed.whole, 0);
        assert_eq!(
            resumed.formats,
            std::collections::HashMap::from([("137".to_string(), 4608), ("140".to_string(), 1024)])
        );
    }

    /// A single format's fragments in flight leave partials beside its
    /// own, and those count toward what the run resumes from as well.
    #[test]
    fn what_a_run_resumes_from_counts_its_fragments_in_flight() {
        let dir = tempfile::tempdir().expect("dir");
        let out = dir.path().join("episode.part.mp4");
        std::fs::write(dir.path().join("episode.part.mp4.part"), vec![0u8; 8000]).expect("write");
        std::fs::write(
            dir.path().join("episode.part.mp4.part-Frag7.part"),
            vec![0u8; 1500],
        )
        .expect("write");
        std::fs::write(
            dir.path().join("episode.part.mp4.part-Frag8.part"),
            vec![0u8; 500],
        )
        .expect("write");
        assert_eq!(super::super::resumed_partials(&out).whole, 10_000);
    }

    /// A partial on disk that yt-dlp never reports — a fragment whose
    /// server ignored the range and started over, a fragment partial
    /// behind the index yt-dlp resumed from — leaves a starting point the
    /// count may never reach. It is held for one window from the
    /// format's start, the time every fragment in flight has to give its
    /// first report, and no longer: the run's speed shows after it.
    #[test]
    fn a_starting_point_the_count_never_reaches_is_let_go_after_a_window() {
        let start = Instant::now();
        let mut meter = RateMeter::starting_from(1_000_000, start);
        let mut at = start;
        for second in 1..=12u64 {
            at = start + Duration::from_secs(second);
            meter.observe(second * 10_000, at);
        }
        let rate = meter.rate_at(at);
        assert!(
            (rate - 10_000.0).abs() < 1.0,
            "the run's speed shows: {rate}"
        );
    }

    /// yt-dlp reports a resumed fragment's partial as downloaded when
    /// that fragment's thread first reports, which with fragments in
    /// flight is not all at once: counts below what the run resumes from
    /// are the resumed bytes arriving, not a fall to measure from, and
    /// only what passes it is the run's.
    #[test]
    fn counts_below_what_a_run_resumes_from_gain_nothing_and_do_not_lower_it() {
        let start = Instant::now();
        let mut meter = RateMeter::starting_from(10_000, start);
        meter.observe(8_500, start + Duration::from_millis(500));
        meter.observe(10_500, start + Duration::from_secs(1));
        let rate = meter.rate_at(start + Duration::from_secs(1));
        assert!((rate - 500.0).abs() < 1.0, "{rate}");
    }

    /// A format's id is read whole whatever it holds: the count is the
    /// progress line's last word and the id everything before it, so the
    /// reading does not rest on yt-dlp having replaced the spaces of an
    /// HLS rendition's name, as it does today; the partial's name is
    /// read by the whole id too.
    #[test]
    fn a_format_whose_id_has_spaces_is_read_by_its_whole_id() {
        use crate::commands::download_progress::ytdlp_progress;
        assert_eq!(
            ytdlp_progress("ani-gui-progress hls-English 2.0 2048"),
            Some((Some("hls-English 2.0".to_string()), 2048))
        );
        let dir = tempfile::tempdir().expect("dir");
        let out = dir.path().join("episode.part.mp4");
        std::fs::write(
            dir.path().join("episode.part.fhls-English 2.0.m4a.part"),
            vec![0u8; 512],
        )
        .expect("write");
        assert_eq!(
            super::super::resumed_partials(&out).formats,
            std::collections::HashMap::from([("hls-English 2.0".to_string(), 512)])
        );
    }

    /// A format's id may carry dots — an HLS rendition's name flows into
    /// it — and its partial is read by the whole id, up to the
    /// extension.
    #[test]
    fn a_format_whose_id_has_dots_is_read_by_its_whole_id() {
        let dir = tempfile::tempdir().expect("dir");
        let out = dir.path().join("episode.part.mp4");
        std::fs::write(
            dir.path().join("episode.part.fhls-English_2.0.m4a.part"),
            vec![0u8; 2048],
        )
        .expect("write");
        assert_eq!(
            super::super::resumed_partials(&out).formats,
            std::collections::HashMap::from([("hls-English_2.0".to_string(), 2048)])
        );
    }

    /// yt-dlp fetches the formats it keeps apart one after another, and
    /// counts each from its own partial: each format's count is measured
    /// from that format's partial, so a resumed format's growth is its
    /// speed however large another format's partial is, and a format
    /// starting after another is measured from its own.
    #[test]
    fn each_resumed_format_is_measured_from_its_own_partial() {
        const MIB: u64 = 1024 * 1024;
        let start = Instant::now();
        let resumed = crate::commands::download_progress::Resumed {
            whole: 0,
            formats: std::collections::HashMap::from([
                ("137".to_string(), 4 * MIB),
                ("140".to_string(), MIB),
            ]),
        };
        let mut meter = RateMeter::starting_from_partials(resumed, start);
        meter.observe_format(
            Some("137"),
            4 * MIB + MIB / 2,
            start + Duration::from_secs(1),
        );
        let rate = meter.rate_at(start + Duration::from_secs(1));
        assert!((rate - (MIB / 2) as f64).abs() < 1.0, "{rate}");
        meter.observe_format(Some("140"), MIB + MIB / 2, start + Duration::from_secs(2));
        let rate = meter.rate_at(start + Duration::from_secs(2));
        assert!((rate - MIB as f64 / 2.0).abs() < 1.0, "{rate}");
    }

    /// yt-dlp's progress line names the format it is fetching ahead of
    /// its count.
    #[test]
    fn a_progress_line_names_its_format() {
        use crate::commands::download_progress::{ytdlp_progress, ytdlp_progress_bytes};
        assert_eq!(
            ytdlp_progress("ani-gui-progress 137 2048"),
            Some((Some("137".to_string()), 2048))
        );
        assert_eq!(
            ytdlp_progress_bytes("ani-gui-progress 137 2048"),
            Some(2048)
        );
        assert_eq!(ytdlp_progress("ani-gui-progress 137 NA"), None);
    }
}

mod progress_props {
    use crate::commands::download_progress::{
        ffmpeg_progress_bytes, progress, rate_report, ytdlp_progress, RateMeter, Resumed,
        RATE_STATUS,
    };
    use proptest::prelude::*;
    use std::time::Duration;
    use tokio::time::Instant;

    proptest! {
        /// Whatever format yt-dlp names and whatever count it has, its
        /// progress line reads back as them; a line with the count alone
        /// names no format; ffmpeg's reads as its bytes, for no format.
        #[test]
        fn a_progress_line_reads_back_as_written(
            format in "[A-Za-z0-9_+-][A-Za-z0-9_+. -]{0,14}[A-Za-z0-9_+-]",
            bytes in proptest::num::u64::ANY,
        ) {
            prop_assert_eq!(
                ytdlp_progress(&format!("ani-gui-progress {format} {bytes}")),
                Some((Some(format.clone()), bytes))
            );
            prop_assert_eq!(ytdlp_progress(&format!("ani-gui-progress {bytes}")), Some((None, bytes)));
            prop_assert_eq!(ffmpeg_progress_bytes(&format!("total_size={bytes}")), Some(bytes));
            prop_assert_eq!(progress(&format!("total_size={bytes}")), Some((None, bytes)));
        }

        /// A speed report carries the speed rounded to whole bytes, and
        /// none below zero.
        #[test]
        fn a_speed_report_is_the_speed_rounded_and_never_negative(speed in -1.0e12f64..1.0e12) {
            let line = rate_report(speed);
            let number: u64 = line
                .strip_prefix(RATE_STATUS)
                .expect("the status")
                .trim()
                .parse()
                .expect("a number");
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let expected = speed.max(0.0).round() as u64;
            prop_assert_eq!(number, expected);
        }

        /// Whatever a format resumes from and whatever it fetches next,
        /// the first count of it reads as what it fetched, not its
        /// partial, and a format after it starts from its own.
        #[test]
        fn each_formats_first_count_reads_as_what_it_fetched(
            first in 0u64..1 << 40,
            second in 0u64..1 << 40,
            got_first in 0u64..1 << 30,
            got_second in 0u64..1 << 30,
        ) {
            let start = Instant::now();
            let resumed = Resumed {
                whole: 0,
                formats: std::collections::HashMap::from([
                    ("v".to_string(), first),
                    ("a".to_string(), second),
                ]),
            };
            let mut meter = RateMeter::starting_from_partials(resumed, start);
            let one = start + Duration::from_secs(1);
            meter.observe_format(Some("v"), first + got_first, one);
            #[allow(clippy::cast_precision_loss)]
            let expected = got_first as f64;
            prop_assert!((meter.rate_at(one) - expected).abs() < 1.0);
            let two = start + Duration::from_secs(2);
            meter.observe_format(Some("a"), second + got_second, two);
            #[allow(clippy::cast_precision_loss)]
            let expected = (got_first + got_second) as f64 / 2.0;
            prop_assert!((meter.rate_at(two) - expected).abs() < 1.0);
        }
    }
}

/// A download tool that cannot be started at all — not on disk where it
/// was found, not executable, refused by the OS — is the download
/// tool failing, not the network. The dock words a `network` payload
/// as "check your connection", which sends the user after a connection
/// that is fine. The program path below does not exist on any
/// platform, so `spawn` fails the same way on Linux and Windows.
#[tokio::test]
async fn a_tool_that_cannot_be_started_is_the_tool_failing_not_the_network() {
    let missing = tempfile::tempdir()
        .expect("dir")
        .path()
        .join("no-such-download-tool");
    let cmd = tokio::process::Command::new(&missing);
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
    let got = run_tool(cmd, deadline, &mut |_: &str| {}, &mut false).await;
    assert!(
        matches!(
            got,
            Err(ref e @ AniError::Scraper { .. }) if e.key() == "error.download.tool_spawn_failed"
        ),
        "a spawn failure must be the tool failing with its own key, got {got:?}"
    );
}

/// A range whose episodes the provider dubs in different copies of
/// the season: each episode falls through to a version that carries
/// it, not only the first.
#[cfg(unix)]
#[tokio::test]
async fn every_episode_of_a_range_falls_through_to_a_version_that_carries_it() {
    use crate::scraper::table_provider::listing_of;
    let card = |slug: &str, title: &str| crate::scraper::provider::BrowseHit {
        slug: slug.into(),
        title: title.into(),
        kind: Some("TV".into()),
        jname: None,
    };
    // Episode 1 is dubbed in the uncensored copy, episode 2 only in
    // the plain one.
    let server = std::sync::Arc::new(
        TableProvider::new()
            .search_default(vec![
                card("the-show-1", "The Show"),
                card("the-show-2", "The Show (Uncensored)"),
            ])
            .listing(1, listing_of(1, 2))
            .listing(2, listing_of(2, 2))
            .year(1, Some(2020))
            .year(2, Some(2020))
            .stream(1002, "dub", "https://cdn.example/m/1002/master.m3u8")
            .stream(2001, "dub", "https://cdn.example/m/2001/master.m3u8")
            .stream_from(
                2002,
                "dub",
                crate::scraper::table_provider::Answer::fails(|| AniError::NoResults),
            ),
    );
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"$*\" >> {}\n{}\nexit 0",
            crate::stub_file::sh_quote(&log),
            writes_its_output("video")
        ),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "The Show",
        "episode": "1-2",
        "mode": "dub",
        "episode_count": 2,
        "year": 2020,
        "subtype": "TV",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    download_with_tools(&state, &args, &path_env, |_| {})
        .await
        .expect("both episodes download, each from a copy that carries it");
    let calls = std::fs::read_to_string(&log).expect("the tool ran");
    assert!(
        calls.contains("/m/2001/"),
        "episode 1 from the uncensored copy: {calls}"
    );
    assert!(
        calls.contains("/m/1002/"),
        "episode 2 from the plain copy: {calls}"
    );
    // Each file is named after the version that served it.
    assert!(
        dest.path()
            .join("The Show")
            .join("The Show (Uncensored) Episode 1.mp4")
            .exists(),
        "episode 1 named for the uncensored copy that served it"
    );
    assert!(
        dest.path()
            .join("The Show")
            .join("The Show Episode 2.mp4")
            .exists(),
        "episode 2 named for the plain copy that served it"
    );
}

/// A range whose first episode only the plain copy dubs keeps the
/// version it names for the episodes after it: the second, dubbed in
/// both copies, comes from the uncensored one.
#[cfg(unix)]
#[tokio::test]
async fn a_range_keeps_its_version_after_one_episode_falls_through() {
    use crate::scraper::table_provider::listing_of;
    let card = |slug: &str, title: &str| crate::scraper::provider::BrowseHit {
        slug: slug.into(),
        title: title.into(),
        kind: Some("TV".into()),
        jname: None,
    };
    let server = std::sync::Arc::new(
        TableProvider::new()
            .search_default(vec![
                card("the-show-1", "The Show"),
                card("the-show-2", "The Show (Uncensored)"),
            ])
            .listing(1, listing_of(1, 2))
            .listing(2, listing_of(2, 2))
            .year(1, Some(2020))
            .year(2, Some(2020))
            .stream(1001, "dub", "https://cdn.example/m/1001/master.m3u8")
            .stream(1002, "dub", "https://cdn.example/m/1002/master.m3u8")
            .stream_from(
                2001,
                "dub",
                crate::scraper::table_provider::Answer::fails(|| AniError::NoResults),
            )
            .stream(2002, "dub", "https://cdn.example/m/2002/master.m3u8"),
    );
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let log = dest.path().join("calls.log");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"$*\" >> {}\n{}\nexit 0",
            crate::stub_file::sh_quote(&log),
            writes_its_output("video")
        ),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "The Show",
        "episode": "1-2",
        "mode": "dub",
        "episode_count": 2,
        "year": 2020,
        "subtype": "TV",
        "kitsu_id": "777",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    download_with_tools(&state, &args, &path_env, |_| {})
        .await
        .expect("both episodes download");
    let calls = std::fs::read_to_string(&log).expect("the tool ran");
    assert!(
        calls.contains("/m/1001/"),
        "episode 1 from the plain copy: {calls}"
    );
    assert!(
        calls.contains("/m/2002/"),
        "episode 2 from the uncensored copy: {calls}"
    );
    // The first episode's file is named after the copy that served it,
    // not the version the range was asked for.
    assert!(
        dest.path()
            .join("The Show")
            .join("The Show Episode 1.mp4")
            .exists(),
        "episode 1 named for the plain copy that served it"
    );
    assert!(
        dest.path()
            .join("The Show")
            .join("The Show (Uncensored) Episode 2.mp4")
            .exists(),
        "episode 2 named for the uncensored copy that served it"
    );
    // The show's availability row says the copy that served the first
    // episode carries the dub, as a play's and a single download's do.
    let row: crate::commands::availability::AvailabilityResponse = serde_json::from_str(
        &crate::cache::meta_cache_get(
            &state.cache_pool,
            &crate::commands::availability::cache_key("777", "dub"),
        )
        .expect("read")
        .expect("a row"),
    )
    .expect("row");
    let standard = row
        .versions
        .iter()
        .find(|v| v.kind == crate::commands::play_native_versions::VersionKind::Standard)
        .expect("the plain copy among the versions");
    assert_eq!(standard.has_mode, Some(true));
}

#[cfg(unix)]
#[tokio::test]
async fn a_download_of_a_stitched_show_puts_its_former_tag_stamp_right() {
    // A history row from before stamped the stitched recap's slot 2
    // "2.5". A download of any episode pays for the listing, where
    // slot 2 is "1.5", and puts the stamp right as a play would.
    use crate::commands::play_native_test_provider::{stitched_recap, STITCHED, STITCHED_SLUG};
    let server = std::sync::Arc::new(stitched_recap());
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let key = crate::scraper::provider::ShowKey::new(
        crate::scraper::provider::Provider::id(server.as_ref()),
        STITCHED_SLUG,
    )
    .to_string();
    crate::commands::numbering_offset::put_display(&state, &key, 0, 2, "2.5");
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("video")),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": STITCHED,
        "episode": "5",
        "mode": "sub",
        "episode_count": 12,
        "year": 2026,
        "subtype": "ONA",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {})
        .await
        .expect("downloaded");
    assert_eq!(
        crate::commands::numbering_offset::display_stamp(&state, &key),
        Some((2, "1.5".to_string()))
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_range_download_of_a_stitched_show_puts_its_former_tag_stamp_right() {
    use crate::commands::play_native_test_provider::{stitched_recap, STITCHED, STITCHED_SLUG};
    let server = std::sync::Arc::new(stitched_recap());
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let key = crate::scraper::provider::ShowKey::new(
        crate::scraper::provider::Provider::id(server.as_ref()),
        STITCHED_SLUG,
    )
    .to_string();
    crate::commands::numbering_offset::put_display(&state, &key, 0, 2, "2.5");
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("video")),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": STITCHED,
        "episode": "4-5",
        "mode": "sub",
        "episode_count": 12,
        "year": 2026,
        "subtype": "ONA",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {})
        .await
        .expect("downloaded");
    assert_eq!(
        crate::commands::numbering_offset::display_stamp(&state, &key),
        Some((2, "1.5".to_string()))
    );
}

#[cfg(unix)]
async fn download_stitched(episode: &str, dest: &std::path::Path, ran: &std::path::Path) {
    use crate::commands::play_native_test_provider::{stitched_recap, STITCHED};
    let server = std::sync::Arc::new(stitched_recap());
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let bin = tempfile::tempdir().expect("bin");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "echo ran >> {ran}\n{writer}\nexit 0",
            ran = crate::stub_file::sh_quote(ran),
            writer = writes_its_output("video")
        ),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": STITCHED,
        "episode": episode,
        "mode": "sub",
        "episode_count": 12,
        "year": 2026,
        "subtype": "ONA",
        "download_dir": dest.to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {})
        .await
        .expect("downloaded");
}

#[cfg(unix)]
#[tokio::test]
async fn a_recap_downloaded_under_the_number_an_earlier_version_gave_it_is_that_episode() {
    // The stitched recap is "1.5" now; an earlier version called it
    // "2.5", and its download is in the folder under that name. A
    // download of "1.5" finds it there rather than fetching a copy.
    let dest = tempfile::tempdir().expect("dest");
    let ran = dest.path().join("ran");
    let earlier = dest.path().join("Stitched Show Episode 2.5.mp4");
    std::fs::write(&earlier, b"already here").expect("stage the episode");
    download_stitched("1.5", dest.path(), &ran).await;
    assert!(!ran.exists(), "no tool runs for an episode in the folder");
    assert!(!dest.path().join("Stitched Show Episode 1.5.mp4").exists());
    assert_eq!(
        std::fs::read_to_string(&earlier).ok().as_deref(),
        Some("already here")
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_download_asked_for_by_a_former_number_is_named_for_the_episode_it_is() {
    // Asked for "2.5" — a history row from before — the download is
    // the recap, and is named for it as it is numbered now.
    let dest = tempfile::tempdir().expect("dest");
    let ran = dest.path().join("ran");
    download_stitched("2.5", dest.path(), &ran).await;
    assert!(dest
        .path()
        .join("Stitched Show")
        .join("Stitched Show Episode 1.5.mp4")
        .exists());
    assert!(!dest
        .path()
        .join("Stitched Show")
        .join("Stitched Show Episode 2.5.mp4")
        .exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_file_under_a_former_number_another_row_carries_now_is_not_the_episode() {
    // The opening recap was "2.5" before; "Episode 2.5" in the folder
    // may be the recap the listing tags "2.5" now, so a download of
    // "1.5" fetches its own.
    use crate::commands::play_native_test_provider::{stitched_shared_former, STITCHED};
    let server = std::sync::Arc::new(stitched_shared_former());
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let dest = tempfile::tempdir().expect("dest");
    let other = dest.path().join("Stitched Show Episode 2.5.mp4");
    std::fs::write(&other, b"the other recap").expect("stage");
    let bin = tempfile::tempdir().expect("bin");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("video")),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": STITCHED,
        "episode": "1.5",
        "mode": "sub",
        "episode_count": 12,
        "year": 2026,
        "subtype": "ONA",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {})
        .await
        .expect("downloaded");
    assert!(dest
        .path()
        .join("Stitched Show")
        .join("Stitched Show Episode 1.5.mp4")
        .exists());
}

/// A download whose numbering repair stands behind the availability
/// row it caches: a probe that takes the fresh row fetches no listing,
/// so a stamp still naming a former tag would stay as it is.
#[cfg(unix)]
async fn a_download_caches_availability_behind_its_repair(episode: &str) {
    use crate::commands::play_native_test_provider::{
        assert_rows_landed_after_the_repair, stamps_as_rows_land, stitched_recap, STITCHED,
        STITCHED_SLUG,
    };
    let server = std::sync::Arc::new(stitched_recap());
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let key = crate::scraper::provider::ShowKey::new(
        crate::scraper::provider::Provider::id(server.as_ref()),
        STITCHED_SLUG,
    )
    .to_string();
    crate::commands::numbering_offset::put_display(&state, &key, 0, 2, "2.5");
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("video")),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": STITCHED,
        "episode": episode,
        "mode": "sub",
        "episode_count": 12,
        "year": 2026,
        "subtype": "ONA",
        "kitsu_id": "77",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let (_observing, seen) = stamps_as_rows_land(&state, &key, &["availability:"]);
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {})
        .await
        .expect("downloaded");
    let after = crate::commands::numbering_offset::display_stamp(&state, &key);
    assert_eq!(
        after,
        Some((2, "1.5".to_string())),
        "the download repaired the stamp"
    );
    assert_rows_landed_after_the_repair(&seen, &["availability:"], &after);
}

#[cfg(unix)]
#[tokio::test]
async fn a_download_puts_the_numbering_right_before_it_caches_availability() {
    a_download_caches_availability_behind_its_repair("5").await;
}

#[cfg(unix)]
#[tokio::test]
async fn a_range_download_puts_the_numbering_right_before_it_caches_availability() {
    a_download_caches_availability_behind_its_repair("4-5").await;
}

/// A range of a season listed twice, whose recap an earlier version
/// tagged "24.5": each copy's stamp names the recap as the listing does
/// now, whichever copy the range plays.
#[cfg(unix)]
#[tokio::test]
async fn a_range_download_puts_every_copys_stamp_right() {
    use crate::commands::play_native_versions::numbering_tests::{
        two_cumulative_copies, PLAIN, TITLE, UNCUT,
    };
    let server = std::sync::Arc::new(two_cumulative_copies());
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let key = |slug: &str| {
        crate::scraper::provider::ShowKey::new(
            crate::scraper::provider::Provider::id(server.as_ref()),
            slug,
        )
        .to_string()
    };
    for slug in [PLAIN, UNCUT] {
        crate::commands::numbering_offset::put_display(&state, &key(slug), 12, 1, "24.5");
    }
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("video")),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": TITLE,
        "episode": "1-2",
        "mode": "sub",
        "episode_count": 2,
        "year": 2026,
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {})
        .await
        .expect("downloaded");
    for slug in [UNCUT, PLAIN] {
        assert_eq!(
            crate::commands::numbering_offset::display_stamp(&state, &key(slug)),
            Some((1, "12.5".to_string())),
            "{slug}: the stamp names the recap by its tag now"
        );
    }
}

/// A download of one episode of a season listed twice puts every
/// copy's stamp right, as a range does.
#[cfg(unix)]
#[tokio::test]
async fn a_download_puts_every_copys_stamp_right() {
    use crate::commands::play_native_versions::numbering_tests::{
        two_cumulative_copies, PLAIN, TITLE, UNCUT,
    };
    let server = std::sync::Arc::new(two_cumulative_copies());
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, &server);
    let key = |slug: &str| {
        crate::scraper::provider::ShowKey::new(
            crate::scraper::provider::Provider::id(server.as_ref()),
            slug,
        )
        .to_string()
    };
    for slug in [PLAIN, UNCUT] {
        crate::commands::numbering_offset::put_display(&state, &key(slug), 12, 1, "24.5");
    }
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!("{}\nexit 0", writes_its_output("video")),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": TITLE,
        "episode": "1",
        "mode": "sub",
        "episode_count": 2,
        "year": 2026,
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {})
        .await
        .expect("downloaded");
    for slug in [UNCUT, PLAIN] {
        assert_eq!(
            crate::commands::numbering_offset::display_stamp(&state, &key(slug)),
            Some((1, "12.5".to_string())),
            "{slug}: the stamp names the recap by its tag now"
        );
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_stream_that_is_not_an_http_url_is_refused_before_any_tool_runs() {
    // yt-dlp takes the stream as a bare argument among its options; a
    // value from the provider's answer such as `--exec=…` would read
    // as one.
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let ran = bin.path().join("ran");
    let touch = format!("touch '{}'\nexit 0", ran.display());
    stage_tool(bin.path(), "yt-dlp", &touch);
    stage_tool(bin.path(), "ffmpeg", &touch);
    let got = spawn_download_tool(
        &StreamSource {
            master_url: "--exec=touch /tmp/x".into(),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
        },
        dest.path(),
        "Show Episode 2",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |_l: &str| {},
    )
    .await;
    assert!(matches!(got, Err(AniError::ParseFailed { .. })), "{got:?}");
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(!ran.exists(), "no download tool may have run");
}

// ── one folder per show ─────────────────────────────────────────────

/// A provider with one show, `title`, whose episodes 1 and 2 stream in
/// sub, the second with an English sidecar track at `subs`.
#[cfg(unix)]
fn show_with_two_episodes(slug: &str, title: &str, subs: &str) -> std::sync::Arc<TableProvider> {
    let id = crate::scraper::provider::slug_numeric_id(slug).expect("slug");
    let (one, two) = (id * 100 + 1, id * 100 + 2);
    std::sync::Arc::new(
        TableProvider::one_show("", (slug, title), &[(one, 1), (two, 2)], &[], "")
            .stream(
                one,
                "sub",
                &format!("https://cdn.example/m/{one}/master.m3u8"),
            )
            .stream_from(
                two,
                "sub",
                StreamSource {
                    master_url: format!("https://cdn.example/m/{two}/master.m3u8"),
                    referer: None,
                    subtitles: vec![crate::scraper::provider::SubtitleTrack {
                        lang: "en".into(),
                        label: "English".into(),
                        default: true,
                        url: subs.to_string(),
                    }],
                    separate_audio: false,
                },
            ),
    )
}

/// Download `episode` of the one show `server` lists into `chosen`,
/// with a yt-dlp that writes its output and logs each run to `ran`.
#[cfg(unix)]
async fn download_into(
    server: &std::sync::Arc<TableProvider>,
    title: &str,
    episode: &str,
    chosen: &std::path::Path,
    ran: &std::path::Path,
) -> DownloadResponse {
    let td = tempfile::tempdir().expect("td");
    let state = native_test_state(&td, server);
    let bin = tempfile::tempdir().expect("bin");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "echo ran >> {ran}\n{writer}\nexit 0",
            ran = crate::stub_file::sh_quote(ran),
            writer = writes_its_output("video")
        ),
    );
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": title,
        "episode": episode,
        "mode": "sub",
        "download_dir": chosen.to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(&state, &args, &bin.path().display().to_string(), |_p| {})
        .await
        .expect("downloaded")
}

/// Every entry under `dir`, as paths relative to it, sorted — hidden
/// ones included, so a scratch file or a lock folder a finished
/// download left behind is part of the layout it is checked against.
#[cfg(unix)]
fn tree(dir: &std::path::Path) -> Vec<String> {
    fn walk(root: &std::path::Path, at: &std::path::Path, out: &mut Vec<String>) {
        for entry in std::fs::read_dir(at).expect("read").flatten() {
            let path = entry.path();
            let rel = path.strip_prefix(root).expect("under root");
            out.push(rel.to_string_lossy().into_owned());
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                walk(root, &path, out);
            }
        }
    }
    let mut out = Vec::new();
    walk(dir, dir, &mut out);
    out.sort();
    out
}

#[cfg(unix)]
#[tokio::test]
async fn each_show_downloads_into_a_folder_of_its_own_with_its_sidecars() {
    // Two episodes of one show and one of another, into one chosen
    // folder: each show gets a folder named for it, each episode and
    // its sidecar go in its show's folder, and the dock's "open folder"
    // is handed the show's folder.
    use wiremock::matchers::{method, path as wm_path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    let subs = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/en.vtt"))
        .respond_with(ResponseTemplate::new(200).set_body_string("WEBVTT\n"))
        .mount(&subs)
        .await;
    let subs_url = format!("{}/en.vtt", subs.uri());
    let chosen = tempfile::tempdir().expect("chosen");
    let logs = tempfile::tempdir().expect("logs");
    let ran = logs.path().join("ran");
    let rezero = show_with_two_episodes("rezero-31", "Re:Zero", &subs_url);
    let frieren = show_with_two_episodes("frieren-32", "Frieren", &subs_url);

    let first = download_into(&rezero, "Re:Zero", "1", chosen.path(), &ran).await;
    let second = download_into(&rezero, "Re:Zero", "2", chosen.path(), &ran).await;
    let other = download_into(&frieren, "Frieren", "1", chosen.path(), &ran).await;

    assert_eq!(
        tree(chosen.path()),
        vec![
            "Frieren",
            "Frieren/Frieren Episode 1.mp4",
            "Re - Zero",
            "Re - Zero/Re - Zero Episode 1.mp4",
            "Re - Zero/Re - Zero Episode 2.en.vtt",
            "Re - Zero/Re - Zero Episode 2.mp4",
        ]
    );
    let folder = |name: &str| chosen.path().join(name).to_string_lossy().into_owned();
    assert_eq!(first.dest_dir, folder("Re - Zero"));
    assert_eq!(second.dest_dir, folder("Re - Zero"));
    assert_eq!(other.dest_dir, folder("Frieren"));
}

#[cfg(unix)]
#[tokio::test]
async fn an_episode_an_earlier_version_left_in_the_chosen_folder_stays_and_is_already_here() {
    // Before show folders, episodes landed straight in the chosen
    // folder. That file is the episode: it is not moved or copied, no
    // tool runs, and "open folder" opens the folder it is in. The next
    // episode goes in the show's folder.
    let chosen = tempfile::tempdir().expect("chosen");
    let logs = tempfile::tempdir().expect("logs");
    let ran = logs.path().join("ran");
    let earlier = chosen.path().join("Frieren Episode 1.mp4");
    std::fs::write(&earlier, b"kept").expect("seed");
    let server = show_with_two_episodes("frieren-33", "Frieren", "https://subs.invalid/en.vtt");

    let found = download_into(&server, "Frieren", "1", chosen.path(), &ran).await;
    assert!(!ran.exists(), "no tool runs for an episode already there");
    assert_eq!(found.dest_dir, chosen.path().to_string_lossy());
    assert_eq!(std::fs::read(&earlier).expect("still there"), b"kept");
    assert_eq!(tree(chosen.path()), vec!["Frieren Episode 1.mp4"]);

    let next = download_into(&server, "Frieren", "2", chosen.path(), &ran).await;
    assert_eq!(
        next.dest_dir,
        chosen.path().join("Frieren").to_string_lossy()
    );
    assert!(chosen
        .path()
        .join("Frieren/Frieren Episode 2.mp4")
        .is_file());
}

#[cfg(unix)]
#[tokio::test]
async fn a_range_download_goes_in_the_shows_folder_and_opens_it() {
    let server = stub_range_show();
    let chosen = tempfile::tempdir().expect("chosen");
    let logs = tempfile::tempdir().expect("logs");
    let ran = logs.path().join("ran");
    // Episode 1 from before show folders, in the chosen folder.
    std::fs::write(chosen.path().join("Range Show Episode 1.mp4"), b"kept").expect("seed");
    let got = download_into(&server, "Range Show", "1-2", chosen.path(), &ran).await;
    assert_eq!(
        got.dest_dir,
        chosen.path().join("Range Show").to_string_lossy(),
        "the reveal opens the show's folder, where the new episode went"
    );
    assert_eq!(
        tree(chosen.path()),
        vec![
            "Range Show",
            "Range Show Episode 1.mp4",
            "Range Show/Range Show Episode 2.mp4",
        ]
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_range_whose_every_episode_was_already_there_opens_the_chosen_folder() {
    let server = stub_range_show();
    let chosen = tempfile::tempdir().expect("chosen");
    let logs = tempfile::tempdir().expect("logs");
    let ran = logs.path().join("ran");
    for ep in [1, 2] {
        std::fs::write(
            chosen.path().join(format!("Range Show Episode {ep}.mp4")),
            b"kept",
        )
        .expect("seed");
    }
    let got = download_into(&server, "Range Show", "1-2", chosen.path(), &ran).await;
    assert!(!ran.exists(), "nothing to fetch");
    assert_eq!(got.dest_dir, chosen.path().to_string_lossy());
    assert!(
        !chosen.path().join("Range Show").exists(),
        "no empty show folder"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_download_into_a_show_folder_sweeps_the_locks_earlier_versions_left_in_the_chosen_one() {
    // Every version before show folders took its lock beside a flat
    // episode, so their leftovers sit in the chosen folder's lock
    // directory, which a download into a show's folder never locks in.
    // The first download into a chosen folder sweeps it all the same.
    for episode in ["1", "1-2"] {
        let chosen = tempfile::tempdir().expect("chosen");
        let logs = tempfile::tempdir().expect("logs");
        let ran = logs.path().join("ran");
        let locks = chosen.path().join(".ani-gui-locks");
        std::fs::create_dir(&locks).expect("lock dir");
        std::fs::write(locks.join("Old Show Episode 3.mp4"), b"").expect("leftover");
        let server = show_with_two_episodes(
            if episode == "1" {
                "sweep-show-34"
            } else {
                "sweep-range-35"
            },
            "Sweep Show",
            "https://subs.invalid/en.vtt",
        );
        download_into(&server, "Sweep Show", episode, chosen.path(), &ran).await;
        assert!(
            !locks.exists(),
            "{episode}: the earlier version's leftover and its directory are gone: {:?}",
            tree(chosen.path())
        );
        assert!(chosen
            .path()
            .join("Sweep Show/Sweep Show Episode 1.mp4")
            .is_file());
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_download_sweeps_the_scratch_earlier_versions_left_in_the_chosen_and_show_folders() {
    // Versions up to 0.18.0 wrote a transfer's scratch beside the
    // episode, and a quit that ended the backend outright left it in
    // view on Windows. A download into a folder removes those more than
    // a day old, in the chosen folder and in the show's; one written
    // since stays, as does everything else.
    let stale = std::time::SystemTime::now() - std::time::Duration::from_secs(3 * 24 * 60 * 60);
    let fresh = std::time::SystemTime::now();
    let hex = "0123456789abcdef0123456789abcdef";
    let write_at = |path: &std::path::Path, at: std::time::SystemTime| {
        std::fs::write(path, b"most of an episode").expect("seed");
        std::fs::File::options()
            .write(true)
            .open(path)
            .expect("open")
            .set_modified(at)
            .expect("mtime");
    };
    for (episode, slug) in [("1", "old-scratch-36"), ("1-2", "old-scratch-range-37")] {
        let chosen = tempfile::tempdir().expect("chosen");
        let logs = tempfile::tempdir().expect("logs");
        let ran = logs.path().join("ran");
        let show = chosen.path().join("Sweep Show");
        std::fs::create_dir(&show).expect("show folder");
        let in_chosen = chosen
            .path()
            .join(format!(".ani-gui-77-{hex}.part.mp4.part"));
        let in_show = show.join(format!(".ani-gui-78-{hex}.part.vtt"));
        let recent = chosen
            .path()
            .join(format!(".ani-gui-79-{hex}.part.mp4.ytdl"));
        write_at(&in_chosen, stale);
        write_at(&in_show, stale);
        write_at(&recent, fresh);
        let server = show_with_two_episodes(slug, "Sweep Show", "https://subs.invalid/en.vtt");
        download_into(&server, "Sweep Show", episode, chosen.path(), &ran).await;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
        while in_chosen.exists() || in_show.exists() {
            assert!(
                tokio::time::Instant::now() < deadline,
                "{episode}: the leftovers are gone: {:?}",
                tree(chosen.path())
            );
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(
            recent.exists(),
            "{episode}: one written within the day stays"
        );
        assert!(show.join("Sweep Show Episode 1.mp4").is_file());
    }
}
