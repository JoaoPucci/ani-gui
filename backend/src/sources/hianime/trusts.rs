//! What hianime is trusted for.

use crate::sources::trusts::{Evidence, Trust, Trusts};

/// Both checks run on what hianime's list points at. Its rows name
/// megaplay's and zokoanime's files, the faulty ones included: with
/// megaplay refused, its list served the dub page on zokoanime that
/// carries the sub's audio.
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
            sample: "its rows point at megaplay's and zokoanime's files, both checked; the check is one small request",
            measured_on: "2026-12-06",
        },
    },
};
