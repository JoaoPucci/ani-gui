//! A test run's stand-in for AniList: what the variable names, and
//! where a launch then asks AniList.

use std::ffi::OsStr;

use super::*;

const NAMED: &str = "http://127.0.0.1:41010";

#[test]
fn anilist_is_asked_at_its_own_api_unless_a_stand_in_was_launched() {
    assert_eq!(api_of(None), ANILIST_API);
    assert_eq!(api_of(Some(NAMED)), NAMED);
}

#[cfg(feature = "test-run-key")]
mod test_run_build {
    use super::*;

    #[test]
    fn a_test_runs_launch_asks_anilist_at_the_stand_in() {
        assert_eq!(
            launch_of(Some(OsStr::new("1")), Some(OsStr::new(NAMED))),
            Some(NAMED.to_owned())
        );
        // An origin, as the video sites' stand-ins take one.
        assert_eq!(
            launch_of(
                Some(OsStr::new("1")),
                Some(OsStr::new("http://localhost:41010/"))
            ),
            Some("http://localhost:41010".to_owned())
        );
    }

    #[test]
    fn only_a_test_run_naming_one_asks_a_stand_in() {
        let named = Some(OsStr::new(NAMED));
        assert_eq!(launch_of(None, named), None);
        assert_eq!(launch_of(Some(OsStr::new("0")), named), None);
        assert_eq!(launch_of(Some(OsStr::new("1")), None), None);
    }

    #[test]
    #[should_panic(expected = "ANI_GUI_TEST_ANILIST")]
    fn a_test_run_naming_a_stand_in_off_this_machine_stops() {
        // AniList's own host is no stand-in: a run naming it, or any
        // host past loopback, would test AniList behind the proxy.
        let _ = launch_of(
            Some(OsStr::new("1")),
            Some(OsStr::new("https://graphql.anilist.co")),
        );
    }

    #[test]
    #[should_panic(expected = "ANI_GUI_TEST_ANILIST")]
    fn a_test_run_naming_a_stand_in_that_is_no_origin_stops() {
        let _ = launch_of(
            Some(OsStr::new("1")),
            Some(OsStr::new("http://127.0.0.1:41010/graphql")),
        );
    }
}

/// A release is built without the feature: whatever its environment
/// names, its launch asks AniList at its own API. Run by the lint job's
/// test of the features a release builds with
/// (.github/workflows/rust.yml).
#[cfg(not(feature = "test-run-key"))]
mod release_build {
    use super::*;

    #[test]
    fn a_release_launch_asks_no_anilist_stand_in_whatever_its_environment_names() {
        for named in [NAMED, "https://graphql.anilist.co", "not an origin"] {
            assert_eq!(
                launch_of(Some(OsStr::new("1")), Some(OsStr::new(named))),
                None,
                "{named}"
            );
        }
        assert_eq!(api(), ANILIST_API);
    }
}

#[cfg(feature = "test-run-key")]
mod properties {
    use proptest::prelude::*;

    use super::*;

    fn host() -> impl Strategy<Value = &'static str> {
        prop_oneof![Just("127.0.0.1"), Just("localhost"), Just("[::1]")]
    }

    proptest! {
        #[test]
        fn a_test_run_asks_anilist_at_any_loopback_origin_it_names(
            host in host(),
            port in 1024u16..=u16::MAX,
            slash in any::<bool>(),
        ) {
            let origin = format!("http://{host}:{port}");
            let named = format!("{origin}{}", if slash { "/" } else { "" });
            let launched = launch_of(Some(OsStr::new("1")), Some(OsStr::new(&named)));
            prop_assert_eq!(launched.as_deref(), Some(origin.as_str()));
            prop_assert_eq!(api_of(launched.as_deref()), origin.as_str());
        }

        #[test]
        fn a_launch_that_is_no_test_run_asks_anilist_itself(
            unattended in proptest::option::of("[0-9a-z]{0,3}"),
            port in 1024u16..=u16::MAX,
        ) {
            prop_assume!(unattended.as_deref() != Some("1"));
            let named = format!("http://127.0.0.1:{port}");
            let launched = launch_of(
                unattended.as_deref().map(OsStr::new),
                Some(OsStr::new(&named)),
            );
            prop_assert_eq!(launched, None);
        }
    }
}
