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
    let (mut shows, mut transport, mut day) = (None, None, None);
    let mut args = args.into_iter();
    while let Some(flag) = args.next() {
        let slot = match flag.as_str() {
            "--shows" => &mut shows,
            "--transport" => &mut transport,
            "--day" => &mut day,
            other => return Err(format!("unknown argument {other}")),
        };
        let value = args.next().ok_or_else(|| format!("{flag} needs a value"))?;
        if slot.replace(value).is_some() {
            return Err(format!("{flag} is given twice"));
        }
    }
    let need = |value: Option<String>, flag: &str| value.ok_or_else(|| format!("{flag} is needed"));
    let shows = need(shows, "--shows")?;
    let transport = need(transport, "--transport")?;
    let day = need(day, "--day")?;
    if !is_date(&day) {
        return Err(format!("--day {day} is not a YYYY-MM-DD date"));
    }
    Ok(Args {
        shows: shows.into(),
        transport: transport.into(),
        day,
    })
}

/// The impersonating transport staged in `dir`, and nothing else: a
/// curl found on `path_env` instead is answered with the sites'
/// interstitial, so every show would read as unanswered.
///
/// # Errors
/// When `dir` holds no transport, naming the command that stages it.
pub fn transport(dir: &Path, path_env: &str) -> Result<CurlImpersonateFetch, String> {
    CurlImpersonateFetch::resolve(Some(dir), path_env)
        .filter(|fetch| fetch.exe().starts_with(dir))
        .ok_or_else(|| {
            format!(
                "no impersonating transport in {}: run pnpm --dir electron run {STAGES} first",
                dir.display()
            )
        })
}

/// What stages the transport on this platform: on Windows, from
/// PowerShell or cmd, since the fetcher's tar is the one Git Bash
/// shadows.
#[cfg(windows)]
const STAGES: &str = "fetch:win-deps (from PowerShell)";
#[cfg(not(windows))]
const STAGES: &str = "fetch:linux-deps";

#[cfg(test)]
#[path = "command_test.rs"]
mod tests;
