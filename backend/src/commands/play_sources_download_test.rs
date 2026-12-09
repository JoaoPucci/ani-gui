//! Downloads in the video sources: where an episode is filed, and the
//! download itself, one episode and a range.

use super::*;
#[cfg(unix)]
use crate::api::play_routes::tests::history;
use crate::api::play_routes::tests::{kitsu, seated, Holding};
use crate::offer::Mode;

fn on(state: &AppState) -> SourcesOn {
    let flags = futures_util::FutureExt::now_or_never(crate::offer::mode::of(state));
    match flags.expect("the flags are settled in tests") {
        Mode::Sources(on) => on,
        Mode::Legacy => panic!("the switch is off"),
    }
}

/// A row a released version wrote for show 1: a walked provider's
/// key, its title, the entry it records.
fn released_row(state: &AppState, title: &str) {
    let id = format!(
        "{}:show-1-7",
        crate::sources::registry::legacy_walk()[0].label()
    );
    crate::history::write_atomic(
        &state.history_path,
        &[crate::history::HistoryEntry {
            ep_no: "1".into(),
            id,
            title: title.into(),
            watched_at: Some(1_792_400_000_000),
            kitsu_id: Some("1".into()),
            own_number: true,
        }],
    )
    .expect("history");
}

#[test]
fn an_episode_is_filed_under_the_catalogues_title() {
    let chosen = tempfile::tempdir().expect("dir");
    let place = place_for(chosen.path(), &[], "Show 1", "3");
    assert_eq!(place.dir, chosen.path().join("Show 1"));
    assert_eq!(place.stem, "Show 1 Episode 3");
}

#[test]
fn an_episode_goes_beside_what_a_released_version_filed_under_another_title() {
    // 0.19.x named the folder by the provider's title.
    let chosen = tempfile::tempdir().expect("dir");
    std::fs::create_dir(chosen.path().join("Show One (TV)")).expect("the old folder");
    let released = vec!["Show One (TV)".to_string()];
    let place = place_for(chosen.path(), &released, "Show 1", "3");
    assert_eq!(place.dir, chosen.path().join("Show One (TV)"));
    assert_eq!(place.stem, "Show One (TV) Episode 3");
}

#[test]
fn an_episode_a_released_version_left_flat_is_found_where_it_is() {
    // Before folders, an episode was written straight into the chosen
    // directory.
    let chosen = tempfile::tempdir().expect("dir");
    std::fs::write(chosen.path().join("Show One (TV) Episode 3.mp4"), b"video").expect("old file");
    let released = vec!["Show One (TV)".to_string()];
    let place = place_for(chosen.path(), &released, "Show 1", "3");
    assert_eq!(place.dir, chosen.path());
    assert_eq!(place.stem, "Show One (TV) Episode 3");
}

#[test]
fn a_released_title_with_nothing_filed_under_it_is_not_taken() {
    let chosen = tempfile::tempdir().expect("dir");
    let released = vec!["Show One (TV)".to_string()];
    let place = place_for(chosen.path(), &released, "Show 1", "3");
    assert_eq!(place.dir, chosen.path().join("Show 1"));
}

#[tokio::test]
async fn the_titles_of_released_rows_for_the_entry_are_the_ones_read() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    released_row(&seated.state, "Show One (TV)");
    // A row of the video sources' own, and another show's, are not.
    crate::history::upsert_and_write(
        &seated.state.history_path,
        crate::history::HistoryEntry {
            ep_no: "2".into(),
            id: "kitsu:1".into(),
            title: "Show 1".into(),
            watched_at: None,
            kitsu_id: Some("1".into()),
            own_number: true,
        },
    )
    .expect("row");
    crate::history::upsert_and_write(
        &seated.state.history_path,
        crate::history::HistoryEntry {
            ep_no: "2".into(),
            id: "other-9".into(),
            title: "Other".into(),
            watched_at: None,
            kitsu_id: Some("9".into()),
            own_number: true,
        },
    )
    .expect("row");
    assert_eq!(released_titles(&seated.state, "1"), ["Show One (TV)"]);
}

#[tokio::test]
async fn a_download_with_no_tool_is_refused_before_any_source_is_asked() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let dest = tempfile::tempdir().expect("dest");
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Show 1", "episode": "1", "mode": "sub", "kitsu_id": "1",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let empty = tempfile::tempdir().expect("no tools");
    let refused = download_with_tools(
        &seated.state,
        on(&seated.state),
        &args,
        &empty.path().display().to_string(),
        |_| {},
    )
    .await;
    assert!(
        matches!(refused, Err(AniError::FfmpegMissing)),
        "{refused:?}"
    );
    assert!(seated.sites.iter().all(|site| site.asked().is_empty()));
    assert_eq!(seated.table.asked(), []);
}

#[cfg(unix)]
fn stage_tool(dir: &Path, log: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let script = format!(
        "#!/bin/sh\nprintf '%s\\n' \"$*\" >> {}\nprev=\"\"\nfor a in \"$@\"; do if [ \"$prev\" = \"-o\" ]; then printf 'video' > \"$a\"; fi; prev=\"$a\"; done\nexit 0\n",
        crate::stub_file::sh_quote(log)
    );
    let p = dir.join("yt-dlp");
    std::fs::write(&p, script).expect("a tool");
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).expect("chmod");
}

#[cfg(unix)]
#[tokio::test]
async fn a_range_is_served_episode_by_episode_and_filed_under_the_catalogues_title() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let (bin, dest) = (
        tempfile::tempdir().expect("bin"),
        tempfile::tempdir().expect("dest"),
    );
    let log = dest.path().join("calls.log");
    stage_tool(bin.path(), &log);
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Show 1", "episode": "1-2", "mode": "sub", "kitsu_id": "1", "locale": "",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let mut progress: Vec<String> = Vec::new();
    let done = download_with_tools(
        &seated.state,
        on(&seated.state),
        &args,
        &bin.path().display().to_string(),
        |p| progress.push(p.line),
    )
    .await
    .expect("the range downloads");
    let folder = dest.path().join("Show 1");
    assert_eq!(done.dest_dir, folder.to_string_lossy());
    for n in [1, 2] {
        assert!(
            folder.join(format!("Show 1 Episode {n}.mp4")).exists(),
            "{n}"
        );
        assert!(
            progress
                .iter()
                .any(|l| l == &format!("Playing episode {n}")),
            "{progress:?}"
        );
    }
    let calls = std::fs::read_to_string(&log).expect("the tool ran");
    assert!(
        calls.contains("https://cdn.invalid/1/1/master.m3u8"),
        "{calls}"
    );
    assert!(
        calls.contains("https://cdn.invalid/1/2/master.m3u8"),
        "{calls}"
    );
    assert_eq!(seated.table.asked(), []);
    // A download is no watch.
    assert_eq!(history(&seated.state), []);
}

#[cfg(unix)]
#[tokio::test]
async fn a_download_of_a_show_a_released_version_filed_goes_beside_it() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    released_row(&seated.state, "Show One (TV)");
    let (bin, dest) = (
        tempfile::tempdir().expect("bin"),
        tempfile::tempdir().expect("dest"),
    );
    std::fs::create_dir(dest.path().join("Show One (TV)")).expect("the old folder");
    stage_tool(bin.path(), &dest.path().join("calls.log"));
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Show 1", "episode": "2", "mode": "sub", "kitsu_id": "1", "locale": "",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let done = download_with_tools(
        &seated.state,
        on(&seated.state),
        &args,
        &bin.path().display().to_string(),
        |_| {},
    )
    .await
    .expect("the episode downloads");
    let folder = dest.path().join("Show One (TV)");
    assert_eq!(done.dest_dir, folder.to_string_lossy());
    assert!(folder.join("Show One (TV) Episode 2.mp4").exists());
    assert!(!dest.path().join("Show 1").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_download_no_source_holds_is_unavailable_and_files_nothing() {
    let kitsu = kitsu().await;
    let nothing = Holding {
        sites: [Vec::new(), Vec::new()],
        listing: Vec::new(),
    };
    let seated = seated(&kitsu, true, &nothing);
    let (bin, dest) = (
        tempfile::tempdir().expect("bin"),
        tempfile::tempdir().expect("dest"),
    );
    let log = bin.path().join("calls.log");
    stage_tool(bin.path(), &log);
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Show 1", "episode": "1", "mode": "sub", "kitsu_id": "1", "locale": "",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let failed = download_with_tools(
        &seated.state,
        on(&seated.state),
        &args,
        &bin.path().display().to_string(),
        |_| {},
    )
    .await;
    assert!(
        matches!(failed, Err(AniError::EpisodeUnavailable)),
        "{failed:?}"
    );
    assert!(!log.exists(), "no transfer was started");
    assert_eq!(std::fs::read_dir(dest.path()).expect("dest").count(), 0);
}
