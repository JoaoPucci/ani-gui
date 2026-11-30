//! Each player is told the audio language the play starts on in its
//! own flag, and nothing when there is none to tell.

use super::*;

fn args(kind: ExternalPlayerKind, template: Option<&str>, audio: Option<&str>) -> LaunchArgs {
    LaunchArgs {
        stream_url: "https://cdn.example/ep/master.m3u8".into(),
        referer: None,
        title: None,
        player_command: String::new(),
        player_kind: kind,
        custom_args_template: template.map(str::to_string),
        subtitle_urls: Vec::new(),
        subtitles_off: false,
        audio_language: audio.map(str::to_string),
    }
}

#[test]
fn each_player_takes_the_language_in_its_own_flag() {
    for (kind, flag) in [
        (ExternalPlayerKind::Mpv, "--alang=en"),
        (ExternalPlayerKind::Vlc, "--audio-language=en"),
        (ExternalPlayerKind::Iina, "--mpv-alang=en"),
    ] {
        let argv = build_argv(&args(kind, None, Some("en")));
        assert!(argv.contains(&flag.to_string()), "{kind:?}: {argv:?}");
        assert_eq!(
            argv.last().map(String::as_str),
            Some("https://cdn.example/ep/master.m3u8"),
            "the stream stays last: {argv:?}"
        );
    }
}

#[test]
fn no_language_is_no_flag() {
    for kind in [
        ExternalPlayerKind::Mpv,
        ExternalPlayerKind::Vlc,
        ExternalPlayerKind::Iina,
    ] {
        let argv = build_argv(&args(kind, None, None));
        assert!(
            !argv
                .iter()
                .any(|a| a.contains("lang") || a.contains("language")),
            "{kind:?}: {argv:?}"
        );
    }
}

#[test]
fn a_custom_template_takes_the_language_as_a_placeholder() {
    let template = Some("--alang={audio_language} {url}");
    assert_eq!(
        build_argv(&args(ExternalPlayerKind::Custom, template, Some("en"))),
        ["--alang=en", "https://cdn.example/ep/master.m3u8"]
    );
    assert_eq!(
        build_argv(&args(ExternalPlayerKind::Custom, template, None)),
        ["https://cdn.example/ep/master.m3u8"]
    );
}
