//! What the order of the sources is trusted on.

use crate::sources::trusts::{Evidence, Trust};

/// megaplay is asked first. Measured: of the files its numbered
/// addresses served, one was the wrong file, and none of its dub
/// pages was a separate file with the same audio as its sub.
pub static MEGAPLAY_FIRST: Trust = Trust::Trusted {
    because: Evidence {
        study: "flag-compare, fake-dub",
        sample: "wrong file 1 of 42; fake dub 0 of 106",
        measured_on: "2026-12-06",
    },
};
