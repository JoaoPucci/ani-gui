//! What the dub check logs as it goes: where it started, each way it
//! ends, and which class of request made it, so a log tells a click's
//! check from one a play the app prepared made.

use super::{Declared, Judged, Judging, Judgment};

impl Judging<'_> {
    /// Logs `stage` of the check, `started` how long ago, with the
    /// source, episode and class of request it was made for: whether
    /// the viewer's click or a play the app prepared judged the file,
    /// and how.
    pub(super) fn trace(&self, stage: &str, started: tokio::time::Instant) {
        tracing::info!(
            source = self.source.descriptor().id.label(),
            episode = %self.ask.episode,
            class = ?self.cx.class,
            elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
            stage,
            "dub check",
        );
    }
}

/// What the check's log says of `judgment`, of a file whose master
/// declared `declared`.
pub(super) const fn judged_stage(declared: Declared, judgment: Judgment) -> &'static str {
    match (declared, judgment.judged, judgment.unchecked) {
        (_, Judged::Plays, true) => "judged: plays unchecked, the source is trusted",
        (Declared::Yes, _, _) => "judged: plays, the master declares a dub",
        (Declared::Unclear, _, _) => "judged: plays, the master's tracks are unclear",
        (Declared::No, _, _) => "judged: no dub, the master declares none",
        (Declared::Silent, Judged::Plays, false) => "judged: plays",
        (Declared::Silent, Judged::NotADub { .. }, _) => "judged: no dub, the sub's audio",
    }
}
