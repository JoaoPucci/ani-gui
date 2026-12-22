//! A play's origin names its site and server, and the host of the
//! player page only when the page is another site's.

use proptest::prelude::*;

use super::PlayOrigin;
use crate::scraper::provider::ReadFrom;

fn read_from(server: Option<&str>, host: Option<&str>) -> ReadFrom {
    ReadFrom {
        server: server.map(str::to_string),
        host: host.map(str::to_string),
    }
}

fn origin(site: &str, server: Option<&str>, host: Option<&str>) -> PlayOrigin {
    PlayOrigin {
        site: site.into(),
        server: server.map(str::to_string),
        host: host.map(str::to_string),
    }
}

#[test]
fn a_listed_server_whose_page_is_another_sites_names_both() {
    assert_eq!(
        PlayOrigin::of("hianime", &read_from(Some("HD-1"), Some("zokoanime.video"))),
        origin("hianime", Some("HD-1"), Some("zokoanime.video"))
    );
    assert_eq!(
        PlayOrigin::of("hianime", &read_from(Some("HD-2"), Some("megaplay-1.buzz"))),
        origin("hianime", Some("HD-2"), Some("megaplay-1.buzz"))
    );
}

#[test]
fn a_page_on_the_sites_own_host_or_its_mirror_names_no_host() {
    for (site, host) in [
        ("megaplay", "megaplay.buzz"),
        ("megaplay", "megaplay-3.buzz"),
        ("zokoanime", "zokoanime.video"),
    ] {
        assert_eq!(
            PlayOrigin::of(site, &read_from(None, Some(host))),
            origin(site, None, None),
            "{site} on {host}"
        );
    }
}

#[test]
fn a_page_a_redirect_landed_on_another_sites_host_names_it() {
    assert_eq!(
        PlayOrigin::of("zokoanime", &read_from(None, Some("megaplay.buzz"))),
        origin("zokoanime", None, Some("megaplay.buzz"))
    );
}

#[test]
fn a_stream_read_from_no_page_names_the_site_alone() {
    assert_eq!(
        PlayOrigin::of("hianime", &ReadFrom::default()),
        origin("hianime", None, None)
    );
}

#[test]
fn a_row_from_before_the_origin_reads_none_and_one_after_round_trips() {
    let full = origin("hianime", Some("HD-1"), Some("zokoanime.video"));
    let json = serde_json::to_string(&full).expect("serialize");
    assert_eq!(
        serde_json::from_str::<PlayOrigin>(&json).expect("read"),
        full
    );
    let bare: PlayOrigin = serde_json::from_str(r#"{"site":"megaplay"}"#).expect("read");
    assert_eq!(bare, origin("megaplay", None, None));
}

fn site() -> impl Strategy<Value = String> {
    prop_oneof![
        Just("megaplay".to_string()),
        Just("zokoanime".to_string()),
        Just("hianime".to_string()),
        "[a-z]{1,8}",
    ]
}

fn host() -> impl Strategy<Value = String> {
    prop_oneof![
        Just("megaplay.buzz".to_string()),
        Just("zokoanime.video".to_string()),
        "megaplay-[0-9]{1,3}\\.buzz",
        "[a-z]{1,8}\\.[a-z]{2,5}",
    ]
}

/// The site a host is one of, as the sites read pages by number name
/// them: megaplay's own host and its numbered mirrors, zokoanime's.
fn owner(host: &str) -> Option<&'static str> {
    let mirror = host
        .strip_prefix("megaplay-")
        .and_then(|rest| rest.strip_suffix(".buzz"))
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
    match host {
        "megaplay.buzz" => Some("megaplay"),
        "zokoanime.video" => Some("zokoanime"),
        _ if mirror => Some("megaplay"),
        _ => None,
    }
}

proptest! {
    #[test]
    fn the_site_and_server_pass_through_and_the_host_shows_when_not_the_sites_own(
        site in site(),
        server in proptest::option::of("[A-Za-z0-9-]{1,6}"),
        host in proptest::option::of(host()),
    ) {
        let read = ReadFrom { server: server.clone(), host: host.clone() };
        let got = PlayOrigin::of(&site, &read);
        prop_assert_eq!(&got.site, &site);
        prop_assert_eq!(&got.server, &server);
        let expected = host.filter(|h| owner(h) != Some(site.as_str()));
        prop_assert_eq!(got.host, expected);
    }
}
