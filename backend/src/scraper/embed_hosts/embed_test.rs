//! The payload a zokoanime page carries, decoded from the page, and
//! the origin a page's host is asked under.

use super::*;
use crate::error::AniError;

/// `{"src":"https://hls.example/v/master.m3u8","subtitles":[{"lang":"en",
/// "label":"English","default":true,"src":"https://hls.example/v/subs/en.vtt"}],
/// "skip":null}` under the page's XOR key, base64'd — computed once,
/// outside this crate, so the test pins the scheme instead of
/// restating it.
const EMBED_BLOB: &str = "FFYSGRYPX08KERBdBQtAWwkHBgMAFQMIFEETHhlbDAoGWQAfTAhXWE4TQ1YSHhdZDBkOABcPTGoUVg0KG0pHV0AACg9aEwMVAw4ZD19PJwsDQR9CB1ZNSRFIAwwXCRAPTEUdAQRHV14XDkBfRkUCRR8HW0RaRQkeTAAcTBtBAxFOHVpeEA8RSgFDWEcbAEMWKAFHHgkMFA9MXxoYDRY=";

#[test]
fn the_embed_payload_decodes_from_the_page_blob() {
    let page = format!(
        r#"<!doctype html><html><body><div id="player"></div><script>window.__P="{EMBED_BLOB}"</script><script type="module" src="/player.js?v=13"></script></body></html>"#
    );
    let payload = decode_embed(&page).expect("decoded");
    assert_eq!(payload.src, "https://hls.example/v/master.m3u8");
    assert_eq!(
        payload.subtitles,
        vec![SubtitleTrack {
            lang: "en".into(),
            label: "English".into(),
            default: true,
            url: "https://hls.example/v/subs/en.vtt".into(),
        }]
    );
}

#[test]
fn an_embed_page_without_the_blob_carries_no_playlist() {
    let err = decode_embed("<html><body>Player</body></html>").expect_err("no marker");
    assert!(matches!(err, AniError::NoResults), "{err:?}");
}

#[test]
fn a_payload_assignment_in_another_form_is_a_parse_failure() {
    // The marker is there; the assignment is not the one the parser
    // extracts. That is the site having reformatted its page, and it
    // must not read as an episode without a playlist.
    for page in [
        r#"<script>window.__P = "AAAA"</script>"#,
        r#"<script>window.__P='AAAA'</script>"#,
        r#"<script>window.__P=BLOB</script>"#,
    ] {
        let err = decode_embed(page).expect_err("refused");
        assert!(
            matches!(err, AniError::ParseFailed { .. }),
            "{page}: {err:?}"
        );
    }
}

#[test]
fn a_blob_that_no_longer_decodes_is_a_parse_failure() {
    // The marker is there and the bytes are not what the key opens:
    // the versioned key rotated, or the payload changed shape. That
    // is the site having changed, never "this episode has no stream".
    for page in [
        r#"<script>window.__P="not base64 at all!"</script>"#,
        r#"<script>window.__P="AAAA"</script>"#,
    ] {
        let err = decode_embed(page).expect_err("refused");
        assert!(
            matches!(err, AniError::ParseFailed { .. }),
            "{page}: {err:?}"
        );
    }
}

/// The page's payload as the site ships it: the player JSON XOR'd
/// under the versioned key, then base64'd — for payloads a table
/// writes in the clear.
fn embed_page(json: &str) -> String {
    use base64::Engine as _;
    const KEY: &[u8] = b"otaku-embed-v1";
    let xored: Vec<u8> = json
        .bytes()
        .zip(KEY.iter().cycle())
        .map(|(b, k)| b ^ k)
        .collect();
    let blob = base64::engine::general_purpose::STANDARD.encode(xored);
    format!(r#"<html><body><script>window.__P="{blob}"</script></body></html>"#)
}

/// The tracks are optional, and the stream is not: a payload whose
/// source is usable decodes whatever its subtitle list looks like —
/// `null`, absent, not a list, or holding rows the client cannot
/// read — because skipping a host over its subtitle list would fail
/// an episode whose stream is right there. The rows the client can
/// read are kept, in order; the rest are dropped.
#[test]
fn a_payload_decodes_to_its_stream_whatever_its_subtitle_list_looks_like() {
    let src = "https://hls.example/v/master.m3u8";
    let good = |lang: &str| serde_json::json!({"lang": lang, "label": lang.to_uppercase(), "default": false, "src": format!("https://hls.example/v/subs/{lang}.vtt")});
    let cases: Vec<(&str, serde_json::Value, Vec<&str>)> = vec![
        (
            "null tracks",
            serde_json::json!({"src": src, "subtitles": null}),
            vec![],
        ),
        ("no tracks field", serde_json::json!({"src": src}), vec![]),
        (
            "tracks not a list",
            serde_json::json!({"src": src, "subtitles": "en"}),
            vec![],
        ),
        (
            "a row without its source",
            serde_json::json!({"src": src, "subtitles": [good("en"), {"lang": "de", "label": "German"}]}),
            vec!["en"],
        ),
        (
            "a row without its language",
            serde_json::json!({"src": src, "subtitles": [{"label": "English", "src": "https://hls.example/v/subs/x.vtt"}, good("fr")]}),
            vec!["fr"],
        ),
        (
            "a row that is not an object",
            serde_json::json!({"src": src, "subtitles": ["en", good("es"), 7]}),
            vec!["es"],
        ),
        // A row whose source the transport cannot fetch — relative
        // to a page the client does not carry, or under another
        // scheme — would ride into the proxy, the handoffs and the
        // cache row as a track that never loads, and a cached row
        // with one is refused whole on every replay.
        (
            "a row whose source is relative",
            serde_json::json!({"src": src, "subtitles": [good("en"), {"lang": "de", "label": "German", "src": "/subs/de.vtt"}, good("fr")]}),
            vec!["en", "fr"],
        ),
        (
            "a row whose source is under another scheme",
            serde_json::json!({"src": src, "subtitles": [{"lang": "it", "label": "Italian", "src": "ftp://hls.example/v/subs/it.vtt"}, good("pt")]}),
            vec!["pt"],
        ),
        // A row whose source is absolute and fetchable but far longer
        // than any track URL a CDN signs: the hand-offs put every
        // track URL on the player's command line, whose budget the
        // packaged platforms set differently and Windows sets
        // smallest, so one such row would fail Open External and
        // Watch Together for the whole episode.
        (
            "a row whose source is overlong",
            serde_json::json!({"src": src, "subtitles": [good("en"), {"lang": "de", "label": "German", "src": format!("https://hls.example/v/subs/{}.vtt", "a".repeat(4096))}, good("fr")]}),
            vec!["en", "fr"],
        ),
    ];
    for (what, json, expected) in cases {
        let payload = decode_embed(&embed_page(&json.to_string()))
            .unwrap_or_else(|e| panic!("{what}: refused a usable stream: {e:?}"));
        assert_eq!(payload.src, src, "{what}");
        let langs: Vec<&str> = payload.subtitles.iter().map(|t| t.lang.as_str()).collect();
        assert_eq!(langs, expected, "{what}");
    }
}

/// The stream stays required: a payload with tracks and no source
/// is still the site having changed.
#[test]
fn a_payload_without_its_source_is_a_parse_failure_whatever_its_tracks() {
    let json = serde_json::json!({"subtitles": [{"lang": "en", "label": "English", "src": "https://hls.example/v/subs/en.vtt"}]});
    let err = decode_embed(&embed_page(&json.to_string())).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
}

#[test]
fn the_embed_origin_is_the_referer_the_cdn_wants() {
    assert_eq!(
        embed_origin("https://zokoanime.video/stream/mal/1/1/sub").as_deref(),
        Some("https://zokoanime.video/")
    );
    assert_eq!(embed_origin("not a url"), None);
}
