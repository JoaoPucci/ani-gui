//! The order a walk tries an episode's servers in: rows that make
//! one request are one attempt, and megaplay's numbered mirrors sort
//! with the hosts the walk reads.

use super::*;

/// Two rows are one attempt when they make the same request. On
/// megaplay's hosts that is the same page — origin and path,
/// whatever the query — since the client asks a megaplay page for
/// one network whatever the listing named it for, and the page
/// itself is fetched by origin and path, the listing's query going
/// nowhere. On every other host the embed request carries the
/// query as listed, and a query can name a different server, so
/// there two rows are one attempt only when the whole URL is the
/// same. The first in the site's order is kept. Rows on different
/// pages, mirrors included, are distinct attempts, and so are rows
/// for different modes.
#[test]
fn rows_that_make_the_same_request_are_one_attempt() {
    let row = |mode: &str, url: &str| ServerEmbed {
        mode: mode.into(),
        name: "HD".into(),
        embed_url: url.into(),
    };
    let servers = vec![
        row("sub", "https://megaplay.buzz/stream/s-2/1/sub?s=tcdn"),
        row("sub", "https://megaplay.buzz/stream/s-2/1/sub?s=bcdn"),
        row("sub", "https://megaplay.buzz/stream/s-2/1/sub"),
        row("sub", "https://megaplay-1.buzz/stream/s-2/1/sub?s=bcdn"),
        row("sub", "https://zokoanime.video/stream/mal/1/1/sub"),
        row("sub", "https://zokoanime.video/stream/mal/1/1/sub"),
        row("sub", "https://zokoanime.video/stream/mal/1/1/sub?k=second"),
        row("sub", "https://vidtube.site/embed/1/sub?t=one"),
        row("sub", "https://vidtube.site/embed/1/sub?t=two"),
        row("sub", "https://vidtube.site/embed/1/sub?t=one"),
        row("dub", "https://megaplay.buzz/stream/s-2/1/dub?s=tcdn"),
        row("dub", "https://megaplay.buzz/stream/s-2/1/dub?s=bcdn"),
    ];
    assert_eq!(
        servers_for(&servers, "sub")
            .iter()
            .map(|s| s.embed_url.as_str())
            .collect::<Vec<_>>(),
        vec![
            "https://megaplay.buzz/stream/s-2/1/sub?s=tcdn",
            "https://megaplay-1.buzz/stream/s-2/1/sub?s=bcdn",
            "https://zokoanime.video/stream/mal/1/1/sub",
            "https://zokoanime.video/stream/mal/1/1/sub?k=second",
            "https://vidtube.site/embed/1/sub?t=one",
            "https://vidtube.site/embed/1/sub?t=two",
        ],
        "megaplay's rows by page; every other host's by the whole URL"
    );
    assert_eq!(
        servers_for(&servers, "dub")
            .iter()
            .map(|s| s.embed_url.as_str())
            .collect::<Vec<_>>(),
        vec!["https://megaplay.buzz/stream/s-2/1/dub?s=tcdn"]
    );
}

/// A mirror sorts with the hosts the client reads, ahead of the
/// hosts it never read, whatever order the site listed them in.
#[test]
fn a_megaplay_mirror_sorts_with_the_readable_hosts() {
    let servers = vec![
        ServerEmbed {
            mode: "sub".into(),
            name: "VidTube".into(),
            embed_url: "https://vidtube.site/embed/1/sub".into(),
        },
        ServerEmbed {
            mode: "sub".into(),
            name: "MegaPlay".into(),
            embed_url: "https://megaplay-1.buzz/stream/s-2/1/sub".into(),
        },
    ];
    let ordered: Vec<&str> = servers_for(&servers, "sub")
        .into_iter()
        .map(|s| s.embed_url.as_str())
        .collect();
    assert_eq!(
        ordered,
        vec![
            "https://megaplay-1.buzz/stream/s-2/1/sub",
            "https://vidtube.site/embed/1/sub"
        ],
        "the mirror is a host the client reads"
    );
}
