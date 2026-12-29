//! Properties of reading a test run's stand-ins.

use proptest::prelude::*;

use super::*;
use crate::sources::registry::{SourceId, ORDER};

fn host() -> impl Strategy<Value = &'static str> {
    prop_oneof![Just("127.0.0.1"), Just("localhost"), Just("[::1]")]
}

fn named() -> impl Strategy<Value = Vec<(SourceId, String)>> {
    (
        Just(ORDER.to_vec()).prop_shuffle(),
        proptest::collection::vec((host(), 1u16..=u16::MAX), ORDER.len()),
    )
        .prop_map(|(ids, origins)| {
            ids.into_iter()
                .zip(origins)
                .map(|(id, (host, port))| (id, format!("http://{host}:{port}")))
                .collect()
        })
}

fn written(named: &[(SourceId, String)]) -> String {
    named
        .iter()
        .map(|(id, origin)| format!("{}={origin}", id.label()))
        .collect::<Vec<_>>()
        .join(",")
}

proptest! {
    /// Every source named once at a loopback origin is stood in at
    /// that origin, whatever order they are named in. HTTP's own port
    /// is left out of an origin, so a source named at port 80 is stood
    /// in at the bare host.
    #[test]
    fn each_source_reads_back_its_own_origin(named in named()) {
        let stand_ins = parse(&written(&named)).expect("reads");
        for (id, origin) in &named {
            let expected = origin.strip_suffix(":80").unwrap_or(origin);
            prop_assert_eq!(stand_ins.origin(*id), Some(expected));
        }
    }

    /// Leaving any one source out leaves the whole value unread.
    #[test]
    fn a_value_missing_any_source_is_refused(named in named(), dropped in 0..ORDER.len()) {
        let mut named = named;
        named.remove(dropped);
        prop_assert!(parse(&written(&named)).is_err());
    }

    /// Naming any source a second time leaves the whole value unread.
    #[test]
    fn a_value_naming_a_source_twice_is_refused(named in named(), again in 0..ORDER.len(), port in 1u16..) {
        let mut named = named;
        let id = named[again].0;
        named.push((id, format!("http://127.0.0.1:{port}")));
        prop_assert!(parse(&written(&named)).is_err());
    }

    /// No host but a loopback one stands in for a site.
    #[test]
    fn a_host_off_the_machine_is_refused(
        named in named(),
        which in 0..ORDER.len(),
        host in "[a-z]{1,10}\\.(com|buzz|video|fm)",
    ) {
        let mut named = named;
        named[which].1 = format!("http://{host}");
        prop_assert!(parse(&written(&named)).is_err());
    }
}
