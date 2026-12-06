//! What the backend's log keeps when nothing sets `RUST_LOG`: the
//! lines a piece of code writes, read back from the subscriber the
//! binary installs ([`crate::logging::subscriber`]) under
//! [`crate::DEFAULT_LOG_FILTER`].

use std::sync::{Arc, Mutex};

/// Everything a subscriber wrote: the one writer the tests that read
/// a log capture it with, whatever subscriber they build over it.
#[derive(Clone, Default)]
pub(crate) struct Captured(Arc<Mutex<Vec<u8>>>);

impl Captured {
    /// What was written so far.
    pub(crate) fn text(&self) -> String {
        String::from_utf8_lossy(&self.0.lock().unwrap_or_else(|e| e.into_inner())).into_owned()
    }
}

impl std::io::Write for Captured {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Captured {
    type Writer = Self;
    fn make_writer(&'a self) -> Self {
        self.clone()
    }
}

/// Run `f` under the backend's default log; the lines it kept.
pub(crate) fn lines(f: impl FnOnce()) -> Vec<String> {
    let captured = Captured::default();
    let subscriber = crate::logging::subscriber(crate::DEFAULT_LOG_FILTER, captured.clone());
    // See `meta::anilist_gate_test`: a second dispatcher kept alive
    // makes every callsite registration ask this subscriber too, and a
    // callsite registered before it existed is asked again.
    let _second = tracing::Dispatch::new(tracing_subscriber::registry());
    tracing::subscriber::with_default(subscriber, || {
        tracing::callsite::rebuild_interest_cache();
        f();
    });
    captured.text().lines().map(str::to_owned).collect()
}

/// [`lines`], for code that has to be awaited.
pub(crate) fn lines_of<F: std::future::Future>(f: impl FnOnce() -> F) -> Vec<String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime");
    lines(|| {
        runtime.block_on(f());
    })
}

/// Whether one of `lines` is a line under the crate's own target that
/// carries `words`.
pub(crate) fn has(lines: &[String], words: &str) -> bool {
    lines
        .iter()
        .any(|l| l.contains("ani_gui::") && l.contains(words))
}
