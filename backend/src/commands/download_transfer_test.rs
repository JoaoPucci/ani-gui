use super::*;
use crate::scraper::provider::{StreamSource, SubtitleTrack};
use wiremock::matchers::{method, path as wm_path};
use wiremock::{Mock, MockServer, Respond, ResponseTemplate};

/// Serves a track only while the flag file is absent: a signed URL
/// that expires the moment the transfer finishes, which is what the
/// stub tool marks by creating the flag.
struct UntilFlag(std::path::PathBuf);

impl Respond for UntilFlag {
    fn respond(&self, _: &wiremock::Request) -> ResponseTemplate {
        if self.0.exists() {
            ResponseTemplate::new(403)
        } else {
            ResponseTemplate::new(200).set_body_string("WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n")
        }
    }
}

#[cfg(unix)]
fn stage_tool(dir: &std::path::Path, script: &str) -> String {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join("yt-dlp");
    // Writes `video` to the path that follows `-o`, read as yt-dlp reads
    // its output template: every `%%` a single `%`. That is where a real
    // downloader puts its output.
    let writes_output = "prev=\"\"\nfor a in \"$@\"; do if [ \"$prev\" = \"-o\" ]; then a=$(printf '%s' \"$a\" | sed 's/%%/%/g'); printf 'video' > \"$a\"; fi; prev=\"$a\"; done";
    std::fs::write(
        &p,
        format!("#!/bin/sh\n{script}\n{writes_output}\nexit 0\n"),
    )
    .expect("stub");
    let mut perms = std::fs::metadata(&p).expect("meta").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&p, perms).expect("chmod");
    dir.display().to_string()
}

fn track(server: &MockServer) -> SubtitleTrack {
    SubtitleTrack {
        lang: "en".into(),
        label: "English".into(),
        default: true,
        url: format!("{}/subs/en.vtt", server.uri()),
    }
}

fn source(server: &MockServer) -> StreamSource {
    StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: Some("https://embed.example/".into()),
        subtitles: vec![track(server)],
        separate_audio: false,
    }
}

/// A provider's subtitle URLs are signed and expire on their own,
/// and a transfer can run for an hour. Fetched after the transfer,
/// every track of a long download could be refused and the episode
/// would land without the subtitles it was resolved with. The
/// sidecar phase runs beside the transfer, so the track is asked for
/// while its URL is as fresh as the stream's.
#[cfg(unix)]
#[tokio::test]
async fn sidecars_are_fetched_while_the_transfer_runs() {
    let server = MockServer::start().await;
    let dest = tempfile::tempdir().expect("dest");
    let flag = dest.path().join("transfer-finished");
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .respond_with(UntilFlag(flag.clone()))
        .mount(&server)
        .await;
    let bin = tempfile::tempdir().expect("bin");
    let path_env = stage_tool(
        bin.path(),
        &format!("sleep 2\ntouch {}", crate::stub_file::sh_quote(&flag)),
    );
    let written = transfer_with_sidecars(
        &reqwest::Client::new(),
        &crate::proxy::host_budget::HostBudget::fresh(),
        &source(&server),
        dest.path(),
        "Show Episode 1",
        Some("best"),
        &path_env,
        std::time::Duration::from_secs(30),
        &mut |_| {},
        &super::super::download_pacing::Pacing::never(),
        "",
        None,
    )
    .await
    .expect("the transfer completes");
    assert!(
        dest.path().join("Show Episode 1.mp4").exists(),
        "the media is published"
    );
    assert_eq!(
        written,
        vec![dest.path().join("Show Episode 1.en.vtt")],
        "the track was fetched before the transfer finished, so it landed"
    );
}

/// A transfer that fails ends the phase: the error surfaces without
/// waiting on a track that is stalling, and an unfinished sidecar is
/// not left behind.
#[cfg(unix)]
#[tokio::test]
async fn a_failed_transfer_does_not_wait_on_a_stalling_track() {
    let server = MockServer::start().await;
    let dest = tempfile::tempdir().expect("dest");
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string("WEBVTT\n")
                .set_delay(std::time::Duration::from_secs(20)),
        )
        .mount(&server)
        .await;
    let bin = tempfile::tempdir().expect("bin");
    let path_env = stage_tool(bin.path(), "exit 1");
    let started = std::time::Instant::now();
    transfer_with_sidecars(
        &reqwest::Client::new(),
        &crate::proxy::host_budget::HostBudget::fresh(),
        &source(&server),
        dest.path(),
        "Show Episode 1",
        Some("best"),
        &path_env,
        std::time::Duration::from_secs(30),
        &mut |_| {},
        &super::super::download_pacing::Pacing::never(),
        "",
        None,
    )
    .await
    .expect_err("the transfer failed");
    assert!(
        started.elapsed() < std::time::Duration::from_secs(10),
        "the failure surfaces without waiting out the track"
    );
    assert!(
        !dest.path().join("Show Episode 1.en.vtt").exists(),
        "no sidecar is left behind a failed transfer"
    );
}

fn second_track(server: &MockServer) -> SubtitleTrack {
    SubtitleTrack {
        lang: "pt".into(),
        label: "Português".into(),
        default: false,
        url: format!("{}/subs/pt.vtt", server.uri()),
    }
}

/// Every entry in `dir` whose name ends in `.vtt` — the sidecars at
/// their names — and anything left in the working folder beside them,
/// where a subtitle's scratch lives, listed under the folder's name.
fn vtt_entries(dir: &std::path::Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .expect("dest")
        .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".vtt"))
        .collect();
    let parts = super::super::download::parts::parts_dir(dir);
    if let Ok(left) = std::fs::read_dir(&parts) {
        let folder = parts.file_name().map(|n| n.to_string_lossy().into_owned());
        for e in left.flatten() {
            names.push(format!(
                "{}/{}",
                folder.as_deref().unwrap_or_default(),
                e.file_name().to_string_lossy()
            ));
        }
    }
    names.sort();
    names
}

/// A track can land before the transfer fails, since the two run
/// side by side. A sidecar left beside a failed download is one the
/// next attempt keeps as the user's own and refuses to refresh, so
/// nothing this transfer fetched stays at a name once the transfer
/// has failed — while a file the user had at a track's name before
/// the download is not this transfer's to touch.
#[cfg(unix)]
#[tokio::test]
async fn a_failed_transfer_leaves_no_sidecar_it_fetched() {
    let server = MockServer::start().await;
    let dest = tempfile::tempdir().expect("dest");
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .respond_with(
            ResponseTemplate::new(200).set_body_string("WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n"),
        )
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(wm_path("/subs/pt.vtt"))
        .respond_with(
            ResponseTemplate::new(200).set_body_string("WEBVTT\n\n00:00.000 --> 00:01.000\noi\n"),
        )
        .mount(&server)
        .await;
    let users_own = dest.path().join("Show Episode 1.pt.vtt");
    std::fs::write(&users_own, "WEBVTT\n\ncorrected by hand\n").expect("user file");
    let mut source = source(&server);
    source.subtitles.push(second_track(&server));
    let bin = tempfile::tempdir().expect("bin");
    let path_env = stage_tool(bin.path(), "sleep 2\nexit 1");
    transfer_with_sidecars(
        &reqwest::Client::new(),
        &crate::proxy::host_budget::HostBudget::fresh(),
        &source,
        dest.path(),
        "Show Episode 1",
        Some("best"),
        &path_env,
        std::time::Duration::from_secs(30),
        &mut |_| {},
        &super::super::download_pacing::Pacing::never(),
        "",
        None,
    )
    .await
    .expect_err("the transfer failed");
    assert_eq!(
        vtt_entries(dest.path()),
        vec!["Show Episode 1.pt.vtt".to_string()],
        "the fetched track is gone, no scratch remains, the user's file stays"
    );
    assert_eq!(
        std::fs::read_to_string(&users_own).expect("user file"),
        "WEBVTT\n\ncorrected by hand\n",
        "a file the user had at the name is not this transfer's to touch"
    );
}

/// A sidecar takes its name only beside a transfer that succeeded:
/// while the tool is still running, a track that has arrived waits
/// in its scratch, and the name is filled once the media is there.
#[cfg(unix)]
#[tokio::test]
async fn a_sidecar_takes_its_name_only_once_the_transfer_has_succeeded() {
    let server = MockServer::start().await;
    let dest = tempfile::tempdir().expect("dest");
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .respond_with(
            ResponseTemplate::new(200).set_body_string("WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n"),
        )
        .mount(&server)
        .await;
    let name = dest.path().join("Show Episode 1.en.vtt");
    let seen_early = dest.path().join("sidecar-seen-during-transfer");
    let bin = tempfile::tempdir().expect("bin");
    // The tool looks for the sidecar at its name after the track has
    // had time to land, and marks it if it is already there.
    let path_env = stage_tool(
        bin.path(),
        &format!(
            "sleep 2\nif [ -e {} ]; then touch {}; fi",
            crate::stub_file::sh_quote(&name),
            crate::stub_file::sh_quote(&seen_early)
        ),
    );
    let written = transfer_with_sidecars(
        &reqwest::Client::new(),
        &crate::proxy::host_budget::HostBudget::fresh(),
        &source(&server),
        dest.path(),
        "Show Episode 1",
        Some("best"),
        &path_env,
        std::time::Duration::from_secs(30),
        &mut |_| {},
        &super::super::download_pacing::Pacing::never(),
        "",
        None,
    )
    .await
    .expect("the transfer completes");
    assert!(
        !seen_early.exists(),
        "the name was not taken while the transfer was still running"
    );
    assert_eq!(written, vec![name.clone()]);
    assert_eq!(
        vtt_entries(dest.path()),
        vec!["Show Episode 1.en.vtt".to_string()],
        "the sidecar is at its name and no scratch remains"
    );
}

/// A tool can exit cleanly having written nothing. That fails the
/// transfer, and a sidecar installed beside no media is one the next
/// attempt keeps as the user's own and cannot refresh: the staged
/// tracks are installed only once the episode is at its name, and
/// with nothing there they drop with their scratches and the names
/// stay free.
#[cfg(unix)]
#[tokio::test]
async fn a_tool_that_writes_nothing_installs_no_sidecar() {
    let server = MockServer::start().await;
    let dest = tempfile::tempdir().expect("dest");
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .respond_with(
            ResponseTemplate::new(200).set_body_string("WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n"),
        )
        .mount(&server)
        .await;
    let bin = tempfile::tempdir().expect("bin");
    // Exits before the stub's output line runs: a clean exit with
    // nothing at the output path.
    let path_env = stage_tool(bin.path(), "sleep 1\nexit 0");
    let failed = transfer_with_sidecars(
        &reqwest::Client::new(),
        &crate::proxy::host_budget::HostBudget::fresh(),
        &source(&server),
        dest.path(),
        "Show Episode 1",
        Some("best"),
        &path_env,
        std::time::Duration::from_secs(30),
        &mut |_| {},
        &super::super::download_pacing::Pacing::never(),
        "",
        None,
    )
    .await;
    assert!(
        matches!(
            failed,
            Err(crate::error::AniError::Scraper {
                failure: crate::error::DownloadToolFailure::Exited
            })
        ),
        "a tool that writes nothing fails the transfer: {failed:?}"
    );
    assert!(
        !dest.path().join("Show Episode 1.mp4").exists(),
        "nothing was published"
    );
    assert_eq!(
        vtt_entries(dest.path()),
        Vec::<String>::new(),
        "the fetched track is gone, no scratch remains, the name is free"
    );
}

/// The episode already at its name ends the transfer before a tool
/// is spawned, and the sidecars still land beside it: the media is
/// there, whoever put it there.
#[cfg(unix)]
#[tokio::test]
async fn sidecars_install_beside_an_episode_already_at_its_name() {
    let server = MockServer::start().await;
    let dest = tempfile::tempdir().expect("dest");
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .respond_with(
            ResponseTemplate::new(200).set_body_string("WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n"),
        )
        .mount(&server)
        .await;
    let media = dest.path().join("Show Episode 1.mp4");
    std::fs::write(&media, "video from an earlier download").expect("media");
    let bin = tempfile::tempdir().expect("bin");
    let ran = dest.path().join("tool-ran");
    let path_env = stage_tool(
        bin.path(),
        &format!("touch {}", crate::stub_file::sh_quote(&ran)),
    );
    let written = transfer_with_sidecars(
        &reqwest::Client::new(),
        &crate::proxy::host_budget::HostBudget::fresh(),
        &source(&server),
        dest.path(),
        "Show Episode 1",
        Some("best"),
        &path_env,
        std::time::Duration::from_secs(30),
        &mut |_| {},
        &super::super::download_pacing::Pacing::never(),
        "",
        None,
    )
    .await
    .expect("having the episode already is not a failure");
    assert!(
        !ran.exists(),
        "no tool is spawned for an episode already here"
    );
    assert_eq!(
        std::fs::read_to_string(&media).expect("media"),
        "video from an earlier download",
        "the episode at its name is untouched"
    );
    assert_eq!(
        written,
        vec![dest.path().join("Show Episode 1.en.vtt")],
        "the sidecar lands beside the episode that is there"
    );
}

/// Records when each request arrived and answers it after a delay.
struct Arrivals {
    seen: std::sync::Arc<std::sync::Mutex<Vec<std::time::Instant>>>,
    delay: std::time::Duration,
}

impl Respond for Arrivals {
    fn respond(&self, _: &wiremock::Request) -> ResponseTemplate {
        self.seen
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(std::time::Instant::now());
        ResponseTemplate::new(200)
            .set_body_string("WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n")
            .set_delay(self.delay)
    }
}

/// Beside live playback the tracks are fetched one at a time, so the
/// host's line never holds more than one of them ahead of the
/// player's next request: with two tracks each answered after a
/// delay, the second is asked for only once the first has answered.
#[cfg(unix)]
#[tokio::test]
async fn sidecars_beside_live_playback_are_fetched_one_at_a_time() {
    let server = MockServer::start().await;
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let delay = std::time::Duration::from_millis(300);
    for lang in ["en", "es"] {
        Mock::given(method("GET"))
            .and(wm_path(format!("/subs/{lang}.vtt")))
            .respond_with(Arrivals {
                seen: std::sync::Arc::clone(&seen),
                delay,
            })
            .mount(&server)
            .await;
    }
    let mut source = source(&server);
    source.subtitles.push(SubtitleTrack {
        lang: "es".into(),
        label: "Español".into(),
        default: false,
        url: format!("{}/subs/es.vtt", server.uri()),
    });
    let dest = tempfile::tempdir().expect("dest");
    let bin = tempfile::tempdir().expect("bin");
    let path_env = stage_tool(bin.path(), "sleep 1");
    let lane = tokio::sync::Semaphore::new(1);
    let live = || true;
    let pacing = super::super::download_pacing::Pacing::new(
        &live,
        std::time::Duration::from_secs(3600),
        &lane,
    );
    let written = transfer_with_sidecars(
        &reqwest::Client::new(),
        &crate::proxy::host_budget::HostBudget::fresh(),
        &source,
        dest.path(),
        "Show Episode 1",
        Some("best"),
        &path_env,
        std::time::Duration::from_secs(30),
        &mut |_| {},
        &pacing,
        "",
        None,
    )
    .await
    .expect("the transfer completes");
    assert_eq!(written.len(), 2, "both tracks landed");
    let seen = seen.lock().unwrap_or_else(|e| e.into_inner());
    assert_eq!(seen.len(), 2, "both tracks were asked for");
    let apart = seen[1].saturating_duration_since(seen[0]);
    assert!(
        apart >= delay - std::time::Duration::from_millis(50),
        "the second track was asked for once the first had answered, not {apart:?} later"
    );
}

/// While playback is live, one sidecar fetch reaches the host at a
/// time across every download, not one per download: two phases that
/// each chose four at a time — both began before playback did — still
/// put their tracks to the host one after another, so the host's line
/// never holds more than one of them ahead of the player's next
/// request.
#[tokio::test]
async fn sidecar_fetches_across_downloads_go_one_at_a_time_while_playback_is_live() {
    let server = MockServer::start().await;
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let delay = std::time::Duration::from_millis(300);
    let langs = ["en", "es", "pt", "fr"];
    for lang in langs {
        Mock::given(method("GET"))
            .and(wm_path(format!("/subs/{lang}.vtt")))
            .respond_with(Arrivals {
                seen: std::sync::Arc::clone(&seen),
                delay,
            })
            .mount(&server)
            .await;
    }
    let track = |lang: &str| SubtitleTrack {
        lang: lang.into(),
        label: lang.into(),
        default: false,
        url: format!("{}/subs/{lang}.vtt", server.uri()),
    };
    let first = [track(langs[0]), track(langs[1])];
    let second = [track(langs[2]), track(langs[3])];
    let dest_a = tempfile::tempdir().expect("dest");
    let dest_b = tempfile::tempdir().expect("dest");
    let live = || true;
    let lane = tokio::sync::Semaphore::new(1);
    let gate = super::super::download_pacing::SidecarGate::new(&live, &lane);
    let client = reqwest::Client::new();
    let budget = crate::proxy::host_budget::HostBudget::fresh();
    let phase = |tracks: &'static [SubtitleTrack], dest: &std::path::Path| {
        let dest = dest.to_path_buf();
        let (client, budget, gate) = (&client, &budget, &gate);
        async move {
            super::super::download::stage_sidecar_subtitles_with(
                client,
                budget,
                gate,
                tracks,
                None,
                &dest,
                "Show Episode 1",
                super::super::download::SIDECAR_PHASE_DEADLINE,
                super::super::download::SIDECAR_FETCH_CONCURRENCY,
            )
            .await
        }
    };
    let first: &'static [SubtitleTrack] = Box::leak(Box::new(first));
    let second: &'static [SubtitleTrack] = Box::leak(Box::new(second));
    let (a, b) = tokio::join!(phase(first, dest_a.path()), phase(second, dest_b.path()));
    assert_eq!(a.len() + b.len(), 4, "every track staged");
    let mut seen = seen.lock().unwrap_or_else(|e| e.into_inner()).clone();
    seen.sort();
    assert_eq!(seen.len(), 4, "every track asked for");
    for pair in seen.windows(2) {
        let apart = pair[1].saturating_duration_since(pair[0]);
        assert!(
            apart >= delay - std::time::Duration::from_millis(50),
            "a track was asked for {apart:?} after the one before it answered"
        );
    }
}

/// A show's first download makes its folder; a folder that cannot be
/// made — a file already holds its name — fails before any track or
/// tool is asked for anything.
#[cfg(unix)]
#[tokio::test]
async fn the_shows_folder_is_made_first_or_the_transfer_fails_before_fetching() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(wm_path("/subs/en.vtt"))
        .respond_with(ResponseTemplate::new(200).set_body_string("WEBVTT\n"))
        .mount(&server)
        .await;
    let chosen = tempfile::tempdir().expect("chosen");
    let bin = tempfile::tempdir().expect("bin");
    let ran = bin.path().join("ran");
    let path_env = stage_tool(
        bin.path(),
        &format!("touch {}", crate::stub_file::sh_quote(&ran)),
    );
    let run = |dest: std::path::PathBuf| {
        let server = &server;
        let path_env = &path_env;
        async move {
            transfer_with_sidecars(
                &reqwest::Client::new(),
                &crate::proxy::host_budget::HostBudget::fresh(),
                &source(server),
                &dest,
                "Show Episode 1",
                Some("best"),
                path_env,
                std::time::Duration::from_secs(30),
                &mut |_| {},
                &super::super::download_pacing::Pacing::never(),
                "",
                None,
            )
            .await
        }
    };
    let show = chosen.path().join("Show");
    let written = run(show.clone()).await.expect("the transfer completes");
    assert!(
        show.join("Show Episode 1.mp4").is_file(),
        "the episode is in the show's folder"
    );
    assert_eq!(written, vec![show.join("Show Episode 1.en.vtt")]);

    std::fs::remove_file(&ran).expect("the tool ran");
    let blocked = chosen.path().join("Blocked");
    std::fs::write(&blocked, b"a file").expect("a file at the folder's name");
    let got = run(blocked.clone()).await;
    assert!(matches!(got, Err(crate::error::AniError::Io)), "{got:?}");
    assert!(!ran.exists(), "no tool ran");
    assert_eq!(std::fs::read(&blocked).expect("kept"), b"a file");
    assert_eq!(
        server.received_requests().await.map_or(0, |r| r.len()),
        1,
        "only the first transfer's track was asked for"
    );
}
