//! The Debug page's flag overrides: a value per declared flag that
//! beats the signed file, the cache and the defaults. Only a build
//! with the `flag-overrides` cargo feature has this module — a debug
//! build, `cargo test`, and a package built from a branch. A release is
//! built without it, so a released app has no way to switch a flag but
//! the signed file.
//!
//! The overrides live in `flag-overrides.json` in the app's config
//! directory ([`crate::config::paths::flag_overrides`]):
//!
//! ```json
//! { "overrides": { "hero_airing_first": true } }
//! ```
//!
//! A flag the file does not name has no override and follows the
//! launch's flags as they were decided. A name no flag is declared
//! under, and a value the flag's declaration does not allow, are
//! ignored, and dropped when the file is next written.
//!
//! **When they apply.** At the launch, once: the store takes the saved
//! overrides before it settles ([`super::store::FlagStore::adopt`]) and
//! lays them over the decided flags when it does. Saving a switch
//! changes the file, not the running launch. The renderer's flags are
//! fixed when its window opens, and the backend's readers act on the
//! settled flags, so a change applied mid-session would leave the two
//! disagreeing; it applies the next time the app starts.
//!
//! **Test runs.** A test run (`ANI_GUI_UNATTENDED=1`) reads no
//! overrides, exactly as before they existed, unless the test asks for
//! them with [`OPT_IN_ENV`]` = 1` ([`honoured`]). So overrides saved in
//! a real profile never reach a test that did not save them itself.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::path::Path;

use super::decl::{FlagDecl, FlagValue};
use super::resolve::Resolved;

/// The test-run switch that lets a test run read the profile's
/// overrides. Means nothing outside a test run, where they are always
/// read.
pub const OPT_IN_ENV: &str = "ANI_GUI_TEST_FLAG_OVERRIDES";

/// The largest overrides file read. A value per declared flag takes
/// well under a kilobyte.
pub const MAX_BYTES: usize = 64 * 1024;

/// The saved overrides: a value per declared flag that has one.
pub type Overrides = BTreeMap<&'static str, bool>;

/// Whether a launch reads the overrides: always, unless it is a test
/// run (`unattended` is `1`), which reads them only when `opt_in` is
/// `1` as well.
#[must_use]
pub fn honoured(unattended: Option<&OsStr>, opt_in: Option<&OsStr>) -> bool {
    let one = Some(OsStr::new("1"));
    unattended != one || opt_in == one
}

/// The overrides `bytes` hold for `decls`. Anything that is not a
/// file of the documented shape is no overrides at all; inside one, a
/// name no declaration has and a value its declaration does not allow
/// are skipped, one at a time.
#[must_use]
pub fn parse(decls: &[FlagDecl], bytes: &[u8]) -> Overrides {
    if bytes.len() > MAX_BYTES {
        return Overrides::new();
    }
    let Ok(serde_json::Value::Object(mut top)) = serde_json::from_slice(bytes) else {
        return Overrides::new();
    };
    let Some(serde_json::Value::Object(inner)) = top.remove("overrides") else {
        return Overrides::new();
    };
    decls
        .iter()
        .filter_map(|d| {
            let raw = inner.get(d.name)?;
            let FlagValue::Bool(v) = d.accept(raw)?;
            Some((d.name, v))
        })
        .collect()
}

/// The file's bytes for `overrides`.
#[must_use]
pub fn serialize(overrides: &Overrides) -> Vec<u8> {
    let mut bytes = serde_json::to_vec_pretty(&serde_json::json!({ "overrides": overrides }))
        .unwrap_or_default();
    bytes.push(b'\n');
    bytes
}

/// `base` with every override laid over it.
#[must_use]
pub fn apply(base: &Resolved, decls: &[FlagDecl], overrides: &Overrides) -> Resolved {
    let mut flags = base.clone();
    for decl in decls {
        let Some(&v) = overrides.get(decl.name) else {
            continue;
        };
        if let Some(value) = decl.accept(&serde_json::Value::Bool(v)) {
            flags.set(decl.name, value);
        }
    }
    flags
}

/// `saved` with `name`'s override set to `value`, or removed when
/// `value` is `None`; `None` when no flag in `decls` is named `name`.
#[must_use]
pub fn with_set(
    decls: &[FlagDecl],
    saved: &Overrides,
    name: &str,
    value: Option<bool>,
) -> Option<Overrides> {
    let decl = decls.iter().find(|d| d.name == name)?;
    let mut next = saved.clone();
    match value {
        Some(v) => next.insert(decl.name, v),
        None => next.remove(decl.name),
    };
    Some(next)
}

/// The overrides saved at `path`; none when it is missing, unreadable
/// or not an overrides file.
#[must_use]
pub fn read(path: &Path, decls: &[FlagDecl]) -> Overrides {
    try_read(path, decls).unwrap_or_default()
}

/// [`read`] for a caller that writes what it makes of them: a file that
/// is there and cannot be read is an error, not one with none in it.
///
/// # Errors
/// The read's failure, unless the file was never written.
pub fn try_read(path: &Path, decls: &[FlagDecl]) -> std::io::Result<Overrides> {
    Ok(crate::kept_file::read(path)?.map_or_else(Overrides::new, |bytes| parse(decls, &bytes)))
}

/// Write `overrides` to `path`, or to the file a link there ends at,
/// whole or not at all: to a `.part` file beside it first, then renamed
/// over it ([`crate::kept_file::replace`]).
///
/// # Errors
/// The I/O error that stopped the write.
pub fn write(path: &Path, overrides: &Overrides) -> std::io::Result<()> {
    crate::kept_file::replace(path, ".part", &serialize(overrides))
}

#[cfg(test)]
#[path = "overrides_test.rs"]
mod tests;

#[cfg(test)]
#[path = "overrides_prop_test.rs"]
mod prop_tests;
