//! The re-measure of the trusts: what `tools/measure-trusts.sh` runs,
//! through the example `backend/examples/measure_trusts/`.
//!
//! A trust skips a check on a source's files because a measurement
//! said it could, and the release gate refuses a release once that
//! measurement is three months old (`tools/trust-evidence-gate.sh`).
//! This is the measurement taken again, slimmed to what can be read in
//! one sitting: the dub and the sub of episode 1 of a fixed list of
//! shows ([`list`]), asked of the source whose dub is trusted (the
//! subject), and the dub of the shows where the source whose dub is
//! checked (the control) once served its sub's audio as a dub.
//!
//! Everything is the app's own code. A file is asked for through the
//! source's own resolve, measured through its own `measure`, judged by
//! the dub check as a checked source's file is
//! ([`crate::sources::dub::examine_trusting`]), and its length held to
//! Kitsu's by the length check's own questions
//! ([`crate::offer::length_check`]). So a change to any of them changes
//! what this measures. What is new here is only the bookkeeping: what
//! each answer comes to ([`found`]), the counts and whether they renew
//! the trust ([`tally`]), the lines that record it ([`paste`]), the
//! report ([`report`]) and its record of each show ([`record`]), the
//! pace ([`pace`]) and Kitsu's length of each show's first episode
//! ([`kitsu`]).
//!
//! It names no source. Which source is the subject and which the
//! control is the example's to say, and every name printed is the
//! source's own label.

pub mod command;
pub mod found;
pub mod kitsu;
pub mod list;
pub mod pace;
pub mod paste;
pub mod record;
pub mod report;
mod run;
pub mod tally;

pub use found::Measured;
pub use run::{measure, Measuring};

/// The measurement's name, as the trust listing records it and
/// `docs/sources.md` describes it.
pub const STUDY: &str = "measure-trusts";

/// How long the pace leaves between the end of one request to a
/// source's site or a stream host and the start of the next: the
/// cadence the measurements the trusts rest on were taken at.
pub const GAP: std::time::Duration = std::time::Duration::from_secs(2);
