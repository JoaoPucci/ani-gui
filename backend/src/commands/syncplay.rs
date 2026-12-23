//! `open_syncplay` command — launches the user's locally-installed
//! [Syncplay](https://syncplay.pl) binary on a resolved stream URL.
//!
//! Syncplay is a third-party PyQt5 application that wraps the user's
//! own mpv (or vlc/iina) and connects to a Syncplay server to keep
//! room members' playback in sync. ani-gui hands it the resolved
//! upstream URL as the positional file argument; Syncplay handles
//! everything else (room dialog, server connection, wrapped-player
//! flags) in its own UI.
//!
//! Player-kind flag mapping past `--` mirrors what
//! `external_player::build_argv` emits for the direct-spawn path,
//! so a user who configured `external_player_kind = Vlc` gets the
//! same `--http-referrer=` flag whether they click "Open in VLC"
//! or "Watch together". Custom kind bypasses the
//! forwarding — the wrapped player's own config carries the
//! per-stream args.
//!
//! Bundling is intentionally out of scope — Syncplay is a heavyweight
//! PyQt5 app and `apt install syncplay` is broken on Ubuntu 24.04
//! (Noble ships 1.7.0 which crashes on Python 3.12). When the
//! configured binary can't be spawned, the frontend surfaces an
//! `ErrorOverlay` modal with a link to syncplay.pl — same pattern as
//! the ffmpeg-missing dialog.

use crate::commands::external_player::ExternalPlayerKind;
use crate::error::{AniError, Result};

/// Arguments to the command, built by the backend alone
/// ([`crate::commands::play_syncplay`]): the stream the play resolved,
/// the Syncplay binary from `Config::syncplay_binary`, the wrapped
/// player and its kind from the external-player settings, and the
/// referer `play_syncplay` infers from the resolved upstream (mirrors
/// the `play_external` path's fast4speed.rsvp → provider-origin
/// fallback). Never decoded from a request, so no caller names the
/// program the backend runs or the arguments it is given.
#[derive(Debug)]
pub struct SyncplayLaunchArgs {
    /// The resolved stream URL (mp4 or m3u8). Syncplay's positional
    /// "file" argument; must be an http(s) URL
    /// ([`crate::commands::external_player::is_stream_url`]).
    pub stream_url: String,
    /// Syncplay binary path. Resolved from `Config::syncplay_binary`
    /// (per-OS default; user-overridable in settings).
    pub binary: String,
    /// Optional `Referer:` header value the upstream CDN requires.
    /// Forwarded to Syncplay's wrapped player via the mpv-style
    /// `--referrer=` flag after the `--` separator. fast4speed.rsvp
    /// 403s without the provider's origin as `Referer:`, so the same
    /// inference logic `play_external` uses applies to Syncplay too.
    pub referer: Option<String>,
    /// Which media player Syncplay wraps. Drives the flag syntax
    /// emitted past `--`: mpv takes `--referrer=`, VLC takes
    /// `--http-referrer=`, IINA takes `--mpv-referrer=` (the
    /// passthrough to its embedded mpv). `Custom` emits no
    /// player-specific flags — the wrapped player's own config
    /// carries them, same escape hatch the external-player path's
    /// Custom kind uses.
    ///
    /// Reuses `Config::external_player_kind` directly: most users
    /// have one media player installed and Syncplay defaults to
    /// wrapping the same one they picked for the "Open in …" item.
    pub player_kind: ExternalPlayerKind,
    /// Path to the media-player binary Syncplay should wrap.
    /// Forwarded via Syncplay's `--player-path=` flag, which
    /// overrides Syncplay's own `syncplay.ini` setting. Pinning the
    /// wrapped binary here means `player_kind` is guaranteed to
    /// match what Syncplay actually launches — no more "ani-gui says
    /// mpv but Syncplay's .ini was last set to VLC" mismatches.
    /// Empty skips the flag (defers to Syncplay's own config).
    pub player_binary: String,
    /// Sidecar subtitle tracks' upstream URLs, forwarded to the
    /// wrapped player past `--` in its own flag. The referer flag
    /// beside them covers those fetches too.
    pub subtitle_urls: Vec<String>,
    /// Whether the wrapped player starts with its subtitles off: the
    /// built-in player would start on none — the captions choice the
    /// play names is Off (a show remembered Off in the play's audio, or a
    /// dub play no captions were turned on in), or no track is in the
    /// viewer's language and none is the provider's default.
    pub subtitles_off: bool,
    /// The audio language the wrapped player starts on, forwarded past
    /// `--` in its own flag
    /// ([`crate::commands::external_player::LaunchArgs::audio_language`]).
    pub audio_language: Option<String>,
}

/// Build the argv that would be passed to `Command::new(binary).args(...)`.
/// Pure: no spawn happens here so unit tests can lock the contract.
///
/// Syncplay's CLI grammar is `syncplay [options] [file] -- [player
/// options]`. The `--` separator forwards everything after it to the
/// wrapped player. We pick the referer flag based on `player_kind`
/// so Syncplay→VLC gets VLC's `--http-referrer=` instead of mpv's
/// `--referrer=`. Custom kind emits no player-specific flags — the
/// wrapped player's own config carries the referer, same escape
/// hatch the external-player path's Custom kind uses.
#[must_use]
pub fn build_argv(args: &SyncplayLaunchArgs) -> Vec<String> {
    let mut argv = Vec::new();
    // `--player-path=` is a Syncplay option (NOT a player option),
    // so it goes before the file/positional and before any `--`.
    // Syncplay's CLI args take precedence over its .ini, and its
    // player classes resolve bare PATH commands ("mpv", "vlc")
    // via `getExpandedPath`'s `os.environ['PATH']` walk, so
    // forwarding the value verbatim keeps player_kind in lockstep
    // with what Syncplay actually launches — for absolute paths
    // and for the default bare-command setups alike.
    let player_binary = args.player_binary.trim();
    if !player_binary.is_empty() {
        argv.push(format!("--player-path={player_binary}"));
    }
    argv.push(args.stream_url.clone());
    if matches!(args.player_kind, ExternalPlayerKind::Custom) {
        // Custom: defer all per-stream args to the wrapped player's
        // own config. Forwarding anything risks an "unknown option"
        // complaint from a player whose flag shape we don't know.
        return argv;
    }
    // Custom is short-circuited above; its arms here are unreachable,
    // but the compiler can't see that without the explicit matches!()
    // above, so they stay explicit.
    let (referrer_flag, sub_flag, every_track, off_flag) = match args.player_kind {
        ExternalPlayerKind::Mpv => ("--referrer=", "--sub-file=", true, "--sid=no"),
        ExternalPlayerKind::Vlc => ("--http-referrer=", "--sub-file=", false, ""),
        ExternalPlayerKind::Iina => ("--mpv-referrer=", "--mpv-sub-file=", true, "--mpv-sid=no"),
        ExternalPlayerKind::Custom => ("--referrer=", "--sub-file=", false, ""),
    };
    let mut player_opts = Vec::new();
    if let Some(r) = args.referer.as_deref().filter(|s| !s.is_empty()) {
        player_opts.push(format!("{referrer_flag}{r}"));
    }
    if let Some(l) = args.audio_language.as_deref() {
        player_opts.push(format!("{}{l}", audio_flag(args.player_kind)));
    }
    // A show remembered Off starts the player with its subtitles off:
    // every track still there to turn on where the player takes them
    // all, none where it takes one.
    if args.subtitles_off && every_track {
        player_opts.push(off_flag.to_string());
    }
    let tracks: &[String] = if every_track {
        &args.subtitle_urls
    } else if args.subtitles_off {
        &[]
    } else {
        &args.subtitle_urls[..args.subtitle_urls.len().min(1)]
    };
    // Fitted to the command line beside everything else on it: the
    // arguments so far, the separator and the referer flag.
    let fixed: Vec<String> = argv
        .iter()
        .cloned()
        .chain(std::iter::once("--".to_string()))
        .chain(player_opts.iter().cloned())
        .collect();
    let flags = tracks.iter().map(|u| format!("{sub_flag}{u}")).collect();
    let mut kept = crate::commands::command_line::flags_within_budget(&args.binary, &fixed, flags);
    // Syncplay starts the player with them, beside the referer flag: a
    // player that is a batch file runs them through `cmd.exe`, whose
    // line is far shorter.
    let player = args.player_binary.trim();
    if !player.is_empty() {
        kept = crate::commands::command_line::flags_within_budget(player, &player_opts, kept);
    }
    player_opts.extend(kept);
    if !player_opts.is_empty() {
        argv.push("--".to_string());
        argv.extend(player_opts);
    }
    argv
}

/// Launch the configured Syncplay binary against the resolved stream
/// URL. Returns once the spawn completes; the child is detached the
/// same way external_player.rs detaches the user's mpv.
///
/// # Errors
/// - [`AniError::ParseFailed`] if the stream is not an http(s) URL;
///   nothing is spawned.
/// - [`AniError::SyncplaySpawnFailed`] if the configured binary can't
///   be spawned (not on PATH, doesn't exist, or path doesn't point at
///   an executable). Carries the binary string so the UI can name
///   the failed command in the error dialog and link the user to
///   <https://syncplay.pl/download/>.
pub fn open_syncplay(args: &SyncplayLaunchArgs) -> Result<()> {
    crate::commands::external_player::ensure_stream_url(&args.stream_url)?;
    if args.binary.trim().is_empty() {
        return Err(AniError::SyncplaySpawnFailed {
            binary: args.binary.clone(),
        });
    }
    let argv = build_argv(args);
    let mut cmd = std::process::Command::new(&args.binary);
    cmd.args(&argv)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    crate::commands::external_player::spawn_detached(&mut cmd).map_err(|_| {
        AniError::SyncplaySpawnFailed {
            binary: args.binary.clone(),
        }
    })
}

#[cfg(test)]
#[path = "syncplay_test.rs"]
mod tests;

/// The flag the wrapped player of `kind` takes the audio language in,
/// as the direct launch passes it
/// ([`crate::commands::external_player::build_argv`]).
fn audio_flag(kind: ExternalPlayerKind) -> &'static str {
    match kind {
        ExternalPlayerKind::Vlc => "--audio-language=",
        ExternalPlayerKind::Iina => "--mpv-alang=",
        ExternalPlayerKind::Mpv | ExternalPlayerKind::Custom => "--alang=",
    }
}

#[cfg(test)]
#[path = "syncplay_audio_test.rs"]
mod audio_tests;
