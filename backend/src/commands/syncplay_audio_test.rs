//! Syncplay's wrapped player is told the audio language past `--`, in
//! the flag its kind takes, and a Custom one nothing.

use super::*;

fn args(kind: ExternalPlayerKind, audio: Option<&str>) -> SyncplayLaunchArgs {
    SyncplayLaunchArgs {
        stream_url: "https://cdn.example/ep/master.m3u8".into(),
        binary: "syncplay".into(),
        referer: None,
        player_kind: kind,
        player_binary: String::new(),
        subtitle_urls: Vec::new(),
        subtitles_off: false,
        audio_language: audio.map(str::to_string),
    }
}

/// What `argv` forwards to the wrapped player: everything past `--`.
fn past_separator(argv: &[String]) -> Vec<String> {
    argv.iter()
        .skip_while(|a| a.as_str() != "--")
        .skip(1)
        .cloned()
        .collect()
}

#[test]
fn the_wrapped_player_takes_the_language_in_its_own_flag() {
    for (kind, flag) in [
        (ExternalPlayerKind::Mpv, "--alang=en"),
        (ExternalPlayerKind::Vlc, "--audio-language=en"),
        (ExternalPlayerKind::Iina, "--mpv-alang=en"),
    ] {
        let argv = build_argv(&args(kind, Some("en")));
        assert!(
            past_separator(&argv).contains(&flag.to_string()),
            "{kind:?}: {argv:?}"
        );
    }
}

#[test]
fn no_language_forwards_no_flag() {
    for kind in [
        ExternalPlayerKind::Mpv,
        ExternalPlayerKind::Vlc,
        ExternalPlayerKind::Iina,
        ExternalPlayerKind::Custom,
    ] {
        let argv = build_argv(&args(kind, None));
        assert!(
            !argv.iter().any(|a| a.contains("lang")),
            "{kind:?}: {argv:?}"
        );
    }
}

#[test]
fn a_custom_wrapped_player_is_told_nothing() {
    let argv = build_argv(&args(ExternalPlayerKind::Custom, Some("en")));
    assert!(!argv.iter().any(|a| a.contains("lang")), "{argv:?}");
}

#[test]
fn the_handoff_carries_the_language_to_syncplay() {
    let launch = crate::commands::external_player::LaunchArgs {
        stream_url: "https://cdn.example/ep/master.m3u8".into(),
        referer: None,
        title: None,
        player_command: String::new(),
        player_kind: ExternalPlayerKind::Mpv,
        custom_args_template: None,
        subtitle_urls: Vec::new(),
        subtitles_off: false,
        audio_language: Some("en".into()),
    };
    let synced = crate::commands::play_syncplay::syncplay_launch_for(
        launch,
        "syncplay".into(),
        ExternalPlayerKind::Mpv,
        String::new(),
    );
    assert_eq!(synced.audio_language.as_deref(), Some("en"));
}
