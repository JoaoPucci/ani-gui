//! What zokoanime is trusted for.

use crate::sources::trusts::{Evidence, Trust, Trusts};

/// Both checks run on zokoanime's files. Some of its dub pages are
/// identical to its sub. For length nothing was found against it: in
/// every listing sampled, hianime's row for it was its own numbered
/// address, so a number and the list name one file. No file was
/// measured. The check is meant to cost one small request, so it
/// runs all the same.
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
            sample: "its number named the file hianime's list names in 25 of 25 listings; the check is one small request",
            measured_on: "2026-12-06",
        },
    },
};
