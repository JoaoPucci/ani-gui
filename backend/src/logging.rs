//! The backend's log: one subscriber, built in one place.
//!
//! The binary installs what [`subscriber`] builds, over
//! [`crate::DEFAULT_LOG_FILTER`] unless `RUST_LOG` names another
//! filter, and `default_log_test.rs` builds the same one over a
//! capture for the tests that ask whether a line reaches the default
//! log. (`meta/anilist_gate_sent_test.rs` and
//! `meta/anilist_batch_log_test.rs` read their lines for ids and build
//! one of their own over the same filter: plain text, and no clock,
//! whose digits would match an id.) A line the backend writes on
//! purpose has to pass that filter, which keeps the crate's own
//! targets (`ani_gui…`, what a log call gets when it names none) at
//! `info` and above, and nothing else.

use tracing_subscriber::fmt::MakeWriter;
use tracing_subscriber::EnvFilter;

/// The subscriber the backend logs through: lines that pass `filter`,
/// each with its target, written compactly to `writer`.
pub fn subscriber<W>(filter: &str, writer: W) -> impl tracing::Subscriber + Send + Sync + 'static
where
    W: for<'w> MakeWriter<'w> + Send + Sync + 'static,
{
    tracing_subscriber::fmt()
        // A log line that cannot be written is a line lost, nothing
        // more. Left on, the logger reports a failed write with
        // `eprintln!`, which panics when stderr fails as well — and
        // both fail together, being pipes to a parent, the moment
        // that parent dies. This build aborts on a panic, so the
        // first line logged after the parent's death would kill the
        // backend before it had stopped anything it started.
        .log_internal_errors(false)
        .with_env_filter(EnvFilter::new(filter))
        .with_target(true)
        .compact()
        .with_writer(writer)
        .finish()
}

#[cfg(test)]
#[path = "logging_test.rs"]
mod tests;
