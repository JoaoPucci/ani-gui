//! Property coverage for the payload a zokoanime page carries, the
//! origin a page's host is asked under and the not-found card: pages
//! generated rather than tabulated.

use super::*;
use crate::error::AniError;
use proptest::prelude::*;

/// A subtitle row as the generator wrote it — language, label,
/// default flag, source — for comparing against what decoded.
type WrittenTrack = (String, String, bool, String);

proptest! {
    /// The payload survives the page's encoding: XOR under the key,
    /// base64, quoted into the script — and comes back field for field.
    #[test]
    fn embed_payload_round_trips(
        src in "https://[a-z]{2,8}\\.example/[a-z0-9/]{1,20}\\.m3u8",
        tracks in proptest::collection::vec(("[a-z]{2}", "[A-Za-z ]{1,12}", proptest::bool::ANY, "https://[a-z]{2,8}\\.example/[a-z0-9/]{1,20}\\.vtt"), 0..3),
    ) {
        let subtitles: Vec<serde_json::Value> = tracks
            .iter()
            .map(|(lang, label, default, url)| serde_json::json!({"lang": lang, "label": label, "default": default, "src": url}))
            .collect();
        let json = serde_json::json!({"src": src, "subtitles": subtitles, "skip": null}).to_string();
        let key = b"otaku-embed-v1";
        let blob = base64::engine::general_purpose::STANDARD.encode(
            json.bytes().enumerate().map(|(i, b)| b ^ key[i % key.len()]).collect::<Vec<u8>>(),
        );
        let page = format!(r#"<html><body><script>window.__P="{blob}"</script></body></html>"#);
        let payload = decode_embed(&page).expect("payload");
        proptest::prop_assert_eq!(&payload.src, &src);
        proptest::prop_assert_eq!(payload.subtitles.len(), tracks.len());
        for (got, (lang, label, default, url)) in payload.subtitles.iter().zip(&tracks) {
            proptest::prop_assert_eq!(&got.lang, lang);
            proptest::prop_assert_eq!(&got.label, label);
            proptest::prop_assert_eq!(got.default, *default);
            proptest::prop_assert_eq!(&got.url, url);
        }
    }

    /// Whatever the subtitle list looks like — absent, `null`, not a
    /// list, or a list mixing rows the client reads with rows missing
    /// a field, not objects at all — a list positionally shaped like
    /// a track included — naming a source the transport
    /// cannot fetch, or naming one longer than any a CDN signs — the
    /// stream comes back, and exactly the readable rows with a
    /// fetchable source of a sane length come with it, in order.
    #[test]
    fn a_payload_keeps_its_stream_and_its_readable_tracks_whatever_the_rest_of_the_list(
        src in "https://[a-z]{2,8}\\.example/[a-z0-9/]{1,20}\\.m3u8",
        list in prop_oneof![
            Just(None),
            Just(Some(serde_json::Value::Null)),
            Just(Some(serde_json::json!("en"))),
            Just(Some(serde_json::json!(3))),
            proptest::collection::vec(
                prop_oneof![
                    ("[a-z]{2}", "[A-Za-z ]{1,12}", proptest::bool::ANY, "https://[a-z]{2,8}\\.example/[a-z0-9/]{1,20}\\.vtt")
                        .prop_map(|(lang, label, default, url)| {
                            let row = serde_json::json!({"lang": lang, "label": label, "default": default, "src": url});
                            (Some((lang, label, default, url)), row)
                        }),
                    "[a-z]{2}".prop_map(|lang| (None, serde_json::json!({"lang": lang, "label": "X"}))),
                    "[a-z]{2}".prop_map(|lang| (None, serde_json::json!({"label": "X", "src": format!("https://hls.example/{lang}.vtt")}))),
                    "[a-z]{2}".prop_map(|lang| (None, serde_json::json!({"lang": lang, "src": "https://hls.example/x.vtt"}))),
                    "[a-z]{2}".prop_map(|s| (None, serde_json::json!(s))),
                    Just((None, serde_json::json!(null))),
                    // A list positionally shaped like a track: serde
                    // would read a sequence into the struct.
                    ("[a-z]{2}", "[A-Za-z ]{1,12}", proptest::bool::ANY, "https://[a-z]{2,8}\\.example/[a-z0-9/]{1,20}\\.vtt")
                        .prop_map(|(lang, label, default, url)| (None, serde_json::json!([lang, label, default, url]))),
                    // Rows the client reads whose source it cannot
                    // fetch: relative, or under another scheme.
                    ("[a-z]{2}", "/[a-z0-9/]{1,20}\\.vtt")
                        .prop_map(|(lang, path)| (None, serde_json::json!({"lang": lang, "label": "X", "default": false, "src": path}))),
                    ("[a-z]{2}", "(ftp|file|data)")
                        .prop_map(|(lang, scheme)| (None, serde_json::json!({"lang": lang, "label": "X", "default": false, "src": format!("{scheme}://hls.example/{lang}.vtt")}))),
                    // Rows whose absolute source is longer than any
                    // track URL a CDN signs, which the hand-offs would
                    // put on the player's command line.
                    ("[a-z]{2}", 1100usize..3000)
                        .prop_map(|(lang, len)| (None, serde_json::json!({"lang": lang, "label": "X", "default": false, "src": format!("https://hls.example/{}/{lang}.vtt", "a".repeat(len))}))),
                ],
                0..6,
            )
            .prop_map(|rows| Some(serde_json::json!({"rows": rows.iter().map(|(_, v)| v.clone()).collect::<Vec<_>>(), "kept": rows.iter().filter_map(|(k, _)| k.clone()).collect::<Vec<_>>()}))),
        ],
    ) {
        let (subtitles, kept): (Option<serde_json::Value>, Vec<WrittenTrack>) = match list {
            Some(serde_json::Value::Object(ref m)) if m.contains_key("rows") => (
                Some(m["rows"].clone()),
                serde_json::from_value(m["kept"].clone()).expect("kept rows"),
            ),
            other => (other, Vec::new()),
        };
        let mut json = serde_json::json!({"src": src});
        if let Some(list) = subtitles {
            json["subtitles"] = list;
        }
        let key = b"otaku-embed-v1";
        let blob = base64::engine::general_purpose::STANDARD.encode(
            json.to_string().bytes().enumerate().map(|(i, b)| b ^ key[i % key.len()]).collect::<Vec<u8>>(),
        );
        let page = format!(r#"<html><body><script>window.__P="{blob}"</script></body></html>"#);
        let payload = decode_embed(&page).expect("the stream is usable");
        proptest::prop_assert_eq!(&payload.src, &src);
        proptest::prop_assert_eq!(payload.subtitles.len(), kept.len());
        for (got, (lang, label, default, url)) in payload.subtitles.iter().zip(&kept) {
            proptest::prop_assert_eq!(&got.lang, lang);
            proptest::prop_assert_eq!(&got.label, label);
            proptest::prop_assert_eq!(got.default, *default);
            proptest::prop_assert_eq!(&got.url, url);
        }
    }

    /// Every track the payload carries has a source within the bound
    /// the hand-offs need, and a source at the bound is kept while
    /// one past it is not: the bound is on the URL as the page names
    /// it, in bytes.
    #[test]
    fn every_kept_track_source_is_within_the_hand_off_bound(
        src in "https://[a-z]{2,8}\\.example/[a-z0-9/]{1,20}\\.m3u8",
        lens in proptest::collection::vec(1usize..2 * crate::scraper::provider::SUBTITLE_URL_CAP, 0..6),
    ) {
        use crate::scraper::provider::SUBTITLE_URL_CAP;
        let prefix = "https://hls.example/";
        let rows: Vec<(bool, serde_json::Value)> = lens
            .iter()
            .map(|&len| {
                let url = format!("{prefix}{}", "a".repeat(len.max(prefix.len() + 1) - prefix.len()));
                (url.len() <= SUBTITLE_URL_CAP, serde_json::json!({"lang": "en", "label": "X", "default": false, "src": url}))
            })
            .collect();
        let json = serde_json::json!({"src": src, "subtitles": rows.iter().map(|(_, r)| r.clone()).collect::<Vec<_>>()}).to_string();
        let key = b"otaku-embed-v1";
        let blob = base64::engine::general_purpose::STANDARD.encode(
            json.bytes().enumerate().map(|(i, b)| b ^ key[i % key.len()]).collect::<Vec<u8>>(),
        );
        let page = format!(r#"<html><body><script>window.__P="{blob}"</script></body></html>"#);
        let payload = decode_embed(&page).expect("the stream is usable");
        let kept = rows.iter().filter(|(within, _)| *within).count();
        proptest::prop_assert_eq!(payload.subtitles.len(), kept);
        for track in &payload.subtitles {
            proptest::prop_assert!(track.url.len() <= SUBTITLE_URL_CAP);
        }
    }

    /// A payload whose source is not an absolute http(s) URL is not a
    /// stream the client can fetch: blank, relative, or under another
    /// scheme, it is refused as a parse failure whatever else it says.
    #[test]
    fn a_payload_with_an_unfetchable_source_is_refused(
        src in prop_oneof![
            Just(String::new()),
            "/[a-z0-9/]{1,20}\\.m3u8",
            "[a-z]{3,10}",
            "(ftp|file|data|javascript)://?[a-z0-9./]{1,20}",
        ],
    ) {
        let json = serde_json::json!({"src": src, "subtitles": []}).to_string();
        let key = b"otaku-embed-v1";
        let blob = base64::engine::general_purpose::STANDARD.encode(
            json.bytes().enumerate().map(|(i, b)| b ^ key[i % key.len()]).collect::<Vec<u8>>(),
        );
        let page = format!(r#"<html><body><script>window.__P="{blob}"</script></body></html>"#);
        let refused = matches!(decode_embed(&page), Err(AniError::ParseFailed { .. }));
        prop_assert!(refused, "accepted a source the client cannot fetch: {src:?}");
    }

    /// The origin is scheme and host with a trailing slash — the path
    /// never leaks into the referer.
    #[test]
    fn embed_origin_is_scheme_and_host(
        scheme in "(http|https)",
        host in "[a-z]{2,10}\\.(video|buzz)",
        path in "/[a-z0-9/]{0,20}",
    ) {
        proptest::prop_assert_eq!(
            embed_origin(&format!("{scheme}://{host}{path}")),
            Some(format!("{scheme}://{host}/"))
        );
    }

    /// The card's code is the one mark: a page carrying it is the
    /// card whatever surrounds it, and a page without it is not,
    /// whatever else it says.
    #[test]
    fn the_not_found_card_is_recognised_by_its_code_alone(
        before in ".{0,64}",
        after in ".{0,64}",
        other in ".{0,120}",
    ) {
        let card = format!("{before}class=\"code\">404<{after}");
        prop_assert!(is_not_found_page(&card));
        prop_assume!(!other.contains("class=\"code\">404<"));
        prop_assert!(!is_not_found_page(&other));
    }
}
