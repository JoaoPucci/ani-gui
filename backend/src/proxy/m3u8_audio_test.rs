//! The master the proxy serves the built-in player starts on the audio
//! the play's mode asks for ([`crate::scraper::audio_track`]).

use super::*;
use crate::scraper::audio_track::Wanted;

/// megaplay.buzz's master for a dub episode: Japanese is the default.
const JAPANESE_DEFAULT: &str =
    include_str!("../../../tests/fixtures/hls/dual_audio_japanese_default.m3u8");

fn served(audio: Option<Wanted>) -> String {
    let origin = ProxyOrigin::new("127.0.0.1", 9);
    let secret = AppSecret::from_bytes([3u8; 32]);
    let url = Url::parse("https://cdn.example/anime/x/master.m3u8").expect("url");
    rewrite_served_for(
        JAPANESE_DEFAULT.as_bytes(),
        &url,
        &origin,
        SessionId::new(),
        &secret,
        "",
        audio,
    )
    .expect("rewrites")
}

/// The audio lines of `master`, each as its NAME and whether it is
/// marked the default.
fn audio_defaults(master: &str) -> Vec<(String, bool)> {
    master
        .lines()
        .filter(|l| l.starts_with("#EXT-X-MEDIA:") && l.contains("TYPE=AUDIO"))
        .map(|l| {
            let name = l
                .split("NAME=\"")
                .nth(1)
                .and_then(|n| n.split('"').next())
                .unwrap_or_default();
            (name.to_string(), l.contains("DEFAULT=YES"))
        })
        .collect()
}

#[test]
fn a_dub_sessions_master_marks_english_the_default() {
    assert_eq!(
        audio_defaults(&served(Some(Wanted::Dubbed))),
        [
            ("Japanese".to_string(), false),
            ("English".to_string(), true)
        ]
    );
}

#[test]
fn a_sub_sessions_master_keeps_japanese_the_default() {
    assert_eq!(
        audio_defaults(&served(Some(Wanted::Original))),
        [
            ("Japanese".to_string(), true),
            ("English".to_string(), false)
        ]
    );
}

#[test]
fn a_session_without_a_mode_serves_the_hosts_choice() {
    assert_eq!(
        audio_defaults(&served(None)),
        [
            ("Japanese".to_string(), true),
            ("English".to_string(), false)
        ]
    );
}

#[test]
fn the_audio_renditions_still_point_at_the_proxy() {
    let master = served(Some(Wanted::Dubbed));
    for line in master.lines().filter(|l| l.contains("TYPE=AUDIO")) {
        assert!(line.contains("URI=\"http://127.0.0.1:9/s/"), "{line}");
    }
}

/// A media playlist served in a master's place has no renditions to
/// choose among, and is rewritten as before.
#[test]
fn a_media_playlist_is_rewritten_as_before() {
    let media = b"#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg0.ts\n#EXT-X-ENDLIST\n";
    let origin = ProxyOrigin::new("127.0.0.1", 9);
    let secret = AppSecret::from_bytes([3u8; 32]);
    let url = Url::parse("https://cdn.example/m.m3u8").expect("url");
    let session = SessionId::new();
    assert_eq!(
        rewrite_served_for(
            media,
            &url,
            &origin,
            session,
            &secret,
            "",
            Some(Wanted::Dubbed)
        )
        .expect("rewrites"),
        rewrite_served(media, &url, &origin, session, &secret, "").expect("rewrites")
    );
}
