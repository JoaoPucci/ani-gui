//! The resolve's referer reaches the cache row (and through it the
//! session and the cache-hit replay), instead of the empty string
//! the play command used to write for every provider.

use super::cached_resolution_for;
use crate::commands::play_native_resolve::NativeResolved;

fn native(referer: Option<&str>) -> NativeResolved {
    NativeResolved {
        slug: "the-show-77".into(),
        title: "The Show".into(),
        master_url: "https://cdn.example/x/master.m3u8".into(),
        episode_cap: Some(3),
        numbering_offset: 0,
        extra_tags: Vec::new(),
        resolved_slot: 1,
        resolved_tag: None,
        provider: crate::scraper::provider::ProviderId::TestA,
        referer: referer.map(str::to_string),
        subtitles: vec![crate::scraper::provider::SubtitleTrack {
            lang: "en".into(),
            label: "English".into(),
            default: true,
            url: "https://cdn.example/x/subs/en.vtt".into(),
        }],
        versions: Vec::new(),
        version: None,
        former_tags: Vec::new(),
        other_copies: Vec::new(),
        listing: Vec::new(),
        unread_past: None,
        heard: None,
        read_from: Default::default(),
    }
}

#[test]
fn the_cached_row_carries_the_resolves_referer() {
    let row = cached_resolution_for(&native(Some("https://embed.example/")));
    assert_eq!(row.referer, "https://embed.example/");
    assert_eq!(row.upstream_url, "https://cdn.example/x/master.m3u8");
    assert_eq!(row.show_id, "the-show-77");
    assert_eq!(
        row.subtitles
            .iter()
            .map(|t| t.url.as_str())
            .collect::<Vec<_>>(),
        ["https://cdn.example/x/subs/en.vtt"],
        "a replay from the row must offer the same tracks a fresh resolve did"
    );
    assert_eq!(
        cached_resolution_for(&native(None)).referer,
        "",
        "no referer is the empty string the proxy and the HEAD check read as none"
    );
}

/// The row a resolve keeps names where its stream came from — the
/// provider, the server its listing named, and the host of the page,
/// another site's — so a replay's session names it as the fresh
/// resolve's did.
#[test]
fn the_cached_row_names_the_provider_server_and_host_of_the_stream() {
    let native = NativeResolved {
        provider: crate::scraper::provider::ProviderId::Hianime,
        read_from: crate::scraper::provider::ReadFrom {
            server: Some("HD-1".into()),
            host: Some("zokoanime.video".into()),
        },
        ..native(None)
    };
    assert_eq!(
        cached_resolution_for(&native).origin,
        Some(crate::commands::play_origin::PlayOrigin {
            site: "hianime".into(),
            server: Some("HD-1".into()),
            host: Some("zokoanime.video".into()),
        })
    );
}
