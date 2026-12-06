//! What a trust says of itself, the shape of the listing, and the
//! guards that keep a trust from being declared by omission.

use super::*;

fn checked() -> Trust {
    Trust::Checked {
        because: Evidence {
            study: "a count of pages",
            sample: "6 of 108 pages",
            measured_on: "2026-12-06",
        },
    }
}

fn trusted() -> Trust {
    Trust::Trusted {
        because: Evidence {
            study: "another count",
            sample: "0 of 106 pages",
            measured_on: "2026-11-30",
        },
    }
}

#[test]
fn a_trust_names_its_choice_and_keeps_its_evidence() {
    assert!(!checked().is_trusted());
    assert_eq!(checked().standing(), "checked");
    assert_eq!(checked().because().sample, "6 of 108 pages");
    assert!(trusted().is_trusted());
    assert_eq!(trusted().standing(), "trusted");
    assert_eq!(trusted().because().study, "another count");
    assert_eq!(trusted().because().measured_on, "2026-11-30");
}

#[test]
fn the_checks_are_listed_by_name_in_the_listings_order() {
    let trusts = Trusts {
        dub_same_as_sub: trusted(),
        length: checked(),
    };
    let [(first, dub), (second, length)] = trusts.checks();
    assert_eq!((first, second), ("dub_same_as_sub", "length"));
    assert!(dub.is_trusted(), "the dub check's own choice");
    assert!(!length.is_trusted(), "the length check's own choice");
}

#[test]
fn a_line_carries_whose_trust_it_is_the_choice_and_the_evidence() {
    let trust = trusted();
    let line = Line::of("a source", "length", &trust);
    assert_eq!(
        line.fields(),
        [
            "a source",
            "length",
            "trusted",
            "another count",
            "0 of 106 pages",
            "2026-11-30"
        ]
    );
    assert!(line.well_formed());
}

#[test]
fn the_listing_is_one_tab_separated_line_per_trust() {
    let (dub, length) = (trusted(), checked());
    let lines = [
        Line::of("a source", "dub_same_as_sub", &dub),
        Line::of("a source", "length", &length),
    ];
    assert_eq!(
        render(&lines),
        "a source\tdub_same_as_sub\ttrusted\tanother count\t0 of 106 pages\t2026-11-30\n\
         a source\tlength\tchecked\ta count of pages\t6 of 108 pages\t2026-12-06\n"
    );
    assert_eq!(render(&[]), "", "no trust, no line");
}

#[test]
fn a_line_that_could_not_be_read_back_is_not_well_formed() {
    let good = Line {
        source: "a source",
        check: "length",
        standing: "checked",
        study: "a count",
        sample: "1 of 42 slots",
        measured_on: "2026-12-06",
    };
    assert!(good.well_formed());
    let broken = [
        ("an empty field", Line { study: "", ..good }),
        (
            "a tab inside a field",
            Line {
                sample: "1 of\t42",
                ..good
            },
        ),
        (
            "a line feed inside a field",
            Line {
                sample: "1 of\n42",
                ..good
            },
        ),
        (
            "a carriage return inside a field",
            Line {
                source: "a\rsource",
                ..good
            },
        ),
        (
            "a table bar inside a field",
            Line {
                sample: "1 | 42",
                ..good
            },
        ),
        (
            "a choice that is neither",
            Line {
                standing: "believed",
                ..good
            },
        ),
        (
            "a day that is not a date",
            Line {
                measured_on: "6 Dec 2026",
                ..good
            },
        ),
    ];
    for (what, line) in broken {
        assert!(!line.well_formed(), "{what}: {line:?}");
    }
}

#[test]
fn a_day_is_a_date_by_its_shape_and_ranges() {
    for day in ["2026-12-06", "2027-03-06", "0001-01-01", "9999-12-31"] {
        assert!(is_date(day), "{day}");
    }
    for day in [
        "",
        "2026-12-6",
        "2026-1-06",
        "26-12-06",
        "2026/12/06",
        "2026-12-06 ",
        " 2026-12-06",
        "2026-00-06",
        "2026-13-06",
        "2026-12-00",
        "2026-12-32",
        "2026-12-0x",
        "２０２６-12-06",
        "2026-12-06T00:00",
    ] {
        assert!(!is_date(day), "{day:?}");
    }
}

/// The committed listing is what the registry declares, byte for
/// byte. A source added, a trust changed or a measurement re-dated
/// is a line of `trusts.tsv` that changes with it, where a reviewer
/// reads it. The test runs the registry. It reads no source, and no
/// clock.
#[test]
fn the_committed_listing_is_what_the_registry_declares() {
    assert_eq!(
        crate::sources::registry::listing(),
        include_str!("trusts.tsv")
    );
}

/// Fails to compile once any of the types implements the trait: the
/// call below then has two impls to choose between and names neither.
/// Both guards are what makes "nobody is trusted by omission" a rule
/// of the compiler's. A `Default` would let a declaration be written
/// without choosing, and a `Clone` would let one be copied from
/// another source's.
macro_rules! implements_none_of {
    ($bound:path: $($subject:ty),+ $(,)?) => {$(
        const _: fn() = || {
            trait AmbiguousIfImplemented<Marker> {
                fn witness() {}
            }
            impl<T: ?Sized> AmbiguousIfImplemented<()> for T {}
            impl<T: ?Sized + $bound> AmbiguousIfImplemented<u8> for T {}
            let _ = <$subject as AmbiguousIfImplemented<_>>::witness;
        };
    )+};
}

implements_none_of!(Default: Evidence, Trust, Trusts);
implements_none_of!(Clone: Evidence, Trust, Trusts);
