//! What megaplay is trusted for.

use crate::sources::trusts::{Evidence, Trust, Trusts};

/// megaplay's dub is taken as a dub: none of its dub pages measured
/// was a separate file with the same audio as its sub. Its files'
/// lengths are checked: one of its numbered addresses served
/// another, longer file.
pub const TRUSTS: Trusts = Trusts {
    dub_same_as_sub: Trust::Trusted {
        because: Evidence {
            study: "fake-dub",
            sample: "0 of 106 dub pages fake",
            measured_on: "2026-12-06",
        },
    },
    length: Trust::Checked {
        because: Evidence {
            study: "flag-compare",
            sample: "1 wrong file in 42 comparable slots",
            measured_on: "2026-12-06",
        },
    },
};
