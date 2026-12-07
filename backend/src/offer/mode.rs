//! The mode a request runs in: the released way of finding video, or
//! the video sources.
//!
//! One rollout switch, [`VIDEO_SOURCES`], chooses, and it is read
//! here and nowhere else: an entry point asks [`of`] once and
//! branches on the [`Mode`] it is handed.
//!
//! [`Mode::Legacy`] is the switch off, which is also its default and
//! what every failure to read the flags file comes to. An entry point
//! in legacy mode calls the function the released build calls,
//! unchanged.
//!
//! [`Mode::Sources`] carries a [`SourcesOn`], which nothing outside
//! this module can make. Whatever belongs to the new mode alone takes
//! one as an argument: the catalogue's read for the video sources
//! ([`crate::foundation::show`]), which keeps rows of its own. So
//! code on the legacy path has nothing to call it with, and those
//! rows cannot be written with the switch off.
//!
//! The mode is one per launch. [`of`] reads the flags the launch
//! decided ([`crate::flags::FlagStore::settled`]), which are decided
//! once, so two requests of one launch never run in different modes.

use crate::app::AppState;
use crate::flags::{FlagDecl, FlagKind, Resolved};

/// The rollout switch for the video sources.
pub const VIDEO_SOURCES: FlagDecl = FlagDecl {
    name: "video_sources",
    kind: FlagKind::Rollout,
    safe_because: "on, an entry point that has been given the new branch asks the app's \
                   video sources in their fixed order, each answering for itself, in place \
                   of the one provider's walk; every source is a site the build already \
                   plays video from with the switch off, and nothing new is bundled or \
                   spawned. Off is the build's own path, the provider walk as released, \
                   with nothing of the sources' asked, read or kept",
};

/// Which way of finding video a request runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// The switch is off: the released path, unchanged.
    Legacy,
    /// The switch is on: the video sources. The value inside is what
    /// the new mode's own code is called with.
    Sources(SourcesOn),
}

/// That the mode was read and is the video sources'. Only [`mode`]
/// makes one, so holding one is having asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SourcesOn(());

/// The mode `flags` give: the video sources when the switch is on,
/// the released path for anything else.
#[must_use]
pub fn mode(flags: &Resolved) -> Mode {
    if flags.enabled(&VIDEO_SOURCES) {
        Mode::Sources(SourcesOn(()))
    } else {
        Mode::Legacy
    }
}

/// The mode of this launch: [`mode`] over the flags the launch
/// decided. A launch whose flags are not decided yet is waited on, for
/// as long as [`crate::flags::FlagStore::settled`] waits and no
/// longer, after which the launch is at its defaults and the mode is
/// the released path.
pub async fn of(state: &AppState) -> Mode {
    mode(&state.flags.settled().await)
}

/// The flag-matrix check with the switch off: the released path.
#[cfg(test)]
pub(crate) fn check_off(r: &Resolved) {
    assert_eq!(mode(r), Mode::Legacy);
}

/// The same, on: the video sources.
#[cfg(test)]
pub(crate) fn check_on(r: &Resolved) {
    assert!(matches!(mode(r), Mode::Sources(_)));
}

/// A flag store decided with the switch `on` or off, for a test's
/// state. Other modules' tests take their flags from here, so the
/// switch stays named in this file.
#[cfg(test)]
pub(crate) fn decided(on: bool) -> crate::flags::FlagStore {
    let store = crate::flags::FlagStore::pending(crate::flags::DECLARED);
    let doc: crate::flags::resolve::Document =
        std::iter::once((VIDEO_SOURCES.name.to_string(), serde_json::Value::Bool(on))).collect();
    store.settle(Some(&doc), crate::flags::store::Origin::File);
    store
}

/// The [`SourcesOn`] of a test's state, which the test built with the
/// switch on ([`decided`]).
///
/// # Panics
/// When the state's mode is the released path.
#[cfg(test)]
pub(crate) async fn on_in(state: &AppState) -> SourcesOn {
    match of(state).await {
        Mode::Sources(on) => on,
        Mode::Legacy => panic!("the test's state has the switch off"),
    }
}

#[cfg(test)]
#[path = "mode_test.rs"]
mod tests;

#[cfg(test)]
#[path = "mode_prop_test.rs"]
mod prop_tests;
