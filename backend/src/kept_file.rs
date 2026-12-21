//! Reading a file the app keeps, and telling a file that was never
//! written from one that is there and out of reach.
//!
//! The history, the numbering beside it, the onboarding record and the
//! flag overrides are each read, changed and written back whole
//! ([`crate::whole_file`]). A read that answers "nothing there" for a
//! file that is only out of reach would have the next write put a new,
//! nearly empty file in its place. So only a file known to be missing
//! reads as none; every other failure is an error, and the caller
//! writes nothing.
//!
//! **A link that leads nowhere is out of reach, not missing.** The
//! system reports its target as "not found", the same answer as for a
//! file that was never written. But somebody made the link, to a file
//! or a folder they keep elsewhere: a drive that is not mounted, a
//! network folder that went away. That holds for the file's own name
//! and for every folder above it, so each is looked at. The cost is a
//! link made to a file that does not exist yet: the app does not create
//! that file, and says it could not be read until it is there.
//!
//! **So is a full path with nothing at its root.** On Windows a drive
//! letter or a network folder that went away is reported as not found
//! from the top down. A file that was never written always has its
//! drive.
//!
//! What this cannot see, with no link on the way: a mount point whose
//! drive is not mounted is an ordinary empty folder, and a mount point
//! the system removes when the drive goes (`/media/<user>/<label>` on
//! Linux, `/Volumes/<name>` on macOS) is a folder never created. Neither
//! can be told from a new profile.
//!
//! A write still replaces a link at the file's own name with the file
//! itself, once the file could be read ([`crate::whole_file`]): nothing
//! is lost, and what the link named is no longer written to. A link at a
//! folder above it stays.

use std::io::{Error, ErrorKind};
use std::path::Path;

/// What the file at `path` holds; `None` when it was never written.
///
/// # Errors
/// The file is there, or may be, and could not be read. The path and
/// the reason are in the default log.
pub fn read(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    bytes(path).inspect_err(|e| unread(path, e))
}

/// [`read`], for a file of text.
///
/// # Errors
/// As [`read`]; a file that is not UTF-8 is one that could not be read.
pub fn read_text(path: &Path) -> std::io::Result<Option<String>> {
    bytes(path)
        .and_then(|found| {
            found
                .map(String::from_utf8)
                .transpose()
                .map_err(|e| Error::new(ErrorKind::InvalidData, e))
        })
        .inspect_err(|e| unread(path, e))
}

fn unread(path: &Path, error: &Error) {
    tracing::warn!(path = %path.display(), error = %error, "could not read the file");
}

fn bytes(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match std::fs::read(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => {
            if missing(path)? {
                return Ok(None);
            }
            // Written between the two looks.
            std::fs::read(path).map(Some)
        }
        read => read.map(Some),
    }
}

/// Whether nothing is at `path`: no file, and no link on the way to it
/// that leads nowhere.
///
/// # Errors
/// It could not be told, a link leads nowhere, or the path is a full
/// one with nothing at its root.
pub fn missing(path: &Path) -> std::io::Result<bool> {
    for at in path.ancestors().filter(|p| !p.as_os_str().is_empty()) {
        match std::fs::symlink_metadata(at) {
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(e),
            // The nearest thing that is there. A folder with the rest of
            // the path missing under it, unless it is a link that leads
            // nowhere.
            Ok(_) => {
                return match std::fs::metadata(at) {
                    Ok(_) => Ok(at != path),
                    Err(e) => Err(Error::other(format!(
                        "{} is there and leads nowhere: {e}",
                        at.display()
                    ))),
                }
            }
        }
    }
    // Nothing all the way up: a relative path names a file never
    // written; a full one has lost its drive.
    if path.is_absolute() {
        return Err(root_gone(path));
    }
    Ok(true)
}

/// The error for a full path with nothing at its root.
fn root_gone(path: &Path) -> Error {
    Error::other(format!("nothing is at the root of {}", path.display()))
}

#[cfg(test)]
#[path = "kept_file_test.rs"]
mod tests;
