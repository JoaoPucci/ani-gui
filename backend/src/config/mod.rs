//! Settings persisted to `$XDG_CONFIG_HOME/ani-gui/config.toml`.
//!
//! User-overridable values: locale, download quality, sub/dub mode,
//! external player command, image cache cap, etc.

pub mod paths;
mod syncplay;
pub mod watch_order;

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::commands::external_player::ExternalPlayerKind;
use crate::error::{AniError, Result};

use syncplay::default_syncplay_binary;

/// Application configuration. Values default to upstream `ani-cli`'s
/// defaults so a fresh install behaves identically until the user opens
/// Settings.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "snake_case")]
pub struct Config {
    /// UI locale (BCP 47). Default `"en"`.
    pub locale: String,
    /// `"sub"` or `"dub"`.
    pub mode: String,
    /// The quality downloads take: `"best"`, `"worst"`, or a height
    /// such as `"720"`. Downloads only — the built-in player always
    /// gets the whole master and starts each visit on Auto, and the external
    /// players and Syncplay get the master too and adapt themselves.
    /// It replaced `quality`, which configs written by 0.17.0 and
    /// earlier still carry and which is not read: its value was picked
    /// for streaming, so everyone comes up on Best, and the next write
    /// drops the old key.
    pub download_quality: String,
    /// External-player command for the escape hatch. Default `"mpv"`.
    pub external_player: String,
    /// Which player flag syntax `build_argv` should emit. Default
    /// `Mpv` so existing configs keep their behaviour. The settings
    /// page lets the user switch to `Vlc`, `Iina`, or `Custom`.
    pub external_player_kind: ExternalPlayerKind,
    /// Args template for the `Custom` kind (ignored otherwise).
    /// shlex-split + per-token placeholder substitution at launch
    /// time — see `commands::external_player::build_argv_custom`.
    /// Default empty (triggers the bare-URL fallback).
    pub external_player_custom_args: String,
    /// Path to the user's locally-installed [Syncplay](https://syncplay.pl)
    /// binary, used by the play page's "Watch together" hamburger
    /// entry. Per-OS default: `"syncplay"` on Linux + Windows, the
    /// macOS .app inner executable path on macOS. We don't bundle
    /// Syncplay (heavyweight PyQt5 app; `apt install syncplay` is
    /// broken on Ubuntu 24.04 Noble) — when the spawn fails the
    /// frontend's ErrorOverlay links the user to syncplay.pl.
    #[serde(default = "default_syncplay_binary")]
    pub syncplay_binary: String,
    /// Hard cap on the on-disk image cache, in megabytes.
    pub image_cache_cap_mb: u64,
    /// When `true`, the player auto-advances to the next episode at
    /// `ended`. Opt-in — defaults to `false` so the existing behaviour
    /// (stop at end of episode) is preserved.
    pub auto_play_next: bool,
    /// When `true`, the bottom-of-screen progress strip renders while
    /// any downloads are active. Defaults to `true`. The topbar
    /// download icon + popover dock remain available either way; this
    /// setting only governs the persistent bottom-of-screen surface.
    pub download_bottom_bar_enabled: bool,
    /// When `true`, the player auto-skips opening sequences using
    /// aniskip's crowd-sourced timestamps instead of showing a
    /// manual Skip button. Opt-in — most users want to read /
    /// vibe with the OP at least the first time. Default `false`.
    pub auto_skip_op: bool,
    /// When `true`, the player auto-skips ending sequences. Same
    /// rationale as `auto_skip_op`. Default `false`.
    pub auto_skip_ed: bool,
    /// Toggles between Chromium's native `<video>` controls bar and
    /// our custom controls overlay. Custom gives the timeline the
    /// per-show accent color + lets the fullscreen button target
    /// `.player-frame` so the Skip OP/Outro overlay stays visible
    /// during fullscreen — at the cost of losing the native PiP
    /// menu and caption picker. Default `true` (custom) because the
    /// custom chrome is what the M3 design direction targets and
    /// native is strictly inferior for ani-gui's UI surface.
    pub use_custom_player_controls: bool,
    /// When `true`, the renderer's update notifier considers GitHub
    /// pre-releases when checking for a newer version. Defaults to
    /// `true` because every ani-gui release shipped so far is marked
    /// prerelease — turning it off makes the notifier silent until
    /// the first stable cut. Users who want only stable releases can
    /// flip it off in Settings.
    pub update_include_prereleases: bool,
    /// When `true`, successful play resolutions are persisted and
    /// replayed for up to seven days (subject to a liveness HEAD),
    /// making a repeat play ~0.5s instead of the ~5–7s walk. Opt-in —
    /// defaults to `false` (every play resolves fresh) because a
    /// cached row can pin a day-one master URL, and so its worse
    /// encode, for up to a week when the provider republishes under a
    /// different URL. Turning it off ignores existing rows rather
    /// than clearing them: opting back in revives whatever is still
    /// inside the TTL.
    pub cache_resolutions: bool,
    /// Which connected tracker is the "primary" one — drives the
    /// topbar chip/avatar and the Watch Later rail's lead provider
    /// when more than one account is connected. Empty string (the
    /// default) means "no explicit choice"; the UI then falls back to
    /// its fixed AniList-first precedence. Stored as the provider slug
    /// (`"anilist"` / `"mal"`) rather than an enum so an unknown value
    /// written by a newer build degrades to the fallback instead of
    /// failing to deserialize. Note this only affects what's
    /// displayed/led — progress write-back still fans out to every
    /// connected provider regardless.
    #[serde(default)]
    pub primary_account: String,
    /// The order franchise surfaces show a run in: `"linked"` (the
    /// default) follows Kitsu's prequel and sequel links, `"released"`
    /// the start dates. A value this build does not know reads as
    /// `"linked"` ([`watch_order::normalize`]), so a newer build's
    /// value degrades instead of failing the whole file.
    #[serde(deserialize_with = "watch_order::read")]
    pub watch_order: String,
    /// The video sources switched off, by the labels the sources'
    /// registry gives them. Absent, or empty, switches none off, and
    /// an empty list is not written. Names are kept as written, those
    /// this build does not know included, so a file a later build
    /// wrote passes through this one unchanged: which names count,
    /// and the rule that some source stays on, are the switches'
    /// ([`crate::sources::switches`]). Read only with the video
    /// sources' rollout switch on.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sources_off: Vec<String>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            locale: "en".into(),
            mode: "sub".into(),
            download_quality: "best".into(),
            external_player: "mpv".into(),
            external_player_kind: ExternalPlayerKind::Mpv,
            external_player_custom_args: String::new(),
            syncplay_binary: default_syncplay_binary(),
            image_cache_cap_mb: 500,
            auto_play_next: false,
            cache_resolutions: false,
            download_bottom_bar_enabled: true,
            auto_skip_op: false,
            auto_skip_ed: false,
            use_custom_player_controls: true,
            update_include_prereleases: true,
            primary_account: String::new(),
            watch_order: watch_order::LINKED.into(),
            sources_off: Vec::new(),
        }
    }
}

/// Read the config file at `path`. Missing-file returns
/// `Config::default()` so a fresh install behaves like an unconfigured
/// `ani-cli` user. Only a file known to be missing does: one that cannot
/// be looked for, or that a link leads to and is not there (a drive not
/// mounted), is an error, since the app would take the defaults for the
/// user's own settings and save them over the file.
///
/// # Errors
/// - [`AniError::Io`] if the file cannot be read, or looked for.
/// - [`AniError::Config`] if the file isn't valid TOML or has
///   incompatible types.
pub fn read_config(path: &Path) -> Result<Config> {
    // A file never written is a fresh install; one behind a link that
    // leads nowhere is not ([`crate::kept_file`]).
    // Unlogged: the settings are read for every image a page asks for.
    let Some(body) = crate::kept_file::read_text_unlogged(path)? else {
        return Ok(Config::default());
    };
    let cfg: Config = toml::from_str(&body)?;
    Ok(cfg)
}

/// Atomically write `cfg` to `path`, or to the file a link there ends
/// at, through `config.toml.new` beside it
/// ([`crate::kept_file::replace`]). Creates the parent directory if
/// absent. A link that leads nowhere is refused, and stays.
///
/// # Errors
/// - [`AniError::Io`] on filesystem failures; the path and the reason
///   are in the default log.
/// - [`AniError::Config`] if TOML serialization fails (shouldn't in practice).
pub fn write_config(path: &Path, cfg: &Config) -> Result<()> {
    let body = toml::to_string_pretty(cfg).map_err(|_| AniError::Config)?;
    crate::kept_file::replace(path, ".new", body.as_bytes()).map_err(|_| AniError::Io)
}

#[cfg(test)]
#[path = "mod_test.rs"]
mod tests;
