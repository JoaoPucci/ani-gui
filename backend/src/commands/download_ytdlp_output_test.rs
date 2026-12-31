use super::{ytdlp_output, ytdlp_output_within, WINDOWS_WORKING_FOLDER_MAX};
use proptest::prelude::*;
use std::path::{Path, PathBuf};

/// Whether `name` holds only characters no environment-variable
/// expansion or `~` reads.
fn plain(name: &std::ffi::OsStr) -> bool {
    name.to_string_lossy()
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

/// A path's length in UTF-16 units, the unit Windows measures it in.
fn units(path: &Path) -> usize {
    path.as_os_str().to_string_lossy().encode_utf16().count()
}

/// Where yt-dlp writes, given the folder it runs in and its `-o`: the
/// `-o` read the way yt-dlp reads a doubled percent, and with the `.`
/// folder its path normalising drops.
fn written(cwd: Option<&Path>, output: &std::ffi::OsStr) -> PathBuf {
    let output = PathBuf::from(output.to_string_lossy().replace("%%", "%"));
    let output: PathBuf = output
        .components()
        .filter(|c| *c != std::path::Component::CurDir)
        .collect();
    cwd.map_or(output.clone(), |dir| dir.join(&output))
}

#[test]
fn yt_dlp_runs_in_the_scratch_folder_and_is_given_its_name_alone() {
    for folder in [
        "$USER-anime",
        "${HOME}",
        "%USERPROFILE%",
        "%(id)s",
        "~shows",
        "plain",
    ] {
        let dir = Path::new("/downloads").join(folder).join(".ani-gui-parts");
        let scratch = dir.join(".ani-gui-41-00ab12cd34ef5678-0.part.mp4");
        let (cwd, name) = ytdlp_output_within(&scratch, Some(WINDOWS_WORKING_FOLDER_MAX));
        assert_eq!(cwd, Some(dir.as_path()), "{folder}");
        assert_eq!(name, ".ani-gui-41-00ab12cd34ef5678-0.part.mp4", "{folder}");
        assert!(plain(&name), "{folder}: {name:?}");
    }
}

#[test]
fn the_names_the_working_folder_makes_hold_nothing_an_expansion_reads() {
    let dest = tempfile::tempdir().expect("dest");
    let hold = super::super::parts::Hold::take(dest.path(), false).expect("hold");
    // The scratch is the one name of the folder's that yt-dlp is given.
    for _ in 0..3 {
        let scratch = super::super::scratch::scratch_path(&hold);
        let (cwd, name) = ytdlp_output_within(&scratch, None);
        assert_eq!(cwd, scratch.parent());
        assert!(plain(&name), "{name:?}");
    }
}

#[test]
fn a_folder_too_deep_to_run_in_runs_yt_dlp_in_its_deepest_ancestor_that_fits() {
    // Windows starts no process in a working folder past its cap, where
    // the `-o` the folder used to go in reached it.
    let deep = Path::new("C:/downloads/%shows%")
        .join("a".repeat(120))
        .join("b".repeat(120))
        .join(".ani-gui-parts");
    let scratch = deep.join(".ani-gui-41-00ab12cd34ef5678-0.part.mp4");
    assert!(units(&deep) > WINDOWS_WORKING_FOLDER_MAX);
    let (cwd, output) = ytdlp_output_within(&scratch, Some(WINDOWS_WORKING_FOLDER_MAX));
    let cwd = cwd.expect("a folder to run in");
    assert!(
        units(cwd) <= WINDOWS_WORKING_FOLDER_MAX,
        "{}",
        cwd.display()
    );
    assert!(
        scratch
            .parent()
            .is_some_and(|p| p.starts_with(cwd) && p != cwd),
        "{}",
        cwd.display()
    );
    assert_eq!(
        cwd,
        Path::new("C:/downloads/%shows%").join("a".repeat(120)),
        "the deepest that fits"
    );
    assert_eq!(written(Some(cwd), &output), scratch);
}

#[test]
fn a_first_folder_named_like_a_home_past_the_cap_is_not_read_as_one() {
    // yt-dlp expands a leading `~name` as that user's home before it
    // expands variables, and the folder past the cap is the first thing
    // in the `-o`.
    let scratch = Path::new("C:/d")
        .join(format!("~shows{}", "x".repeat(40)))
        .join(".ani-gui-parts")
        .join(".ani-gui-1-0000000000000001-0.part.mp4");
    let (cwd, output) = ytdlp_output_within(&scratch, Some(5));
    assert_eq!(cwd, Some(Path::new("C:/d")));
    let output = output.to_string_lossy().into_owned();
    assert!(!output.starts_with('~'), "{output}");
    assert!(output.starts_with('.'), "{output}");
    assert_eq!(written(cwd, std::ffi::OsStr::new(&output)), scratch);
}

#[cfg(unix)]
#[test]
fn a_percent_is_doubled_in_a_name_that_is_not_unicode() {
    use std::os::unix::ffi::OsStrExt;
    let scratch = Path::new("/d").join(std::ffi::OsStr::from_bytes(b"\xff%x"));
    let (_, output) = ytdlp_output_within(&scratch, None);
    assert_eq!(output.as_bytes(), b"\xff%%x");
}

#[test]
fn an_empty_search_folder_keeps_meaning_the_apps_own_working_folder() {
    assert_eq!(
        super::anchored(Path::new("")),
        std::env::current_dir().expect("cwd")
    );
}

#[test]
fn a_percent_past_the_folder_yt_dlp_runs_in_is_doubled() {
    let scratch = Path::new("C:/d")
        .join(format!("%USERPROFILE%{}", "x".repeat(40)))
        .join(".ani-gui-parts")
        .join(".ani-gui-1-0000000000000001-0.part.mp4");
    let (cwd, output) = ytdlp_output_within(&scratch, Some(5));
    assert_eq!(cwd, Some(Path::new("C:/d")));
    let output = output.to_string_lossy().into_owned();
    assert!(output.contains("%%USERPROFILE%%"), "{output}");
}

/// The platform's own cap: Windows' working-folder limit there, and
/// none elsewhere, where a working folder is capped only as every
/// path is.
#[test]
fn the_cap_is_windows_own() {
    let deep = Path::new("/d").join("a".repeat(300)).join(".ani-gui-parts");
    let scratch = deep.join(".ani-gui-1-0000000000000001-0.part.mp4");
    let (cwd, _) = ytdlp_output(&scratch);
    let deep = super::anchored(&deep);
    if cfg!(windows) {
        assert_ne!(cwd, Some(deep));
    } else {
        assert_eq!(cwd, Some(deep));
    }
}

proptest! {
    /// Whatever the download folder is called, yt-dlp's `-o` is the
    /// scratch's own name, and the folder is where it runs.
    #[test]
    fn the_folder_never_reaches_the_output_template(
        folder in "[A-Za-z0-9 $%{}()~._-]{1,24}",
    ) {
        let dir = Path::new("/downloads").join(&folder).join(".ani-gui-parts");
        let scratch = dir.join(".ani-gui-7-0000000000000001-3.part.mp4");
        let (cwd, name) = ytdlp_output_within(&scratch, Some(WINDOWS_WORKING_FOLDER_MAX));
        prop_assert_eq!(cwd, Some(dir.as_path()));
        prop_assert_eq!(name.as_os_str(), std::ffi::OsStr::new(".ani-gui-7-0000000000000001-3.part.mp4"));
    }

    /// Under any cap, the folder yt-dlp runs in fits it, and what it
    /// writes is the scratch; the scratch's own folder whenever that
    /// fits.
    #[test]
    fn yt_dlp_writes_the_scratch_from_a_folder_within_the_cap(
        folders in prop::collection::vec("[A-Za-z0-9 $%~._-]{1,40}", 1..8),
        max in 3usize..300,
    ) {
        let mut dir = PathBuf::from("/d");
        for f in &folders {
            dir.push(f);
        }
        let scratch = dir.join(".ani-gui-7-0000000000000001-3.part.mp4");
        let (cwd, output) = ytdlp_output_within(&scratch, Some(max));
        if let Some(cwd) = cwd {
            prop_assert!(units(cwd) <= max);
        }
        prop_assert_eq!(written(cwd, &output), scratch.clone());
        prop_assert!(!output.to_string_lossy().starts_with('~'));
        if units(&dir) <= max {
            prop_assert_eq!(cwd, Some(dir.as_path()));
        }
    }
}

/// A folder under `root`, padded to exactly `len` UTF-16 units.
#[cfg(windows)]
fn padded(root: &Path, len: usize) -> PathBuf {
    let mut dir = root.to_path_buf();
    while units(&dir) < len {
        // A separator and up to 200 units a folder, the last one sized
        // to land on `len` with a folder of at least one unit.
        let left = len - units(&dir) - 1;
        let take = if left > 200 { 200.min(left - 2) } else { left };
        dir.push("a".repeat(take));
    }
    assert_eq!(units(&dir), len);
    dir
}

/// On Windows itself: a process starts in a working folder at the cap
/// and not in one a unit past it, and the folder [`ytdlp_output`]
/// chooses for a scratch past it is one a process starts in.
#[cfg(windows)]
#[test]
fn windows_starts_a_process_at_the_cap_and_not_a_unit_past_it() {
    let root = tempfile::tempdir().expect("root");
    let root = super::anchored(root.path());
    assert!(
        units(&root) < WINDOWS_WORKING_FOLDER_MAX - 10,
        "{}",
        root.display()
    );
    let at = padded(&root.join("at"), WINDOWS_WORKING_FOLDER_MAX);
    let past = padded(&root.join("past"), WINDOWS_WORKING_FOLDER_MAX + 1);
    std::fs::create_dir_all(&at).expect("a folder at the cap");
    std::fs::create_dir_all(&past).expect("a folder past it");
    let run = |dir: &Path| {
        std::process::Command::new("cmd.exe")
            .args(["/C", "exit", "0"])
            .current_dir(dir)
            .status()
    };
    let started = run(&at);
    assert!(
        started.as_ref().is_ok_and(|s| s.success()),
        "at the cap: {started:?}"
    );
    // Windows refuses to create the process; wine creates it and it
    // fails to start. Either way nothing runs there.
    let refused = run(&past);
    assert!(
        !refused.as_ref().is_ok_and(|s| s.success()),
        "a unit past the cap: {refused:?}"
    );
    let scratch = past.join(".ani-gui-1-0000000000000001-0.part.mp4");
    let (cwd, _) = ytdlp_output(&scratch);
    let cwd = cwd.expect("a folder to run in");
    let chosen = run(&cwd);
    assert!(
        chosen.as_ref().is_ok_and(|s| s.success()),
        "{}: {chosen:?}",
        cwd.display()
    );
}

#[test]
fn a_relative_scratch_is_measured_and_run_in_as_the_full_path() {
    let scratch = Path::new("rel/.ani-gui-parts/.ani-gui-1-0000000000000001-0.part.mp4");
    let (cwd, _) = ytdlp_output(scratch);
    let cwd = cwd.expect("a folder to run in");
    assert!(cwd.is_absolute(), "{}", cwd.display());
    assert_eq!(
        cwd,
        std::env::current_dir()
            .expect("cwd")
            .join("rel/.ani-gui-parts")
    );
}

#[cfg(windows)]
#[test]
fn a_percent_is_doubled_in_a_windows_name_that_is_not_unicode() {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    let name = std::ffi::OsString::from_wide(&[0xD800, 0x25, 0x78]);
    let scratch = Path::new("C:/d").join(name);
    let (_, output) = ytdlp_output_within(&scratch, None);
    assert_eq!(
        output.encode_wide().collect::<Vec<u16>>(),
        vec![0xD800, 0x25, 0x25, 0x78]
    );
}
