//! The pure parts of the tool, over every input: the exit status a
//! command's code becomes, and the report of what a run sent.

use offline_run::{exit_byte, report};
use proptest::prelude::*;

proptest! {
    #[test]
    fn a_failure_never_becomes_a_success(code in any::<i32>()) {
        let byte = exit_byte(Some(code));
        prop_assert_eq!(byte == 0, code == 0);
    }

    #[test]
    fn a_code_that_fits_in_a_byte_is_kept(code in 0_u8..=255) {
        prop_assert_eq!(exit_byte(Some(i32::from(code))), code);
    }

    #[test]
    fn each_request_is_listed_once_with_how_often_it_was_sent(
        requests in proptest::collection::vec(
            prop::sample::select(vec!["CONNECT a.invalid:443 HTTP/1.1", "CONNECT b.invalid:443 HTTP/1.1", "GET http://c.invalid/ HTTP/1.1"]),
            1..40,
        )
    ) {
        let requests: Vec<String> = requests.into_iter().map(String::from).collect();
        let text = report(&requests);
        let total_line = format!("sent {} request(s)", requests.len());
        prop_assert!(text.contains(&total_line), "{}", text);
        let mut first_seen: Vec<&String> = Vec::new();
        for request in &requests {
            if !first_seen.contains(&request) {
                first_seen.push(request);
            }
        }
        let mut at = 0;
        for request in first_seen {
            let count = requests.iter().filter(|r| *r == request).count();
            let line = format!("  {count} x {request}\n");
            prop_assert_eq!(text.matches(&line).count(), 1, "{}", text);
            let found = text.find(&line).expect("listed");
            prop_assert!(found >= at, "first seen, first listed: {}", text);
            at = found;
        }
    }
}

#[test]
fn a_failure_without_a_code_is_a_failure() {
    assert_eq!(exit_byte(None), 1);
}
