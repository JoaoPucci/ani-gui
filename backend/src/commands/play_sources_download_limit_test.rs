//! A known limit of where a download in the video sources files a show,
//! pinned as it stands (`docs/sources.md`, "A download"): a show 0.19.0
//! or earlier downloaded into a folder, with no row of its play in the
//! watch history, is filed in a second show folder under Kitsu's title
//! when a source asked by number serves the download. That source tells
//! no title of the show's, and nothing on disk says the old folder is
//! this show's. When the limit is lifted, this test is updated with it.
//!
//! Unix-only, like every case that stages a stub tool as a shell
//! script.

use super::*;
use crate::api::play_routes::tests::{kitsu, seated_titled, Holding};

/// Known limit: the folder 0.19.0 filed the show in, under the title the
/// source with a list of its own gives it, is not found when a source
/// asked by number serves the next download. The episode goes to a new
/// folder under Kitsu's title, beside the old one. Update this test when
/// the limit is lifted.
#[tokio::test]
async fn known_limit_a_0_19_folder_is_passed_over_when_a_source_asked_by_number_serves() {
    let kitsu = kitsu().await;
    // The listing source lists the show as "Show 1 (TV)", Kitsu as
    // "Show 1". Every source holds both episodes.
    let seated = seated_titled(&kitsu, true, &Holding::everything(), "Show 1 (TV)");
    let (bin, dest) = (
        tempfile::tempdir().expect("bin"),
        tempfile::tempdir().expect("dest"),
    );
    // 0.19.0's download of episode 1, under the listing source's title,
    // and no history row naming the show.
    let old = dest.path().join("Show 1 (TV)");
    std::fs::create_dir(&old).expect("0.19.0's folder");
    std::fs::write(old.join("Show 1 (TV) Episode 1.mp4"), b"video").expect("ep 1");
    let log = bin.path().join("calls.log");
    super::tests::stage_tool(bin.path(), &log);
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Show 1", "episode": "2", "mode": "sub", "kitsu_id": "1", "locale": "",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let flags = futures_util::FutureExt::now_or_never(crate::offer::mode::of(&seated.state));
    let Some(crate::offer::Mode::Sources(on)) = flags else {
        panic!("the switch is on");
    };
    let done = download_with_tools(
        &seated.state,
        on,
        &args,
        &bin.path().display().to_string(),
        |_| {},
    )
    .await
    .expect("the episode downloads");
    // A source asked by number served it; the listing source, the one
    // that knows the old title, was asked nothing.
    let calls = std::fs::read_to_string(&log).expect("the tool ran");
    assert!(
        calls.contains("https://cdn.invalid/1/2/master.m3u8"),
        "{calls}"
    );
    assert_eq!(seated.table.asked(), []);
    // The second folder, under Kitsu's title.
    let second = dest.path().join("Show 1");
    assert_eq!(done.dest_dir, second.to_string_lossy());
    assert!(second.join("Show 1 Episode 2.mp4").exists());
    // The old folder holds what it held.
    let kept: Vec<String> = std::fs::read_dir(&old)
        .expect("the old folder")
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(kept, ["Show 1 (TV) Episode 1.mp4"]);
}
