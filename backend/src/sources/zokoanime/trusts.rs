//! What zokoanime is trusted for.

use crate::sources::trusts::{Evidence, Trust, Trusts};

/// Both checks run on zokoanime's files. Some of its dub pages are
/// a separate file with the same audio as the sub. For length
/// nothing was found against it. The comparison that caught
/// megaplay, a number against hianime's list, had nothing to tell
/// apart here: in every listing sampled, hianime's row for zokoanime
/// was zokoanime's numbered address. The check is meant to cost one
/// small request, so it runs all the same.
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
            sample: "hianime's rows for it were its numbered addresses in all 25 listings sampled",
            measured_on: "2026-12-06",
        },
    },
};
