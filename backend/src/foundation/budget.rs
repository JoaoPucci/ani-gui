//! The time the catalogue's read is given, and how its two parts
//! share it.

use std::future::Future;
use std::time::Duration;

/// How long the whole read may take. A play does not wait longer
/// than this on the catalogue. A number and a filing not read by
/// then are handed over as [`super::Show::unread`], which a source
/// asked by tracker number answers as inconclusive, and the sources
/// after it are asked. A play's page of episodes not read by then
/// costs what the page would have said and nothing else.
pub const BUDGET: Duration = Duration::from_secs(10);

/// Run `first` and then `then`, both inside one `budget` counted
/// from now: `then` has only what `first` left of it, so the two
/// together never outlast the budget.
///
/// `None` when `first` did not finish in time, and `then` is then not
/// started. Otherwise what `first` came to, and whether `then`
/// finished too: a `then` that was cut costs nothing of `first`.
pub(super) async fn within<A>(
    budget: Duration,
    first: impl Future<Output = A>,
    then: impl Future<Output = ()>,
) -> Option<(A, bool)> {
    let deadline = tokio::time::Instant::now() + budget;
    let first = tokio::time::timeout_at(deadline, first).await.ok()?;
    let finished = tokio::time::timeout_at(deadline, then).await.is_ok();
    Some((first, finished))
}

#[cfg(test)]
#[path = "budget_test.rs"]
mod tests;

#[cfg(test)]
#[path = "budget_prop_test.rs"]
mod prop_tests;
