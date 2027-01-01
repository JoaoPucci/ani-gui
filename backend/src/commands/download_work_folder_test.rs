use super::{candidates, take_for};
use crate::commands::download::parts::{parts_dir, Hold};
use crate::commands::download::ytdlp_output::units;
use proptest::prelude::*;
use std::path::{Path, PathBuf};

/// A cap that `root`'s working folder fits exactly.
fn cap_for(root: &Path) -> usize {
    units(&parts_dir(root))
}

/// The names directly in `dir`, sorted.
fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .expect("a folder")
        .map(|e| {
            e.expect("an entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    names.sort();
    names
}

#[test]
fn a_folder_too_deep_uses_the_chosen_folder_s_working_folder() {
    let root = Path::new("/d/Anime");
    let dest = root.join("A Show Named At Some Length");
    assert_eq!(
        candidates(&dest, Some(root), Some(cap_for(root))),
        vec![root]
    );
}

#[test]
fn a_folder_that_fits_keeps_its_own() {
    let root = Path::new("/d/Anime");
    let dest = root.join("Show");
    assert!(candidates(&dest, Some(root), Some(cap_for(&dest))).is_empty());
    assert!(candidates(&dest, Some(root), None).is_empty());
}

#[test]
fn nothing_above_the_chosen_folder_is_a_candidate() {
    // The folder above the chosen one fits the cap; the chosen one and
    // the show's do not. The app never writes above the chosen folder.
    let above = Path::new("/d");
    let root = above.join("A Download Folder Named At Some Length");
    let dest = root.join("Show");
    assert!(candidates(&dest, Some(&root), Some(cap_for(above))).is_empty());
    // Nor without a chosen folder, or with one `dest` is not in.
    assert!(candidates(&dest, None, Some(cap_for(above))).is_empty());
    assert!(candidates(&dest, Some(Path::new("/e")), Some(cap_for(above))).is_empty());
}

proptest! {
    /// Every candidate is the chosen folder or inside it, above `dest`,
    /// its working folder within the cap, deepest first; and there are
    /// none when `dest`'s own fits.
    #[test]
    fn candidates_stay_inside_the_chosen_folder_and_fit(
        above in prop::collection::vec("[a-z]{1,12}", 0..4),
        below in prop::collection::vec("[a-z]{1,30}", 1..5),
        max in 1usize..120,
    ) {
        let mut root = PathBuf::from("/");
        for f in &above { root.push(f); }
        let mut dest = root.clone();
        for f in &below { dest.push(f); }
        let found = candidates(&dest, Some(&root), Some(max));
        // There is one exactly when the show's own is too deep and the
        // chosen folder's, the shallowest a transfer may use, fits.
        prop_assert_eq!(
            found.is_empty(),
            units(&parts_dir(&dest)) <= max || units(&parts_dir(&root)) > max
        );
        for c in &found {
            prop_assert!(c.starts_with(&root) && *c != dest.as_path());
            prop_assert!(units(&parts_dir(c)) <= max);
        }
        prop_assert!(found.windows(2).all(|w| w[0].starts_with(w[1]) && w[0] != w[1]));
    }
}

#[tokio::test]
async fn a_transfer_too_deep_writes_in_the_chosen_folder_s_working_folder() {
    let top = tempfile::tempdir().expect("top");
    let root = top.path().join("root");
    let dest = root.join("A Show Named At Some Length");
    std::fs::create_dir_all(&dest).expect("dest");
    let target = dest.join("Show Episode 1.mp4");
    let hold = take_for(&target, Some(&root), Some(cap_for(&root)))
        .await
        .expect("a hold");
    assert_eq!(hold.dir(), parts_dir(&root));
    assert_eq!(
        names(top.path()),
        vec!["root".to_string()],
        "nothing above root"
    );
    drop(hold);
    assert_eq!(
        names(&root),
        vec!["A Show Named At Some Length".to_string()],
        "the working folder goes with its last hold, and the probe left nothing"
    );
    assert!(names(&dest).is_empty(), "nor in the show's folder");
}

#[tokio::test]
async fn nothing_is_created_above_the_chosen_folder() {
    let top = tempfile::tempdir().expect("top");
    let root = top.path().join("A Download Folder Named At Some Length");
    let dest = root.join("Show");
    std::fs::create_dir_all(&dest).expect("dest");
    let hold = take_for(
        &dest.join("Show Episode 1.mp4"),
        Some(&root),
        Some(cap_for(top.path())),
    )
    .await
    .expect("a hold");
    assert_eq!(hold.dir(), parts_dir(&dest), "the folder's own, as before");
    assert_eq!(
        names(top.path()),
        vec!["A Download Folder Named At Some Length".to_string()]
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_chosen_folder_that_cannot_be_written_leaves_the_files_in_the_episode_s_own() {
    use std::os::unix::fs::PermissionsExt;
    let top = tempfile::tempdir().expect("top");
    let root = top.path().join("root");
    let dest = root.join("A Show Named At Some Length");
    std::fs::create_dir_all(&dest).expect("dest");
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o555)).expect("chmod");
    // A user the permission does not bind would make the case vacuous.
    let bound = std::fs::create_dir(root.join("probe")).is_err();
    let hold = take_for(
        &dest.join("Show Episode 1.mp4"),
        Some(&root),
        Some(cap_for(&root)),
    )
    .await;
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o755)).expect("chmod back");
    if !bound {
        return;
    }
    let hold = hold.expect("a hold");
    assert_eq!(hold.dir(), parts_dir(&dest));
}

#[tokio::test]
async fn what_a_dead_download_left_in_the_chosen_folder_s_working_folder_is_swept() {
    let top = tempfile::tempdir().expect("top");
    let root = top.path().join("root");
    let dest = root.join("A Show Named At Some Length");
    std::fs::create_dir_all(&dest).expect("dest");
    let leftover = |name: &str| {
        let dir = parts_dir(&root);
        std::fs::create_dir_all(&dir).expect("parts");
        let path = dir.join(name);
        std::fs::write(&path, b"most of an episode").expect("leftover");
        path
    };
    // A key no hold names: a download that is not running.
    let dead = leftover(".ani-gui-1-00000000000000aa-0.part.mp4.part");
    let hold = take_for(
        &dest.join("Show Episode 1.mp4"),
        Some(&root),
        Some(cap_for(&root)),
    )
    .await
    .expect("a deep transfer's hold");
    assert!(!dead.exists(), "a deep transfer sweeps it");
    drop(hold);
    // And so does a download into the chosen folder itself.
    let dead = leftover(".ani-gui-1-00000000000000bb-0.part.mp4.part");
    drop(Hold::take(&root, true).expect("a download into the chosen folder"));
    assert!(
        !dead.exists(),
        "a download into the chosen folder sweeps it"
    );
}

/// On Windows itself: a show's folder too deep for a working folder,
/// named with a `$NAME` and a `%NAME%` Windows defines, gets yt-dlp a
/// working folder that starts a process and a bare `-o`, and the
/// finished file moves down into the show's folder.
#[cfg(windows)]
#[tokio::test]
async fn windows_moves_a_file_down_from_the_working_folder_that_fits() {
    use crate::commands::download::ytdlp_output::{working_folder_max, ytdlp_output};
    let top = tempfile::tempdir().expect("top");
    let root = super::super::ytdlp_output::anchored(&top.path().join("root"));
    let dest = root
        .join("$USERNAME %USERNAME%")
        .join("a".repeat(120))
        .join("b".repeat(120));
    std::fs::create_dir_all(&dest).expect("a deep show folder");
    let target = dest.join("Show Episode 1.mp4");
    let hold = take_for(&target, Some(&root), working_folder_max())
        .await
        .expect("a hold");
    assert_ne!(
        hold.dir(),
        parts_dir(&dest).as_path(),
        "the show's own is too deep"
    );
    assert!(hold.dir().starts_with(&root), "{}", hold.dir().display());
    let scratch = hold.part(".part.mp4");
    let (cwd, output) = ytdlp_output(&scratch);
    assert_eq!(cwd.as_deref(), Some(hold.dir()));
    assert_eq!(Some(output.as_os_str()), scratch.file_name());
    let ran = std::process::Command::new("cmd.exe")
        .args(["/C", "exit", "0"])
        .current_dir(hold.dir())
        .status();
    assert!(ran.as_ref().is_ok_and(|s| s.success()), "{ran:?}");
    std::fs::write(&scratch, b"video").expect("the tool's file");
    let published = crate::commands::download::publish(&scratch, &target).await;
    assert!(published.is_ok(), "{published:?}");
    assert_eq!(std::fs::read(&target).expect("the episode"), b"video");
}

#[tokio::test]
async fn what_a_dead_download_left_in_the_show_s_own_working_folder_is_swept_too() {
    // A deep transfer writes in the chosen folder's working folder, but
    // the show's own still collects files: a subtitle's scratch, and a
    // fallback run's. A deep transfer sweeps that one as well, as every
    // transfer into the show's folder always has.
    let top = tempfile::tempdir().expect("top");
    let root = top.path().join("root");
    let dest = root.join("A Show Named At Some Length");
    std::fs::create_dir_all(parts_dir(&dest)).expect("the show's working folder");
    let dead = parts_dir(&dest).join(".ani-gui-1-00000000000000cc-0.part.mp4.part");
    std::fs::write(&dead, b"most of an episode").expect("leftover");
    let hold = take_for(
        &dest.join("Show Episode 1.mp4"),
        Some(&root),
        Some(cap_for(&root)),
    )
    .await
    .expect("a deep transfer's hold");
    assert_eq!(hold.dir(), parts_dir(&root));
    assert!(!dead.exists(), "the show's own working folder is swept");
    drop(hold);
    assert!(names(&dest).is_empty(), "and goes once it is empty");
}
