//! What the download lock logs, captured for a test to read — including
//! from the runtime's worker and blocking-pool threads, where every try
//! at the lock runs.

pub(crate) use crate::default_log::Captured;

impl Captured {
    /// A dispatcher that writes the lock's events, at every level, here.
    pub(crate) fn dispatch(&self) -> tracing::Dispatch {
        tracing::Dispatch::new(
            tracing_subscriber::fmt()
                .with_env_filter(tracing_subscriber::EnvFilter::new("ani_gui=debug"))
                .with_ansi(false)
                .with_writer(self.clone())
                .finish(),
        )
    }

    /// A multi-threaded runtime whose every thread, the blocking pool's
    /// included, writes its events here.
    pub(crate) fn runtime(&self, workers: usize) -> tokio::runtime::Runtime {
        let dispatch = self.dispatch();
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(workers)
            .enable_all()
            .on_thread_start(move || {
                // For the thread's whole life: the guard is kept.
                std::mem::forget(tracing::dispatcher::set_default(&dispatch));
            })
            .build()
            .expect("runtime")
    }
}

/// Make callsites ask thread-local subscribers too. With no global
/// subscriber and a single live dispatcher, tracing can cache "never"
/// for a callsite first reached outside the capture (see
/// `meta::anilist_gate_test`); a second live dispatcher and a rebuilt
/// cache stop that. Hold the result for the test's length.
pub(crate) fn interest_from_every_thread() -> tracing::Dispatch {
    let second = tracing::Dispatch::new(tracing_subscriber::registry());
    tracing::callsite::rebuild_interest_cache();
    second
}
