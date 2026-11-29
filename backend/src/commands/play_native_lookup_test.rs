use super::*;
use proptest::prelude::*;

/// A verdict a pick can return, from every shape it gives.
fn verdict() -> impl Strategy<Value = AniError> {
    prop_oneof![
        Just(AniError::Network),
        Just(AniError::NoResults),
        Just(AniError::RefusedByName),
        Just(AniError::Timeout),
        Just(AniError::GateRefused),
        (400u16..600).prop_map(|status| AniError::Upstream { status }),
        "[a-z]{1,8}".prop_map(|detail| AniError::ParseFailed { detail }),
        "[a-z]{1,8}\\.invalid".prop_map(|host| AniError::DnsFailed { host }),
    ]
}

proptest! {
    /// The bare transport verdict becomes the lookup a probe met, and
    /// every other verdict, or one with no lookup behind it, stands.
    #[test]
    fn only_the_bare_transport_verdict_takes_the_lookups_name(
        v in verdict(),
        host in prop::option::of("[a-z]{1,8}\\.invalid"),
    ) {
        let lookup = host.clone().map(|host| AniError::DnsFailed { host });
        let got = named_for_lookup(v.clone(), lookup);
        match (&v, &host) {
            (AniError::Network, Some(h)) => prop_assert!(
                matches!(&got, AniError::DnsFailed { host } if host == h),
                "{:?}", got
            ),
            _ => prop_assert_eq!(format!("{got:?}"), format!("{v:?}")),
        }
    }
}

/// The first failed lookup is kept, and nothing else is.
#[test]
fn only_the_first_failed_lookup_is_noted() {
    let mut lookup = None;
    note_lookup(&mut lookup, &AniError::Network);
    note_lookup(&mut lookup, &AniError::Timeout);
    assert!(lookup.is_none(), "{lookup:?}");
    note_lookup(
        &mut lookup,
        &AniError::DnsFailed {
            host: "a.invalid".into(),
        },
    );
    note_lookup(
        &mut lookup,
        &AniError::DnsFailed {
            host: "b.invalid".into(),
        },
    );
    assert!(matches!(&lookup, Some(AniError::DnsFailed { host }) if host == "a.invalid"));
}

/// An answer passes through; an error takes the lookup's name.
#[test]
fn a_result_is_named_only_in_its_error() {
    let ok: crate::error::Result<u8> = Ok(7);
    assert_eq!(naming_lookup(ok, None).ok(), Some(7));
    let err: crate::error::Result<u8> = Err(AniError::Network);
    let named = naming_lookup(
        err,
        Some(AniError::DnsFailed {
            host: "a.invalid".into(),
        }),
    );
    assert!(matches!(named, Err(AniError::DnsFailed { host }) if host == "a.invalid"));
}
