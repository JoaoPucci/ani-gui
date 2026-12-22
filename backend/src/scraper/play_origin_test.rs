//! A play's origin names the site that served it, the server its
//! listing named and the host of the player page, as the stream says
//! them: whether the page was the site's own is the site client's to
//! say, and a stream from a site's own page names no host
//! (`scraper/direct`). The sites here are labels no source has.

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
        PlayOrigin::of("site-a", &read_from(Some("HD-1"), Some("host-b.example"))),
        origin("site-a", Some("HD-1"), Some("host-b.example"))
    );
}

#[test]
fn a_stream_read_from_no_page_names_the_site_alone() {
    assert_eq!(
        PlayOrigin::of("site-a", &ReadFrom::default()),
        origin("site-a", None, None)
    );
}

#[test]
fn a_row_from_before_the_origin_reads_none_and_one_after_round_trips() {
    let full = origin("site-a", Some("HD-1"), Some("host-b.example"));
    let json = serde_json::to_string(&full).expect("serialize");
    assert_eq!(
        serde_json::from_str::<PlayOrigin>(&json).expect("read"),
        full
    );
    let bare: PlayOrigin = serde_json::from_str(r#"{"site":"site-a"}"#).expect("read");
    assert_eq!(bare, origin("site-a", None, None));
}

proptest! {
    #[test]
    fn the_site_server_and_host_pass_through_as_the_stream_names_them(
        site in "[a-z]{1,8}",
        server in proptest::option::of("[A-Za-z0-9-]{1,6}"),
        host in proptest::option::of("[a-z0-9-]{1,10}\\.[a-z]{2,5}"),
    ) {
        let read = ReadFrom { server: server.clone(), host: host.clone() };
        prop_assert_eq!(PlayOrigin::of(&site, &read), PlayOrigin { site, server, host });
    }
}
