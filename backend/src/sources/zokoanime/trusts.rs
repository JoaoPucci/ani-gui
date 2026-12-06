//! What zokoanime is trusted for.

use crate::sources::trusts::{Evidence, Trust, Trusts};

/// Both checks run on zokoanime's files. Some of its dub pages are
/// identical to its sub. No number on it led to a wrong file, and
/// the length check costs one small request, so it runs all the same.
pub const TRUSTS: Trusts = Trusts {
    dub_same_as_sub: Trust::Checked {
        because: Evidence {
            study: "fake-dub",
            sample: "6 of 108 dub pages fake",
            measured_on: "2026-12-06",
        },
    },
    length: Trust::Checked {
        because: Evidence {
            study: "flag-compare",
            sample: "no wrong file found in 25 listings; the check is one small request",
            measured_on: "2026-12-06",
        },
    },
};
