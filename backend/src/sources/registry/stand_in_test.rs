//! A test run's stand-ins for the video sources' sites: what the
//! variable names, and where a launch's providers then point.

use std::ffi::OsStr;

use super::*;
use crate::provider_set::ProviderSet;
use crate::scraper::provider::ProviderId;
use crate::sources::registry::SourceId;

const NAMED: &str =
    "megaplay=http://127.0.0.1:41001,zokoanime=http://127.0.0.1:41002,hianime=http://127.0.0.1:41003";

#[test]
fn every_source_is_stood_in_at_the_origin_named_for_it() {
    let stand_ins = parse(NAMED).expect("three loopback origins");
    assert_eq!(
        stand_ins.origin(SourceId::Megaplay),
        Some("http://127.0.0.1:41001")
    );
    assert_eq!(
        stand_ins.origin(SourceId::Zokoanime),
        Some("http://127.0.0.1:41002")
    );
    assert_eq!(
        stand_ins.origin(SourceId::Hianime),
        Some("http://127.0.0.1:41003")
    );
}

#[test]
fn the_sources_may_be_named_in_any_order_with_spaces_and_a_trailing_slash() {
    let stand_ins = parse(
        " hianime=http://localhost:9003/ , megaplay=http://[::1]:9001,zokoanime=http://127.0.0.1:9002 ",
    )
    .expect("three loopback origins");
    assert_eq!(
        stand_ins.origin(SourceId::Megaplay),
        Some("http://[::1]:9001")
    );
    assert_eq!(
        stand_ins.origin(SourceId::Zokoanime),
        Some("http://127.0.0.1:9002")
    );
    assert_eq!(
        stand_ins.origin(SourceId::Hianime),
        Some("http://localhost:9003")
    );
}

#[test]
fn the_default_http_port_is_left_out_of_a_stand_ins_origin() {
    // An origin is written without the scheme's default port: a site
    // named at port 80 is asked at the bare host, the same server.
    let stand_ins =
        parse("megaplay=http://127.0.0.1:80,zokoanime=http://localhost:80,hianime=http://[::1]:80")
            .expect("three loopback origins");
    assert_eq!(
        stand_ins.origin(SourceId::Megaplay),
        Some("http://127.0.0.1")
    );
    assert_eq!(
        stand_ins.origin(SourceId::Zokoanime),
        Some("http://localhost")
    );
    assert_eq!(stand_ins.origin(SourceId::Hianime), Some("http://[::1]"));
}

#[test]
fn a_value_that_leaves_a_source_on_its_real_site_is_refused() {
    // A source left out would be asked at its real site: a test run
    // stands in every one or none.
    let err = parse("megaplay=http://127.0.0.1:1,zokoanime=http://127.0.0.1:2").unwrap_err();
    assert!(err.contains("hianime"), "{err}");
}

#[test]
fn a_source_named_twice_or_a_name_no_source_has_is_refused() {
    assert!(parse(&format!("{NAMED},megaplay=http://127.0.0.1:4")).is_err());
    assert!(parse(&format!("{NAMED},allanime=http://127.0.0.1:4")).is_err());
    assert!(parse(&format!("{NAMED},megaplay")).is_err());
}

#[test]
fn only_a_plain_loopback_http_origin_stands_in_for_a_site() {
    for origin in [
        "https://127.0.0.1:1",
        "http://megaplay.buzz",
        "http://10.0.0.1:80",
        "http://127.0.0.1:1/stream",
        "http://127.0.0.1:1/?q=1",
        "http://user@127.0.0.1:1",
        "127.0.0.1:1",
        "",
    ] {
        let value =
            format!("megaplay={origin},zokoanime=http://127.0.0.1:2,hianime=http://127.0.0.1:3");
        assert!(parse(&value).is_err(), "{origin:?} stood in for megaplay");
    }
}

#[test]
fn the_launch_points_each_source_at_its_stand_in() {
    let set = pointed(ProviderSet::shipped(), &parse(NAMED).expect("parses"));
    assert_eq!(
        set.site_origin(SourceId::Megaplay),
        Some("http://127.0.0.1:41001")
    );
    assert_eq!(
        set.site_origin(SourceId::Zokoanime),
        Some("http://127.0.0.1:41002")
    );
    // hianime is asked through the resolver's provider seam, whose
    // client the set's provider origin points.
    assert_eq!(
        set.origin(ProviderId::Hianime),
        Some("http://127.0.0.1:41003")
    );
    assert_eq!(set.order(), ProviderSet::shipped().order());
}

#[test]
fn only_a_test_run_reads_the_stand_ins() {
    let named = Some(OsStr::new(NAMED));
    assert!(of_test_run(Some(OsStr::new("1")), named).is_some());
    assert!(of_test_run(None, named).is_none());
    assert!(of_test_run(Some(OsStr::new("0")), named).is_none());
    assert!(of_test_run(Some(OsStr::new("1")), None).is_none());
}

#[cfg(feature = "test-run-key")]
mod test_run_build {
    use super::*;

    #[test]
    fn a_test_runs_launch_asks_the_stand_ins() {
        let set = crate::sources::registry::launch_providers_of(
            Some(OsStr::new("1")),
            Some(OsStr::new(NAMED)),
        );
        assert_eq!(
            set.site_origin(SourceId::Megaplay),
            Some("http://127.0.0.1:41001")
        );
        assert_eq!(
            set.origin(ProviderId::Hianime),
            Some("http://127.0.0.1:41003")
        );
    }

    #[test]
    #[should_panic(expected = "ANI_GUI_TEST_VIDEO_SITES")]
    fn a_test_run_naming_stand_ins_that_do_not_read_stops() {
        // A run that meant to stand the sites in and named them wrong
        // would otherwise test the real sites, behind a refusing proxy.
        let _ = crate::sources::registry::launch_providers_of(
            Some(OsStr::new("1")),
            Some(OsStr::new("megaplay=http://127.0.0.1:1")),
        );
    }
}

/// A release is built without the feature: whatever its environment
/// names, its launch asks every source at its own site. Run by the
/// lint job's test of the features a release builds with
/// (.github/workflows/rust.yml).
#[cfg(not(feature = "test-run-key"))]
mod release_build {
    use super::*;

    #[test]
    fn a_release_launch_asks_no_stand_in_whatever_its_environment_names() {
        for named in [NAMED, "megaplay=http://127.0.0.1:1"] {
            let set = crate::sources::registry::launch_providers_of(
                Some(OsStr::new("1")),
                Some(OsStr::new(named)),
            );
            for id in crate::sources::registry::ORDER {
                assert_eq!(set.site_origin(*id), None, "{named}");
            }
            assert_eq!(set.origin(ProviderId::Hianime), None, "{named}");
        }
    }
}
