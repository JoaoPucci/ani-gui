//! What hianime is trusted for.

use crate::sources::trusts::{Evidence, Trust, Trusts};

/// Both checks run on what hianime's list points at. Its rows point
/// at files other sites hold, megaplay's and zokoanime's among them
/// and the faulty ones included: with megaplay refused, its list
/// served the dub page on zokoanime that is identical to its sub.
/// Where its row and megaplay's number led to different files, its
/// row was the right one. The length check is meant to cost one
/// small request, so it runs all the same.
pub const TRUSTS: Trusts = Trusts {
    dub_same_as_sub: Trust::Checked {
        because: Evidence {
            study: "flag-compare",
            sample: "its own list served zokoanime's fake JoJo dub with megaplay refused",
            measured_on: "2026-12-06",
        },
    },
    length: Trust::Checked {
        because: Evidence {
            study: "flag-compare",
            sample: "its row was the right file in the 1 of 42 comparable slots where megaplay's number was not; the check is one small request",
            measured_on: "2026-12-06",
        },
    },
};
