//! A tracker request the renderer made that failed, said in the log.
//!
//! The account routes answer a failure with an error key and the
//! renderer turns it into what the viewer reads ("Couldn't save your
//! progress to AniList"); nothing in the backend said it. A run that
//! showed the notice left no line naming the tracker, how far the
//! request got or why it ended, so the next one could not be told
//! apart from a no-op. [`logged`] runs a route's work and, when it
//! fails, writes one warning: the tracker, the operation, the [`Stage`]
//! it had reached and the error's key, with the upstream's HTTP status
//! where the error carries one. Never a bearer, a body or an error's
//! free text: the key and the status say which failure it was, and
//! nothing else in the line comes from the renderer or the tracker.
//!
//! The stage is kept per request in a task-local cell. The steps a
//! request takes say where they are with [`enter`]; called outside a
//! logged request it does nothing, so a step shared with code that is
//! not a route — a background read — costs nothing there.

use std::cell::Cell;
use std::future::Future;

use crate::account::provider::ProviderKind;
use crate::error::{AniError, Result};

/// How far a tracker request got before it ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Stage {
    /// The route itself: the bearer, the body, the provider.
    Request,
    /// Resolving the show's Kitsu id to the tracker's entry.
    Resolve,
    /// Reading the tracker: the entry, its row, the account.
    Read,
    /// The show's episode map on the tracker.
    Map,
    /// Who the bearer belongs to, before a write.
    Owner,
    /// The write or removal itself.
    Write,
    /// The read confirming a rejected write, when its own failure is
    /// what the request answers.
    Confirm,
    /// Exchanging a sign-in's code, or a refresh token, at the
    /// tracker's token endpoint.
    Token,
    /// The app's own copy of the list.
    Cache,
}

impl Stage {
    /// The label the warning carries.
    pub(crate) const fn name(self) -> &'static str {
        match self {
            Self::Request => "request",
            Self::Resolve => "resolve",
            Self::Read => "read",
            Self::Map => "map",
            Self::Owner => "owner",
            Self::Write => "write",
            Self::Confirm => "confirm",
            Self::Token => "token",
            Self::Cache => "cache",
        }
    }
}

tokio::task_local! {
    static STAGE: Cell<Stage>;
}

/// Note that the request running here has reached `stage`. Nothing
/// outside [`logged`].
pub(crate) fn enter(stage: Stage) {
    let _ = STAGE.try_with(|cell| cell.set(stage));
}

/// Run `work`, a route's `operation` against tracker `kind`, and warn
/// when it fails ([`Stage`], key, status). The result is returned as it
/// came.
pub(crate) async fn logged<T>(
    kind: ProviderKind,
    operation: &'static str,
    work: impl Future<Output = Result<T>>,
) -> Result<T> {
    STAGE
        .scope(Cell::new(Stage::Request), async move {
            let result = work.await;
            if let Err(err) = &result {
                warn(kind, operation, STAGE.with(Cell::get), err);
            }
            result
        })
        .await
}

/// The upstream's HTTP status an error carries, if any.
fn upstream_status(err: &AniError) -> Option<u16> {
    match err {
        AniError::Upstream { status } | AniError::TrackerRejected { status } => Some(*status),
        _ => None,
    }
}

fn warn(kind: ProviderKind, operation: &'static str, stage: Stage, err: &AniError) {
    tracing::warn!(
        provider = kind.slug(),
        operation,
        stage = stage.name(),
        error = err.key(),
        status = upstream_status(err),
        "tracker request failed"
    );
}
