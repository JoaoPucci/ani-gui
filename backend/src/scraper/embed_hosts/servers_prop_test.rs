//! Property coverage for the order a walk tries an episode's servers
//! in, the server its remainder goes to, and the hosts it reads.

use super::*;
use proptest::prelude::*;

proptest! {
    /// Whatever the site names its servers, the ones to try for a mode
    /// are that mode's servers, one attempt per request — on
    /// megaplay's hosts a later row naming the page an earlier row
    /// named, whatever its query, is the same request and is dropped,
    /// and on every other host only a later row with the whole URL
    /// of an earlier one is — with the hosts the client can read
    /// ahead of the rest, megaplay's ahead of zokoanime's among
    /// those, and the site's order kept within each group.
    #[test]
    fn servers_for_a_mode_are_its_requests_once_megaplay_then_zokoanime_then_the_rest(
        servers in proptest::collection::vec(
            (
                proptest::sample::select(vec!["sub", "dub"]),
                "[A-Za-z0-9-]{1,10}",
                proptest::sample::select(vec![
                    "https://zokoanime.video/stream/mal/1/1/sub",
                    "https://megaplay.buzz/stream/s-2/1/sub",
                    "https://megaplay-1.buzz/stream/s-2/1/sub",
                    "https://vidtube.site/stream/abc/sub",
                ]),
                proptest::sample::select(vec!["", "?s=tcdn", "?s=bcdn"]),
            )
                .prop_map(|(mode, name, url, query)| ServerEmbed {
                    mode: mode.to_string(),
                    name,
                    embed_url: format!("{url}{query}"),
                }),
            0..8,
        ),
        mode in proptest::sample::select(vec!["sub", "dub"]),
    ) {
        let picked = servers_for(&servers, mode);
        let request = |s: &ServerEmbed| {
            let megaplay = s.embed_url.starts_with("https://megaplay.buzz/")
                || s.embed_url.starts_with("https://megaplay-1.buzz/");
            if megaplay {
                s.embed_url.split('?').next().unwrap_or_default().to_string()
            } else {
                s.embed_url.clone()
            }
        };
        let mut seen: Vec<String> = Vec::new();
        let expected: Vec<&ServerEmbed> = servers
            .iter()
            .filter(|s| s.mode == mode)
            .filter(|s| {
                let r = request(s);
                if seen.contains(&r) {
                    false
                } else {
                    seen.push(r);
                    true
                }
            })
            .collect();
        prop_assert_eq!(picked.len(), expected.len(), "one attempt per request: {:?}", picked);
        for s in &expected {
            prop_assert!(picked.iter().any(|p| std::ptr::eq(*p, *s)));
        }
        let readable = |s: &ServerEmbed| {
            s.embed_url.starts_with("https://zokoanime.video/")
                || s.embed_url.starts_with("https://megaplay.buzz/")
                || s.embed_url.starts_with("https://megaplay-1.buzz/")
        };
        let first_unreadable = picked.iter().position(|s| !readable(s));
        let last_readable = picked.iter().rposition(|s| readable(s));
        if let (Some(u), Some(r)) = (first_unreadable, last_readable) {
            prop_assert!(r < u, "readable hosts lead: {picked:?}");
        }
        let megaplay = |s: &ServerEmbed| {
            s.embed_url.starts_with("https://megaplay.buzz/")
                || s.embed_url.starts_with("https://megaplay-1.buzz/")
        };
        let readable_order: Vec<&ServerEmbed> = picked.iter().copied().filter(|s| readable(s)).collect();
        let readable_expected: Vec<&ServerEmbed> = expected
            .iter()
            .copied()
            .filter(|s| megaplay(s))
            .chain(expected.iter().copied().filter(|s| readable(s) && !megaplay(s)))
            .collect();
        prop_assert_eq!(readable_order.len(), readable_expected.len());
        prop_assert!(
            readable_order.iter().zip(&readable_expected).all(|(a, b)| std::ptr::eq(*a, *b)),
            "megaplay's servers in site order, then zokoanime's in site order: {picked:?}"
        );
    }
}

// ── the last server the walk can use ────────────────────────────────

proptest! {
    /// The remainder of the walk's budget belongs to the last server
    /// on a host the client names as one it reads, wherever unnamed
    /// hosts sit in the listing; when no listed host is named, to the
    /// listing's last server, since a page's shape can be read from
    /// any host and which one cannot be known before the fetch. The
    /// helper names that position, and none for an empty listing.
    #[test]
    fn the_remainder_goes_to_the_last_named_server_else_the_last_listed(
        hosts in proptest::collection::vec(
            prop_oneof![
                Just("zokoanime.video".to_string()),
                Just("megaplay.buzz".to_string()),
                "megaplay-[0-9]{1,3}\\.buzz",
                "[a-z]{3,10}\\.(buzz|site|video|net)",
            ],
            0..6,
        ),
    ) {
        let servers: Vec<ServerEmbed> = hosts
            .iter()
            .enumerate()
            .map(|(i, host)| ServerEmbed {
                mode: "sub".into(),
                name: format!("S{i}"),
                embed_url: format!("https://{host}/stream/{i}"),
            })
            .collect();
        let refs: Vec<&ServerEmbed> = servers.iter().collect();
        let expected = refs
            .iter()
            .rposition(|s| readable(&s.embed_url))
            .or_else(|| refs.len().checked_sub(1));
        prop_assert_eq!(remainder_index(&refs), expected);
    }
}

// ── the hosts the client reads ───────────────────────────────────────

proptest! {
    /// The client reads zokoanime's host, megaplay's, and the numbered
    /// mirrors the site serves megaplay's player from — `megaplay-`
    /// then digits then `.buzz`, nothing more on either side — and no
    /// other host: not one that only starts with a read host's name,
    /// not a mirror with no number, not a read host under another
    /// domain.
    #[test]
    fn the_hosts_the_client_reads_are_the_named_ones_and_megaplays_numbered_mirrors(
        number in "[0-9]{1,6}",
        other in "[a-z]{3,10}\\.(buzz|site|video|net)",
    ) {
        let mirror = format!("megaplay-{number}.buzz");
        let mirror_url = format!("https://{mirror}/stream/s-2/1/sub");
        let wrong_suffix = format!("megaplay-{number}.buzzy");
        let wrong_prefix = format!("notmegaplay-{number}.buzz");
        let not_a_number = format!("megaplay-{number}x.buzz");
        let under_another = format!("megaplay-{number}.buzz.evil.example");
        prop_assert!(readable_host("zokoanime.video"));
        prop_assert!(readable_host("megaplay.buzz"));
        prop_assert!(readable_host(&mirror), "{mirror}");
        prop_assert!(readable(&mirror_url), "{mirror_url}");
        prop_assert!(!readable_host("megaplay-.buzz"));
        prop_assert!(!readable_host(&wrong_suffix), "{wrong_suffix}");
        prop_assert!(!readable_host(&wrong_prefix), "{wrong_prefix}");
        prop_assert!(!readable_host(&not_a_number), "{not_a_number}");
        prop_assert!(!readable_host("megaplay.buzz.evil.example"));
        prop_assert!(!readable_host(&under_another), "{under_another}");
        prop_assert_eq!(
            readable_host(&other),
            other == "zokoanime.video" || other == "megaplay.buzz"
        );
    }
}

proptest! {
    /// A megaplay embed URL is one the client reads whatever content
    /// delivery network its query names. The network is chosen by the
    /// request the client makes, not by the server the site listed —
    /// the sources endpoint honours the selector for any media id —
    /// so a page's own selector says nothing about whether this
    /// client gets a stream from it, and the host is the whole
    /// question again.
    #[test]
    fn a_megaplay_embed_reads_whatever_family_its_url_names(
        host in "(megaplay\\.buzz|megaplay-[0-9]{1,3}\\.buzz)",
        path in "/stream/s-2/[0-9]{1,6}/(sub|dub)",
        // The networks the site names, and the ones it does not: a
        // generator of bare letters would name `tcdn` about never.
        family in proptest::option::of(prop_oneof![
            Just("tcdn".to_string()),
            Just("bcdn".to_string()),
            "[a-z]{1,6}",
        ]),
        trailing in "(&autoplay=1|&t=[0-9]{1,3}|)",
    ) {
        let query = family
            .as_ref()
            .map_or_else(String::new, |family| format!("?s={family}{trailing}"));
        let embed = format!("https://{host}{path}{query}");
        prop_assert!(readable_host(&host), "{host}");
        prop_assert!(readable(&embed), "{}", embed);
    }
}
