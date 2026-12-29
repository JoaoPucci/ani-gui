//! Property coverage for the reading of a failed curl child: the exit
//! code decides, and the error line only says which side a timeout or
//! a proxy's refusal was on.

use super::never_reached;
use proptest::prelude::*;

/// Exit codes that say the request was never sent to the host.
const NO_CONNECTION: &[i32] = &[5, 6, 7, 35, 58, 59, 60, 77, 97];

/// What curl writes for a timeout before the connection was made.
const CONNECT_PHASE: &[&str] = &[
    "Connection timed out after",
    "Failed to connect to",
    "Resolving timed out after",
    "SSL connection timeout",
    "Proxy CONNECT aborted due to timeout",
];

/// What earlier curls write, with exit 56, for a proxy that refused the
/// tunnel.
const PROXY_REFUSED: &[&str] = &["from proxy after CONNECT", "CONNECT tunnel failed"];

/// Any error line, the phrases above among the ones it may carry.
fn any_line() -> impl Strategy<Value = String> {
    let phrase = proptest::sample::select(
        CONNECT_PHASE
            .iter()
            .chain(PROXY_REFUSED)
            .copied()
            .collect::<Vec<_>>(),
    );
    ("[ -~]{0,40}", proptest::option::of(phrase), "[ -~]{0,40}")
        .prop_map(|(head, phrase, tail)| format!("{head}{}{tail}", phrase.unwrap_or("")))
}

proptest! {
    /// A code that says the request was never sent is never reached,
    /// whatever the line beside it says.
    #[test]
    fn a_code_that_made_no_connection_decides_whatever_the_line(
        code in proptest::sample::select(NO_CONNECTION.to_vec()),
        line in any_line(),
    ) {
        prop_assert!(never_reached(Some(code), &line));
    }

    /// A code outside the readings is reached, whatever the line beside
    /// it says: the line never makes a failure curl placed past the
    /// connection, or did not place, into one before it.
    #[test]
    fn a_code_outside_the_readings_is_reached_whatever_the_line(
        code in any::<i32>().prop_filter("outside the readings", |c| {
            !NO_CONNECTION.contains(c) && *c != 28 && *c != 56
        }),
        line in any_line(),
    ) {
        prop_assert!(!never_reached(Some(code), &line));
    }

    /// A timeout is never reached exactly when its line says the
    /// connection was not made.
    #[test]
    fn a_timeout_is_read_by_the_phase_its_line_names(line in any_line()) {
        let connect_phase = CONNECT_PHASE.iter().any(|p| line.contains(p));
        prop_assert_eq!(never_reached(Some(28), &line), connect_phase);
    }

    /// A transfer timed out with the host's answer under way is
    /// reached, however long it ran and however much it read.
    #[test]
    fn a_timeout_past_the_connection_is_reached(ms in 0u32..100_000, bytes in 0u64..10_000_000) {
        let line = format!("curl: (28) Operation timed out after {ms} milliseconds with {bytes} bytes received");
        prop_assert!(!never_reached(Some(28), &line));
    }

    /// A failed receive is never reached exactly when its line says the
    /// proxy refused the tunnel.
    #[test]
    fn a_failed_receive_is_read_by_whether_the_proxy_refused(line in any_line()) {
        let refused = PROXY_REFUSED.iter().any(|p| line.contains(p));
        prop_assert_eq!(never_reached(Some(56), &line), refused);
    }

    /// A child with no exit code says nothing of where it was.
    #[test]
    fn no_exit_code_is_reached_whatever_the_line(line in any_line()) {
        prop_assert!(!never_reached(None, &line));
    }
}
