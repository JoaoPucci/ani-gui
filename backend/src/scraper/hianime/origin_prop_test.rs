//! The origin rule over arbitrary paths, hosts and ports: a request
//! on the provider's origin is held to it, a request elsewhere is
//! not, and a landing URL that cannot be read is never the origin.

use super::{answered_elsewhere, refuse_foreign};
use crate::error::AniError;
use crate::scraper::fetch::{FetchRequest, FetchResponse};

const BASE: &str = "https://hianime.at";

fn answer(status: u16, url: &str) -> FetchResponse {
    FetchResponse {
        status,
        body: String::new(),
        url: url.to_string(),
    }
}

proptest::proptest! {
    #[test]
    fn a_request_not_held_to_the_origin_is_never_refused(
        on_origin in proptest::bool::ANY,
        path in "/[a-z0-9/?=&+-]{0,24}",
        status in 100u16..600,
        landed in ".{0,40}",
    ) {
        let host = if on_origin { BASE } else { "https://megaplay.example" };
        let req = FetchRequest::get(format!("{host}{path}"));
        proptest::prop_assert!(refuse_foreign(BASE, &req, &answer(status, &landed)).is_ok());
    }

    #[test]
    fn a_landing_on_the_origin_is_the_origin_answering(
        asked in "/[a-z0-9/?=&+-]{0,24}",
        landed in "/[a-z0-9/?=&+-]{0,24}",
    ) {
        let asked = format!("{BASE}{asked}");
        let landed = format!("{BASE}{landed}");
        proptest::prop_assert!(!answered_elsewhere(BASE, &asked, &landed));
    }

    #[test]
    fn a_landing_on_another_host_or_port_is_elsewhere(
        asked in "/[a-z0-9/?=&+-]{0,24}",
        host in "[a-z]{1,12}\\.(so|to|net)",
        port in proptest::option::of(1u16..),
    ) {
        let landed = match port {
            Some(p) if p != 443 => format!("https://hianime.at:{p}/"),
            _ => format!("https://{host}/"),
        };
        let asked = format!("{BASE}{asked}");
        proptest::prop_assert!(answered_elsewhere(BASE, &asked, &landed));
    }

    #[test]
    fn a_request_off_the_origin_is_not_held_to_it(
        host in "[a-z]{1,12}\\.example",
        landed in ".{0,40}",
    ) {
        let asked = format!("https://{host}/e/1");
        proptest::prop_assert!(!answered_elsewhere(BASE, &asked, &landed));
    }
}

#[test]
fn an_unreadable_landing_is_elsewhere() {
    assert!(answered_elsewhere(
        BASE,
        "https://hianime.at/search?keyword=x",
        ""
    ));
    assert!(answered_elsewhere(
        BASE,
        "https://hianime.at/search?keyword=x",
        "not a url"
    ));
}

#[test]
fn an_unreadable_origin_holds_nothing() {
    assert!(!answered_elsewhere(
        "not a url",
        "https://hianime.at/search?keyword=x",
        "https://unrelated.example/"
    ));
}

#[test]
fn a_scheme_change_leaves_the_origin() {
    assert!(answered_elsewhere(
        BASE,
        "https://hianime.at/search?keyword=x",
        "http://hianime.at/search?keyword=x"
    ));
}

#[test]
fn a_held_request_is_refused_where_the_same_request_not_held_is_not() {
    let asked = "https://hianime.at/search?keyword=x";
    let elsewhere = answer(200, "https://unrelated.example/");
    let redirect = answer(302, asked);
    let held = FetchRequest::get(asked).held_to_origin();
    let free = FetchRequest::get(asked);
    for resp in [&elsewhere, &redirect] {
        assert!(matches!(
            refuse_foreign(BASE, &held, resp),
            Err(AniError::ParseFailed { .. })
        ));
        assert!(refuse_foreign(BASE, &free, resp).is_ok());
    }
    assert!(refuse_foreign(BASE, &held, &answer(200, asked)).is_ok());
}
