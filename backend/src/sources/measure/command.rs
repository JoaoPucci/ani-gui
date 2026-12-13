//! What the example's command line says, and the transport it names.

use std::path::{Path, PathBuf};

use crate::scraper::fetch::CurlImpersonateFetch;
use crate::sources::trusts::is_date;

/// What the command line gave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Args {
    /// The list of shows.
    pub shows: PathBuf,
    /// The directory the impersonating transport is staged in.
    pub transport: PathBuf,
    /// The day the lines printed are dated, `YYYY-MM-DD`.
    pub day: String,
}

/// `--shows`, `--transport` and `--day`, each exactly once, in any
/// order, from `args`.
///
/// # Errors
/// What is wrong with them: an argument that is none of the three, one
/// without its value, one given twice, one missing, or a day that is
/// no date.
pub fn args(args: impl IntoIterator<Item = String>) -> Result<Args, String> {
    todo!()
}

/// The impersonating transport staged in `dir`, and nothing else: a
/// curl found on `path_env` instead is answered with the sites'
/// interstitial, so every show would read as unanswered.
///
/// # Errors
/// When `dir` holds no transport.
pub fn transport(dir: &Path, path_env: &str) -> Result<CurlImpersonateFetch, String> {
    todo!()
}

#[cfg(test)]
#[path = "command_test.rs"]
mod tests;
