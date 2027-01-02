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
    assert_eq!(
        released_titles(&seated.state, "1").expect("the history"),
        ["Show One (TV)"]
    );
}

/// A history out of reach, behind a link that leads nowhere (a drive
/// not mounted), is not a history with no rows naming the show: the
/// names a released version filed it under cannot be known
/// ([`crate::kept_file`]).
#[tokio::test]
async fn the_released_titles_of_a_history_out_of_reach_are_an_error() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    released_row(&seated.state, "Show One (TV)");
    let away = tempfile::tempdir().expect("the drive");
    let gone = away.path().join("history");
    std::fs::remove_file(&seated.state.history_path).expect("the history moves");
    crate::unreachable_cases::link_file(&gone, &seated.state.history_path);
    assert!(
        matches!(released_titles(&seated.state, "1"), Err(AniError::Io)),
        "out of reach"
    );
}

/// A folder tree as 0.19.x writes it for a show its provider titles
/// "Show One: The Series": the show's folder, named for that title
/// made file-safe, holding episode 1 and its subtitle sidecar.
fn released_tree(chosen: &Path) -> std::path::PathBuf {
    let folder = chosen.join("Show One - The Series");
    std::fs::create_dir(&folder).expect("the show's folder");
    std::fs::write(folder.join("Show One - The Series Episode 1.mp4"), b"video").expect("ep 1");
    std::fs::write(
        folder.join("Show One - The Series Episode 1.en.vtt"),
        b"WEBVTT",
    )
    .expect("vtt");
    folder
}

fn filed(episode: &str, former: Option<&str>) -> ListedRow {
    ListedRow {
        title: "Show One: The Series".into(),
        episode: episode.into(),
        former: former.map(Into::into),
        unverified: false,
        copy: None,
    }
}

#[test]
fn a_show_never_played_is_found_by_its_title_on_the_source_that_filed_it() {
    // No history row names it: the source the released versions played
    // from tells its title there, and 0.19.x's folder is named for it.
    let chosen = tempfile::tempdir().expect("dir");
    let folder = released_tree(chosen.path());
    let place = place_among(chosen.path(), Some(&filed("3", None)), &[], "Show 1", "3");
    assert_eq!(place.dir, folder);
    assert_eq!(place.stem, "Show One - The Series Episode 3");
}

#[test]
fn an_episode_filed_under_its_former_number_is_found_under_it() {
    // An earlier version numbered the recap 24.5; it is the entry's
    // 0.5 now, and the file kept the old number.
    let chosen = tempfile::tempdir().expect("dir");
    let folder = released_tree(chosen.path());
    std::fs::write(
        folder.join("Show One - The Series Episode 24.5.mp4"),
        b"video",
    )
    .expect("the recap");
    let place = place_among(
        chosen.path(),
        Some(&filed("0.5", Some("24.5"))),
        &[],
        "Show 1",
        "0.5",
    );
    assert_eq!(place.dir, folder);
    assert_eq!(place.stem, "Show One - The Series Episode 24.5");
}

#[test]
fn an_episode_an_earlier_version_left_flat_is_found_by_the_filing_title() {
    let chosen = tempfile::tempdir().expect("dir");
    std::fs::write(
        chosen.path().join("Show One - The Series Episode 3.mp4"),
        b"video",
    )
    .expect("the flat file");
    let place = place_among(chosen.path(), Some(&filed("3", None)), &[], "Show 1", "3");
    assert_eq!(place.dir, chosen.path());
    assert_eq!(place.stem, "Show One - The Series Episode 3");
}

#[test]
fn a_new_episode_asked_by_its_former_number_is_named_for_the_one_served() {
    // Asked as 24.5, the recap is the entry's 12.5: a new file says so,
    // so a later download of 12.5 finds it rather than making another.
    let chosen = tempfile::tempdir().expect("dir");
    let recap = filed("12.5", Some("24.5"));
    let place = place_among(chosen.path(), Some(&recap), &[], "Show 1", "24.5");
    assert_eq!(place.dir, chosen.path().join("Show 1"));
    assert_eq!(place.stem, "Show 1 Episode 12.5");
    // Under a released title too, where nothing of it is filed yet.
    std::fs::create_dir(chosen.path().join("Old Show")).expect("the old folder");
    let released = ["Old Show".to_string()];
    let place = place_among(chosen.path(), Some(&recap), &released, "Show 1", "24.5");
    assert_eq!(place.dir, chosen.path().join("Old Show"));
    assert_eq!(place.stem, "Old Show Episode 12.5");
}

/// Episode 3 served in the copy `kind` of a show its source lists in
/// several, under the source's title for that copy.
fn in_copy(kind: crate::commands::play_native_versions::VersionKind) -> ListedRow {
    use crate::commands::play_native_versions::VersionKind;
    let title = match kind {
        VersionKind::Standard => "Show One: The Series",
        VersionKind::Uncensored => "Show One: The Series (Uncensored)",
    };
    ListedRow {
        title: title.into(),
        copy: Some(kind),
        ..filed("3", None)
    }
}

#[test]
fn each_copy_of_an_episode_gets_a_file_of_its_own_under_a_name_not_the_sources() {
    use crate::commands::play_native_versions::VersionKind;
    let (standard, uncensored) = (
        in_copy(VersionKind::Standard),
        in_copy(VersionKind::Uncensored),
    );
    // Under Kitsu's title, one folder holds both copies, each named as
    // the released download names it.
    let chosen = tempfile::tempdir().expect("dir");
    let place = place_among(chosen.path(), Some(&standard), &[], "Show 1", "3");
    assert_eq!(place.dir, chosen.path().join("Show 1"));
    assert_eq!(place.stem, "Show 1 Episode 3");
    let place = place_among(chosen.path(), Some(&uncensored), &[], "Show 1", "3");
    assert_eq!(place.dir, chosen.path().join("Show 1"));
    assert_eq!(place.stem, "Show 1 (Uncensored) Episode 3");
    // Under a released title found in the folder, the same.
    std::fs::create_dir(chosen.path().join("Old Show")).expect("the old folder");
    let released = ["Old Show".to_string()];
    let place = place_among(chosen.path(), Some(&uncensored), &released, "Show 1", "3");
    assert_eq!(place.dir, chosen.path().join("Old Show"));
    assert_eq!(place.stem, "Old Show (Uncensored) Episode 3");
    // A name found for the uncensored copy names no standard file.
    let tagged = ["Old Show (Uncensored)".to_string()];
    let place = place_among(chosen.path(), Some(&standard), &tagged, "Show 1", "3");
    assert_eq!(place.dir, chosen.path().join("Old Show"));
    assert_eq!(place.stem, "Old Show Episode 3");
}

/// The availability row of show 1, as the source with a list of its own keeps it,
/// listing the show in both copies.
fn listed_twice(state: &AppState) {
    listed_twice_for(state, None);
}

/// [`listed_twice`], the row kept for `ttl` seconds when one is given
/// rather than the window the check gives it.
fn listed_twice_for(state: &AppState, ttl: Option<u64>) {
    use crate::commands::play_native_versions::{VersionInfo, VersionKind};
    let copy = |kind, slug: &str| VersionInfo {
        kind,
        show_key: format!("site:{slug}"),
        has_mode: Some(true),
    };
    let row = crate::commands::availability::AvailabilityResponse {
        available: true,
        episode_count: Some(12),
        extra_episodes: Vec::new(),
        episode_count_approximate: false,
        gate_refused: false,
        unsettled: None,
        provider: None,
        versions: vec![
            copy(VersionKind::Standard, "old-show-1"),
            copy(VersionKind::Uncensored, "old-show-2"),
        ],
    };
    match ttl {
        None => crate::commands::availability::write_cache_full(state, "1", "sub", None, &row),
        Some(ttl) => crate::cache::meta_cache_put(
            &state.cache_pool,
            &crate::commands::availability::cache_key("1", "sub"),
            &serde_json::to_string(&row).expect("row"),
            ttl,
        )
        .expect("the row"),
    }
}

#[tokio::test]
async fn a_name_tagged_for_the_uncensored_copy_names_a_file_a_source_asked_by_number_serves_without_the_tag(
) {
    // 0.19.x played the uncensored copy by default, so its rows and the
    // names kept from them often carry the tag. For a show the source with a list of its own lists
    // in two copies, a source asked by number serves the numbered copy,
    // which is not the uncensored one.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    released_row(&seated.state, "Old Show (Uncensored)");
    listed_twice(&seated.state);
    let chosen = tempfile::tempdir().expect("dir");
    std::fs::create_dir(chosen.path().join("Old Show")).expect("the old folder");
    let mut filing = Filing::new(&seated.state, "1", chosen.path());
    let place = filing.place(None, "Show 1", "3");
    assert_eq!(place.dir, chosen.path().join("Old Show"));
    assert_eq!(place.stem, "Old Show Episode 3");
}

#[tokio::test]
async fn a_show_listed_twice_on_a_row_past_its_window_is_still_listed_twice() {
    // Whether the source with a list of its own lists a show in two copies does not change when
    // the check's row is due to be asked again.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    released_row(&seated.state, "Old Show (Uncensored)");
    listed_twice_for(&seated.state, Some(0));
    let chosen = tempfile::tempdir().expect("dir");
    std::fs::create_dir(chosen.path().join("Old Show")).expect("the old folder");
    let mut filing = Filing::new(&seated.state, "1", chosen.path());
    let place = filing.place(None, "Show 1", "3");
    assert_eq!(place.stem, "Old Show Episode 3");
}

#[test]
fn the_uncensored_copy_keeps_to_the_folder_found_first_under_another_names_tag() {
    // The name found first names one folder, a tagged name another:
    // the uncensored episode goes where the show's others went.
    use crate::commands::play_native_versions::VersionKind;
    let chosen = tempfile::tempdir().expect("dir");
    let kept = chosen.path().join("Kept Show");
    std::fs::create_dir(&kept).expect("the kept folder");
    std::fs::create_dir(chosen.path().join("Other Show")).expect("another folder");
    let names = [
        "Kept Show".to_string(),
        "Other Show [Uncensored]".to_string(),
    ];
    let uncensored = in_copy(VersionKind::Uncensored);
    let place = place_among(chosen.path(), Some(&uncensored), &names, "Show 1", "3");
    assert_eq!(place.dir, kept);
    assert_eq!(place.stem, "Kept Show (Uncensored) Episode 3");
}

#[test]
fn a_tagged_name_goes_first_among_names_giving_its_folder_however_they_are_spelled() {
    // The two names differ only where the folder's file-safe spelling
    // folds them: one folder, the uncensored file under the tagged one.
    use crate::commands::play_native_versions::VersionKind;
    let chosen = tempfile::tempdir().expect("dir");
    let tagged = "Old Show: Part Two [Uncensored]";
    let filed = crate::commands::download_place::episode_place(chosen.path(), tagged, "3", None);
    std::fs::create_dir(&filed.dir).expect("the old folder");
    std::fs::write(filed.dir.join(format!("{}.mp4", filed.stem)), b"video")
        .expect("the uncensored episode");
    let names = ["Old Show - Part Two".to_string(), tagged.to_string()];
    let uncensored = in_copy(VersionKind::Uncensored);
    let place = place_among(chosen.path(), Some(&uncensored), &names, "Show 1", "3");
    assert_eq!(place.dir, filed.dir);
    assert_eq!(place.stem, filed.stem);
}

#[test]
fn a_show_listed_once_under_a_tagged_title_keeps_its_name_for_a_source_asked_by_number() {
    // The source with a list of its own lists some shows once, under a tagged title only, and the
    // released download filed them by it. With nothing saying the show
    // has two copies, a source asked by number finds that file.
    let chosen = tempfile::tempdir().expect("dir");
    let folder = chosen.path().join("Old Show");
    std::fs::create_dir(&folder).expect("the old folder");
    std::fs::write(folder.join("Old Show (Uncensored) Episode 3.mp4"), b"video")
        .expect("the released episode");
    let tagged = ["Old Show (Uncensored)".to_string()];
    let place = place_among(chosen.path(), None, &tagged, "Show 1", "3");
    assert_eq!(place.dir, folder);
    assert_eq!(place.stem, "Old Show (Uncensored) Episode 3");
}

#[test]
fn the_uncensored_copy_looks_under_a_tagged_name_before_an_untagged_one() {
    // Two released rows name the show, the untagged one first. Both name
    // one folder; the uncensored file the released download filed is
    // under the tagged one.
    use crate::commands::play_native_versions::VersionKind;
    let chosen = tempfile::tempdir().expect("dir");
    let folder = chosen.path().join("Old Show");
    std::fs::create_dir(&folder).expect("the old folder");
    std::fs::write(folder.join("Old Show [Uncensored] Episode 3.mp4"), b"video")
        .expect("the uncensored episode");
    let released = ["Old Show".to_string(), "Old Show [Uncensored]".to_string()];
    let uncensored = in_copy(VersionKind::Uncensored);
    let place = place_among(chosen.path(), Some(&uncensored), &released, "Show 1", "3");
    assert_eq!(place.dir, folder);
    assert_eq!(place.stem, "Old Show [Uncensored] Episode 3");
}

#[test]
fn a_name_tagged_as_the_released_version_tagged_it_finds_the_uncensored_file_it_filed() {
    // The source with a list of its own also tags a copy "[Uncensored]", and the released download
    // named the file by that source's title as written.
    use crate::commands::play_native_versions::VersionKind;
    let chosen = tempfile::tempdir().expect("dir");
    let folder = chosen.path().join("Old Show");
    std::fs::create_dir(&folder).expect("the old folder");
    std::fs::write(folder.join("Old Show [Uncensored] Episode 3.mp4"), b"video")
        .expect("the uncensored episode");
    let released = ["Old Show [Uncensored]".to_string()];
    let uncensored = in_copy(VersionKind::Uncensored);
    let place = place_among(chosen.path(), Some(&uncensored), &released, "Show 1", "3");
    assert_eq!(place.dir, folder);
    assert_eq!(place.stem, "Old Show [Uncensored] Episode 3");
}

#[test]
fn an_episode_a_released_title_filed_under_its_former_number_is_found_under_it() {
    let chosen = tempfile::tempdir().expect("dir");
    let folder = chosen.path().join("Old Show");
    std::fs::create_dir(&folder).expect("the old folder");
    std::fs::write(folder.join("Old Show Episode 24.5.mp4"), b"video").expect("the recap");
    let released = ["Old Show".to_string()];
    let recap = filed("12.5", Some("24.5"));
    let place = place_among(chosen.path(), Some(&recap), &released, "Show 1", "24.5");
    assert_eq!(place.dir, folder);
    assert_eq!(place.stem, "Old Show Episode 24.5");
}

#[test]
fn an_episode_asked_by_its_own_number_is_found_where_a_released_title_filed_its_former_one() {
    // Asked as 12.5, the recap was numbered 24.5 by the earlier version
    // that filed it under a title of the released history's.
    let chosen = tempfile::tempdir().expect("dir");
    let folder = chosen.path().join("Old Show");
    std::fs::create_dir(&folder).expect("the old folder");
    std::fs::write(folder.join("Old Show Episode 24.5.mp4"), b"video").expect("the recap");
    let released = ["Old Show".to_string()];
    let recap = filed("12.5", Some("24.5"));
    let place = place_among(chosen.path(), Some(&recap), &released, "Show 1", "12.5");
    assert_eq!(place.dir, folder);
    assert_eq!(place.stem, "Old Show Episode 24.5");
}

#[test]
fn a_filing_title_with_nothing_under_it_is_not_taken() {
    let chosen = tempfile::tempdir().expect("dir");
    let place = place_among(chosen.path(), Some(&filed("3", None)), &[], "Show 1", "3");
    assert_eq!(place.dir, chosen.path().join("Show 1"));
    assert_eq!(place.stem, "Show 1 Episode 3");
}

#[tokio::test]
async fn a_released_row_from_before_the_kitsu_column_is_read_by_its_mapping() {
    // A row written before rows recorded their entry: its show's
    // mapping names the entry, as it does for the released app.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let walk = crate::sources::registry::legacy_walk()[0].label();
    let rows = [
        ("show-1-7", "Show One: The Series", "1"),
        ("other-9", "Other", "9"),
    ];
    for (slug, title, entry) in rows {
        let id = format!("{walk}:{slug}");
        crate::history::upsert_and_write(
            &seated.state.history_path,
            crate::history::HistoryEntry {
                ep_no: "1".into(),
                id: id.clone(),
                title: title.into(),
                watched_at: None,
                kitsu_id: None,
                own_number: true,
            },
        )
        .expect("row");
        crate::commands::kitsu::allmanga_kitsu_put(&seated.state, &id, entry).expect("mapping");
    }
    assert_eq!(
        released_titles(&seated.state, "1").expect("the history"),
        ["Show One: The Series"]
    );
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
pub(super) fn stage_tool(dir: &Path, log: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let script = format!(
        "#!/bin/sh\nprintf '%s\\n' \"$*\" >> {}\nprev=\"\"\nfor a in \"$@\"; do if [ \"$prev\" = \"-o\" ]; then a=$(printf '%s' \"$a\" | sed 's/%%/%/g'); printf 'video' > \"$a\"; fi; prev=\"$a\"; done\nexit 0\n",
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

/// A download of a show whose history is out of reach goes ahead, filed
/// as for a show with no history: under the catalogue's title. Where a
/// released version filed the show is not known, and a side file out of
/// reach is no reason to refuse the episode, as a play out of reach
/// still plays and only its record is skipped.
#[cfg(unix)]
#[tokio::test]
async fn a_download_with_the_history_out_of_reach_goes_ahead_as_for_a_show_with_no_history() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let (bin, dest, away) = (
        tempfile::tempdir().expect("bin"),
        tempfile::tempdir().expect("dest"),
        tempfile::tempdir().expect("the drive"),
    );
    std::fs::create_dir(dest.path().join("Show One (TV)")).expect("the old folder");
    let log = bin.path().join("calls.log");
    stage_tool(bin.path(), &log);
    crate::unreachable_cases::link_file(&away.path().join("history"), &seated.state.history_path);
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
    let folder = dest.path().join("Show 1");
    assert_eq!(done.dest_dir, folder.to_string_lossy());
    assert!(folder.join("Show 1 Episode 2.mp4").exists());
    assert!(log.exists(), "the transfer ran");
}

/// The filing of a show whose history is out of reach places an episode
/// as for a show with no history, and says in the log that the history
/// could not be read, naming the error.
#[tokio::test]
async fn a_filing_with_the_history_out_of_reach_places_as_for_no_history_and_warns() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    released_row(&seated.state, "Show One (TV)");
    let (chosen, away) = (
        tempfile::tempdir().expect("dir"),
        tempfile::tempdir().expect("the drive"),
    );
    std::fs::create_dir(chosen.path().join("Show One (TV)")).expect("the old folder");
    std::fs::remove_file(&seated.state.history_path).expect("the history moves");
    crate::unreachable_cases::link_file(&away.path().join("history"), &seated.state.history_path);
    let mut filing = Filing::new(&seated.state, "1", chosen.path());
    let mut placed = None;
    let lines = crate::default_log::lines(|| placed = Some(filing.place(None, "Show 1", "3")));
    let place = placed.expect("ran");
    assert_eq!(place.dir, chosen.path().join("Show 1"));
    assert_eq!(place.stem, "Show 1 Episode 3");
    assert!(
        lines
            .iter()
            .any(|l| l.contains("WARN") && l.contains("history") && l.contains("io error")),
        "{lines:?}"
    );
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

#[cfg(unix)]
#[tokio::test]
async fn a_show_0_19_downloaded_but_never_played_keeps_its_folder() {
    // The source the released versions played from serves it, under
    // its own title for the show; no history row names it.
    let kitsu = kitsu().await;
    let listing_only = Holding {
        sites: [Vec::new(), Vec::new()],
        listing: vec![1, 2],
    };
    let seated =
        crate::api::play_routes::tests::seated_titled(&kitsu, true, &listing_only, "Show 1 (TV)");
    let (bin, dest) = (
        tempfile::tempdir().expect("bin"),
        tempfile::tempdir().expect("dest"),
    );
    let folder = dest.path().join("Show 1 (TV)");
    std::fs::create_dir(&folder).expect("0.19.x's folder");
    std::fs::write(folder.join("Show 1 (TV) Episode 1.mp4"), b"video").expect("ep 1");
    stage_tool(bin.path(), &bin.path().join("calls.log"));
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
    assert_eq!(done.dest_dir, folder.to_string_lossy());
    assert!(folder.join("Show 1 (TV) Episode 2.mp4").exists());
    assert!(!dest.path().join("Show 1").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn another_title_of_the_entry_does_not_pick_a_folder() {
    // A remake's English title can be the original's own name, and the
    // original's folder that name. Only the names tied to the entry (the
    // source's own pick, the released rows naming it) find a folder.
    let kitsu = crate::api::play_routes::tests::kitsu_titled(
        &serde_json::json!({ "en_jp": "Show 1", "en": "Show One: The Series" }),
    )
    .await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let (bin, dest) = (
        tempfile::tempdir().expect("bin"),
        tempfile::tempdir().expect("dest"),
    );
    let other = released_tree(dest.path());
    stage_tool(bin.path(), &bin.path().join("calls.log"));
    let done = download_one(&seated, bin.path(), dest.path(), "2", &[]).await;
    assert_eq!(done.dest_dir, dest.path().join("Show 1").to_string_lossy());
    assert!(!other.join("Show One - The Series Episode 2.mp4").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn the_name_found_is_kept_for_each_folder_downloaded_into() {
    // Two download folders, each holding the show under another name.
    // What one download found in the second does not move the first's.
    let kitsu = kitsu().await;
    let holding = Holding {
        sites: [vec![1], vec![1]],
        listing: vec![1, 2],
    };
    let seated =
        crate::api::play_routes::tests::seated_titled(&kitsu, true, &holding, "Show 1 (TV)");
    released_row(&seated.state, "Show One (TV)");
    let bin = tempfile::tempdir().expect("bin");
    let (a, b) = (
        tempfile::tempdir().expect("a"),
        tempfile::tempdir().expect("b"),
    );
    let in_a = a.path().join("Show 1 (TV)");
    let in_b = b.path().join("Show One (TV)");
    std::fs::create_dir(&in_a).expect("a's folder");
    std::fs::create_dir(&in_b).expect("b's folder");
    stage_tool(bin.path(), &bin.path().join("calls.log"));
    // Episode 2 is served by the source the released versions played
    // from, episode 1 by a source asked by number.
    let first = download_one(&seated, bin.path(), a.path(), "2", &[]).await;
    assert_eq!(first.dest_dir, in_a.to_string_lossy());
    let second = download_one(&seated, bin.path(), b.path(), "2", &[]).await;
    assert_eq!(second.dest_dir, in_b.to_string_lossy());
    let third = download_one(&seated, bin.path(), a.path(), "1", &[]).await;
    assert_eq!(third.dest_dir, in_a.to_string_lossy());
    assert!(!a.path().join("Show 1").exists());
}

/// One download of `episode` of show 1 into `dest` with the tool in
/// `bin`, the page passing `alt_titles` beside the catalogue title.
#[cfg(unix)]
async fn download_one(
    seated: &crate::api::play_routes::tests::Seated,
    bin: &Path,
    dest: &Path,
    episode: &str,
    alt_titles: &[&str],
) -> DownloadResponse {
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Show 1", "alt_titles": alt_titles, "episode": episode,
        "mode": "sub", "kitsu_id": "1", "locale": "",
        "download_dir": dest.to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(
        &seated.state,
        on(&seated.state),
        &args,
        &bin.display().to_string(),
        |_| {},
    )
    .await
    .expect("the episode downloads")
}

#[cfg(unix)]
#[tokio::test]
async fn a_short_name_the_page_searches_by_does_not_pick_a_folder() {
    // The page passes Kitsu's short names too, for the search; one can
    // be another show's name. Only the names tied to the entry name a folder.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let (bin, dest) = (
        tempfile::tempdir().expect("bin"),
        tempfile::tempdir().expect("dest"),
    );
    let other = released_tree(dest.path());
    stage_tool(bin.path(), &bin.path().join("calls.log"));
    let done = download_one(
        &seated,
        bin.path(),
        dest.path(),
        "2",
        &["Show One: The Series"],
    )
    .await;
    assert_eq!(done.dest_dir, dest.path().join("Show 1").to_string_lossy());
    assert!(!other.join("Show One - The Series Episode 2.mp4").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_folder_found_once_keeps_the_show_when_a_source_asked_by_number_serves_it() {
    // Episode 2 is served by the source the released versions played
    // from, which names 0.19.x's folder. Episode 1, served later by a
    // source asked by number, goes to the same folder.
    let kitsu = kitsu().await;
    let holding = Holding {
        sites: [vec![1], vec![1]],
        listing: vec![1, 2],
    };
    let seated =
        crate::api::play_routes::tests::seated_titled(&kitsu, true, &holding, "Show 1 (TV)");
    let (bin, dest) = (
        tempfile::tempdir().expect("bin"),
        tempfile::tempdir().expect("dest"),
    );
    let folder = dest.path().join("Show 1 (TV)");
    std::fs::create_dir(&folder).expect("0.19.x's folder");
    std::fs::write(folder.join("Show 1 (TV) Episode 5.mp4"), b"video").expect("ep 5");
    let log = bin.path().join("calls.log");
    stage_tool(bin.path(), &log);
    let served = [
        ("2", "https://cdn.invalid/show-1/master.m3u8"),
        ("1", "https://cdn.invalid/1/1/master.m3u8"),
    ];
    for (episode, url) in served {
        let done = download_one(&seated, bin.path(), dest.path(), episode, &[]).await;
        let calls = std::fs::read_to_string(&log).expect("the tool ran");
        assert!(
            calls.lines().last().is_some_and(|l| l.contains(url)),
            "{calls}"
        );
        assert_eq!(done.dest_dir, folder.to_string_lossy(), "{episode}");
        assert!(folder
            .join(format!("Show 1 (TV) Episode {episode}.mp4"))
            .exists());
    }
    assert!(!dest.path().join("Show 1").exists());
}

#[tokio::test]
async fn the_rest_of_a_range_keeps_the_folder_its_first_episode_found() {
    // Episode 1 is served by the source that names 0.19.x's folder,
    // episode 2 by one that names none. With nothing kept between them
    // (a play that names no Kitsu entry keeps nothing), the range's own
    // filing keeps the folder.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let chosen = tempfile::tempdir().expect("dir");
    let folder = released_tree(chosen.path());
    let mut filing = Filing::new(&seated.state, "", chosen.path());
    let first = filing.place(Some(&filed("1", None)), "Show 1", "1");
    assert_eq!(first.dir, folder);
    let second = filing.place(None, "Show 1", "2");
    assert_eq!(second.dir, folder);
    assert_eq!(second.stem, "Show One - The Series Episode 2");
}

#[cfg(unix)]
#[tokio::test]
async fn a_stale_gone_mark_the_play_clears_does_not_hide_the_released_row() {
    // Kitsu once answered the entry gone; this download's own read of
    // the entry finds it again and takes the mark. The released row
    // naming the entry is read after that, and its folder is found.
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    released_row(&seated.state, "Show One (TV)");
    crate::cache::meta_cache_put(
        &seated.state.cache_pool,
        &format!("{}1", crate::cache::families::KITSU_GONE),
        "1",
        3600,
    )
    .expect("the old mark");
    let (bin, dest) = (
        tempfile::tempdir().expect("bin"),
        tempfile::tempdir().expect("dest"),
    );
    let folder = dest.path().join("Show One (TV)");
    std::fs::create_dir(&folder).expect("the old folder");
    stage_tool(bin.path(), &bin.path().join("calls.log"));
    let done = download_one(&seated, bin.path(), dest.path(), "2", &[]).await;
    assert_eq!(done.dest_dir, folder.to_string_lossy());
}

#[test]
fn one_folder_written_two_ways_keeps_one_name() {
    let dir = tempfile::tempdir().expect("dir");
    let plain = dir.path().to_path_buf();
    let slashed = std::path::PathBuf::from(format!("{}/", plain.display()));
    let dotted = plain.join(".");
    assert_eq!(kept_name_key("1", &plain), kept_name_key("1", &slashed));
    assert_eq!(kept_name_key("1", &plain), kept_name_key("1", &dotted));
}

#[cfg(unix)]
#[path = "play_sources_download_down_test.rs"]
mod down;

#[cfg(unix)]
#[path = "play_sources_download_limit_test.rs"]
mod limit;
