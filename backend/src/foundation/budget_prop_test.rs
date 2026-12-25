//! Property coverage for the budget the catalogue's read shares
//! between its two parts.

use std::time::Duration;

use proptest::prelude::*;
use tokio::time::{sleep, Instant};

use super::*;

const fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

/// A part that takes `long`, counted from when it begins. A sleep
/// made ahead would count from when it was made.
async fn nap(long: Duration) {
    sleep(long).await;
}

/// Run the two parts as sleeps of `first` and `then` milliseconds
/// under `budget`, on a paused clock of its own: what came of it,
/// and how long it took.
fn run(budget: u64, first: u64, then: u64) -> (Option<(u8, bool)>, Duration) {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()
        .expect("a runtime");
    runtime.block_on(async {
        let started = Instant::now();
        let read = within(
            ms(budget),
            async {
                sleep(ms(first)).await;
                7
            },
            nap(ms(then)),
        )
        .await;
        (read, started.elapsed())
    })
}

proptest! {
    /// However long the two parts take, the read ends by its budget.
    /// The first part is lost only when it alone outlasts the budget,
    /// the second is cut exactly when the two together do, and a read
    /// inside the budget takes only as long as its parts.
    #[test]
    fn the_two_parts_share_one_budget(
        budget in 10u64..20_000,
        first in 0u64..30_000,
        then in 0u64..30_000,
    ) {
        // A part ending on the very millisecond the budget does is
        // the timer's to call.
        prop_assume!(first.abs_diff(budget) > 2 && (first + then).abs_diff(budget) > 2);
        let (read, elapsed) = run(budget, first, then);
        prop_assert!(elapsed <= ms(budget + 2), "{:?}", elapsed);
        let expected = if first > budget {
            (None, budget)
        } else if first + then > budget {
            (Some((7, false)), budget)
        } else {
            (Some((7, true)), first + then)
        };
        prop_assert_eq!(read, expected.0);
        prop_assert!(
            elapsed >= ms(expected.1) && elapsed <= ms(expected.1 + 2),
            "{:?} for {:?}", elapsed, expected.1
        );
    }
}
