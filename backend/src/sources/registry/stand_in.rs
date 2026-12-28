//! Stand-ins for the video sources' sites, for the end-to-end suite.

use std::ffi::OsStr;

use crate::provider_set::ProviderSet;
use crate::sources::registry::SourceId;

/// Every source's stand-in origin.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StandIns(Vec<(SourceId, String)>);

impl StandIns {
    /// The origin `id`'s site is stood in at.
    #[must_use]
    pub fn origin(&self, id: SourceId) -> Option<&str> {
        let _ = id;
        None
    }
}

/// The stand-ins `value` names.
///
/// # Errors
/// Not yet.
pub fn parse(value: &str) -> Result<StandIns, String> {
    let _ = value;
    Err(String::from("not read yet"))
}

/// `set`, pointed at `stand_ins`.
#[must_use]
pub fn pointed(set: ProviderSet, stand_ins: &StandIns) -> ProviderSet {
    let _ = stand_ins;
    set
}

/// The stand-ins a test run names.
#[must_use]
pub fn of_test_run(
    unattended: Option<&OsStr>,
    named: Option<&OsStr>,
) -> Option<Result<StandIns, String>> {
    let _ = (unattended, named);
    None
}

#[cfg(test)]
#[path = "stand_in_test.rs"]
mod tests;

#[cfg(test)]
#[path = "stand_in_prop_test.rs"]
mod prop_tests;
