//! The ways a file the app keeps can be there and out of reach: its
//! name in the app's folder, or the folder itself, is a link into a
//! folder that has gone (a drive not mounted) or that may not be
//! opened. Every store that reads a file before it writes it is tested
//! in all of them.
//!
//! `path.exists()` says no in each, and the system calls a link's
//! missing target "not found", as it does a file that was never there.

use std::path::{Path, PathBuf};

/// One way for a file to be out of reach, with the file on its drive.
pub(crate) struct Case {
    /// What the case is, for a failure's message.
    pub(crate) name: &'static str,
    /// The folder the app is given.
    pub(crate) app: PathBuf,
    /// The link in the way, and what it named when it was made.
    link: (PathBuf, PathBuf),
    drive: PathBuf,
    shut: bool,
    _dir: tempfile::TempDir,
}

/// Every case for the file called `file`, in reach until
/// [`Case::out_of_reach`]. The cases of a folder that may not be opened
/// are Unix's, where a test can shut one.
pub(crate) fn all(file: &str) -> Vec<Case> {
    let ways: &[(&'static str, bool, bool)] = &[
        ("the file is a link to a folder that has gone", false, false),
        (
            "its folder is a link to a folder that has gone",
            true,
            false,
        ),
        #[cfg(unix)]
        ("the file is a link into a folder that is shut", false, true),
        #[cfg(unix)]
        (
            "its folder is a link into a folder that is shut",
            true,
            true,
        ),
    ];
    ways.iter()
        .map(|&(name, whole_folder, shut)| {
            let dir = tempfile::tempdir().expect("tempdir");
            let app = dir.path().join("app");
            let drive = dir.path().join("drive");
            let kept = drive.join("ani-gui");
            std::fs::create_dir_all(&kept).expect("the drive");
            let link = if whole_folder {
                link_folder(&kept, &app);
                (app.clone(), kept)
            } else {
                std::fs::create_dir(&app).expect("the app's folder");
                let real = kept.join(file);
                link_file(&real, &app.join(file));
                (app.join(file), real)
            };
            Case {
                name,
                app,
                link,
                drive,
                shut,
                _dir: dir,
            }
        })
        .collect()
}

impl Case {
    /// Put the drive out of reach. False where that cannot be done: a
    /// shut folder stops nobody running as root.
    pub(crate) fn out_of_reach(&self) -> bool {
        if self.shut {
            shut(&self.drive, true);
            return std::fs::read_dir(&self.drive).is_err();
        }
        std::fs::rename(&self.drive, self.away()).expect("the drive goes");
        true
    }

    /// Bring the drive back.
    pub(crate) fn back(&self) {
        if self.shut {
            shut(&self.drive, false);
        } else {
            std::fs::rename(self.away(), &self.drive).expect("the drive is back");
        }
    }

    /// Whether the link still stands as it was made.
    pub(crate) fn still_linked(&self) -> bool {
        std::fs::read_link(&self.link.0).is_ok_and(|to| to == self.link.1)
    }

    fn away(&self) -> PathBuf {
        self.drive.with_file_name("drive-away")
    }
}

impl Drop for Case {
    /// A shut folder is opened again, so its files can be removed.
    fn drop(&mut self) {
        if self.shut {
            shut(&self.drive, false);
        }
    }
}

#[cfg(unix)]
fn shut(folder: &Path, shut: bool) {
    use std::os::unix::fs::PermissionsExt;
    let mode = if shut { 0o000 } else { 0o755 };
    let _ = std::fs::set_permissions(folder, std::fs::Permissions::from_mode(mode));
}

#[cfg(not(unix))]
fn shut(_: &Path, _: bool) {
    unreachable!("no case shuts a folder here");
}

#[cfg(unix)]
pub(crate) fn link_file(to: &Path, at: &Path) {
    std::os::unix::fs::symlink(to, at).expect("link");
}

#[cfg(unix)]
fn link_folder(to: &Path, at: &Path) {
    std::os::unix::fs::symlink(to, at).expect("link");
}

#[cfg(windows)]
pub(crate) fn link_file(to: &Path, at: &Path) {
    std::os::windows::fs::symlink_file(to, at).expect("link");
}

#[cfg(windows)]
fn link_folder(to: &Path, at: &Path) {
    std::os::windows::fs::symlink_dir(to, at).expect("link");
}

/// A file the app keeps that is a link, in reach, to a file kept
/// elsewhere (a sync folder): by a full path, by a relative one,
/// through a second link, and by a relative one inside a folder that is
/// itself a link.
pub(crate) struct Linked {
    /// What the case is, for a failure's message.
    pub(crate) name: &'static str,
    /// The folder the app is given; the file in it is the link.
    pub(crate) app: PathBuf,
    /// The file the links end at.
    pub(crate) real: PathBuf,
    link: (PathBuf, PathBuf),
    _dir: tempfile::TempDir,
}

/// Every [`Linked`] case for the file called `file`, holding `body`.
pub(crate) fn linked(file: &str, body: &[u8]) -> Vec<Linked> {
    let ways: &[&'static str] = &[
        "the file is a link by a full path",
        "the file is a link by a relative path",
        "the file is a link to a link",
        "the file is a relative link in a linked folder",
    ];
    ways.iter()
        .enumerate()
        .map(|(way, &name)| {
            let dir = tempfile::tempdir().expect("tempdir");
            // The fourth way's app folder is a link to one kept beside
            // the synced folder, elsewhere: `..` from the file's link
            // leads there, not to the folder holding the app's link.
            let (app, home) = if way == 3 {
                let real = dir.path().join("elsewhere");
                std::fs::create_dir_all(real.join("app")).expect("the real folder");
                let app = dir.path().join("app");
                link_folder(&real.join("app"), &app);
                (app, real)
            } else {
                (dir.path().join("app"), dir.path().to_path_buf())
            };
            let synced = home.join("synced");
            std::fs::create_dir_all(&app).expect("the app's folder");
            std::fs::create_dir_all(&synced).expect("the synced folder");
            let real = synced.join(file);
            std::fs::write(&real, body).expect("the file");
            let to = match way {
                0 => real.clone(),
                1 | 3 => Path::new("..").join("synced").join(file),
                _ => {
                    let middle = dir.path().join("middle");
                    link_file(&real, &middle);
                    middle
                }
            };
            let at = app.join(file);
            link_file(&to, &at);
            Linked {
                name,
                app,
                real,
                link: (at, to),
                _dir: dir,
            }
        })
        .collect()
}

impl Linked {
    /// Whether the link still stands as it was made.
    pub(crate) fn still_linked(&self) -> bool {
        std::fs::read_link(&self.link.0).is_ok_and(|to| to == self.link.1)
    }
}
