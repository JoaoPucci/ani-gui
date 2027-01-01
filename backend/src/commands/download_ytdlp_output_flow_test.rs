//! A whole yt-dlp transfer into a folder whose name an expansion reads,
//! and the update notice yt-dlp prints on its own.
//!
//! Unix-only, like every case that stages a stub tool as a shell
//! script. The stubs here do what yt-dlp does with what it is handed:
//! the first expands one variable of its own environment wherever its
//! `-o` names it, as yt-dlp's `os.path.expandvars` would, and creates
//! the folder that names, and the second prints yt-dlp's notice that it is old
//! unless it is told `--no-update`. The Windows half of the expansion,
//! `%NAME%`, is the same `-o`, which `download_ytdlp_output_test.rs`
//! holds on every platform.

use super::spawn_download_tool;
use crate::scraper::provider::StreamSource;

fn stage_tool(dir: &std::path::Path, name: &str, script: &str) {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join(name);
    std::fs::write(&p, format!("#!/bin/sh\n{script}\n")).expect("write stub");
    let mut perms = std::fs::metadata(&p).expect("meta").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&p, perms).expect("chmod");
}

fn source() -> StreamSource {
    StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: false,
    }
}

/// yt-dlp's notice, as the bundled 2025.09.26 prints it on stderr once
/// it is more than ninety days old and nothing turned the check off.
const OLD_NOTICE: &str = "WARNING: Your yt-dlp version (2025.09.26) is older than 90 days!
         It is strongly recommended to always use the latest version.
         Run \"yt-dlp --update\" or \"yt-dlp -U\" to update.
         To suppress this warning, add --no-update to your command/config.";

#[tokio::test]
async fn a_folder_named_with_a_variable_gets_the_download_not_another_folder() {
    let bin = tempfile::tempdir().expect("bin");
    let root = tempfile::tempdir().expect("root");
    // `$ANI_GUI_SHOWS` stands for a variable of yt-dlp's environment,
    // `elsewhere`, so an expansion writes under `root/elsewhere-anime`.
    let dest = root.path().join("$ANI_GUI_SHOWS-anime");
    std::fs::create_dir(&dest).expect("dest");
    std::fs::create_dir(root.path().join("elsewhere-anime")).expect("decoy");
    let argv = root.path().join("argv");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "printf '%s\\n' \"$@\" > {argv}\nprev=\"\"\n\
             for a in \"$@\"; do if [ \"$prev\" = \"-o\" ]; then \
             case \"$a\" in *'$ANI_GUI_SHOWS'*) out=\"${{a%%\\$ANI_GUI_SHOWS*}}elsewhere${{a#*\\$ANI_GUI_SHOWS}}\";; \
             *) out=\"$a\";; esac; \
             mkdir -p \"$(dirname \"$out\")\"; printf 'video' > \"$out\"; fi; prev=\"$a\"; done\nexit 0",
            argv = crate::stub_file::sh_quote(&argv)
        ),
    );
    let mut sink = |_l: &str| {};
    let got = spawn_download_tool(
        &source(),
        &dest,
        "Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut sink,
    )
    .await
    .expect("the run ends cleanly");

    // A tool that wrote elsewhere exits cleanly having written nothing
    // here: a transfer that delivers no episode.
    assert!(
        matches!(got, super::Transferred::Episode),
        "the episode was transferred, not found missing"
    );
    assert_eq!(
        std::fs::read_to_string(dest.join("Show Episode 1.mp4"))
            .ok()
            .as_deref(),
        Some("video"),
        "the episode is in the folder asked for"
    );
    let decoy: Vec<_> = std::fs::read_dir(root.path().join("elsewhere-anime"))
        .expect("decoy")
        .collect();
    assert!(
        decoy.is_empty(),
        "nothing went to the folder an expansion names"
    );
    let seen = std::fs::read_to_string(&argv).expect("argv");
    let output = seen
        .lines()
        .skip_while(|a| *a != "-o")
        .nth(1)
        .expect("an -o");
    assert!(
        !output.contains('/') && !output.contains('$'),
        "the -o is a bare name: {output}"
    );
}

#[tokio::test]
async fn yt_dlps_own_update_notice_never_reaches_the_download() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        &format!(
            "quiet=\"\"\nfor a in \"$@\"; do [ \"$a\" = \"--no-update\" ] && quiet=1; done\n\
             [ -n \"$quiet\" ] || printf '%s\\n' {notice} >&2\nprev=\"\"\n\
             for a in \"$@\"; do if [ \"$prev\" = \"-o\" ]; then printf 'video' > \"$a\"; fi; \
             prev=\"$a\"; done\nexit 0",
            notice = crate::stub_file::sh_quote(OLD_NOTICE)
        ),
    );
    let mut lines: Vec<String> = Vec::new();
    let mut sink = |l: &str| lines.push(l.to_string());
    spawn_download_tool(
        &source(),
        dest.path(),
        "Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut sink,
    )
    .await
    .expect("the download succeeds");

    for notice_line in OLD_NOTICE.lines() {
        assert!(
            !lines.iter().any(|l| l.contains(notice_line.trim())),
            "the dock is never handed yt-dlp's notice: {lines:?}"
        );
    }
}

#[tokio::test]
async fn a_show_folder_too_deep_for_a_working_folder_still_gets_the_download() {
    // Past the cap a working folder can be, yt-dlp would be handed the
    // folder's name in its `-o`, and expand the `$ANI_GUI_SHOWS` in it.
    // It runs in the chosen folder's working folder instead, with a
    // bare name, and the episode moves down into the show's.
    let bin = tempfile::tempdir().expect("bin");
    let top = tempfile::tempdir().expect("top");
    let root = top.path().join("root");
    let dest = root.join("$ANI_GUI_SHOWS %ANI_GUI_SHOWS% show");
    std::fs::create_dir_all(&dest).expect("dest");
    stage_tool(
        bin.path(),
        "yt-dlp",
        "prev=\"\"\n\
         for a in \"$@\"; do if [ \"$prev\" = \"-o\" ]; then \
         case \"$a\" in *'$ANI_GUI_SHOWS'*) out=\"${a%%\\$ANI_GUI_SHOWS*}elsewhere${a#*\\$ANI_GUI_SHOWS}\";; \
         *) out=\"$a\";; esac; \
         mkdir -p \"$(dirname \"$out\")\"; printf 'video' > \"$out\"; fi; prev=\"$a\"; done\nexit 0",
    );
    let cap = super::ytdlp_output::units(&super::parts::parts_dir(&root));
    let _cap = super::ytdlp_output::CapForTest::set(Some(cap));
    let got = super::spawn_download_tool_for(
        &source(),
        &dest,
        "Show Episode 1",
        None,
        &bin.path().display().to_string(),
        std::time::Duration::from_secs(10),
        &mut |_l: &str| {},
        &crate::commands::download_pacing::Pacing::never(),
        &crate::commands::download_audio::ToolSelection::default(),
        Some(&root),
    )
    .await
    .expect("the run ends cleanly");
    assert!(matches!(got, super::Transferred::Episode));
    assert_eq!(
        std::fs::read_to_string(dest.join("Show Episode 1.mp4"))
            .ok()
            .as_deref(),
        Some("video"),
        "the episode is in the show's folder"
    );
    let mut above: Vec<String> = std::fs::read_dir(top.path())
        .expect("top")
        .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
        .collect();
    above.sort();
    assert_eq!(
        above,
        vec!["root".to_string()],
        "nothing above the chosen folder"
    );
    let mut inside: Vec<String> = std::fs::read_dir(&root)
        .expect("root")
        .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
        .collect();
    inside.sort();
    assert_eq!(
        inside,
        vec!["$ANI_GUI_SHOWS %ANI_GUI_SHOWS% show".to_string()],
        "no folder an expansion names, and no working folder left behind"
    );
}
