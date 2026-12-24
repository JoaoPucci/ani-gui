//! [`refuses_bearer`] finds AniList's `Invalid token` among any errors
//! an answer carries, and nothing else reads as a refused bearer: not
//! another message, not an answer without errors, not a body that is
//! not JSON.

use super::refuses_bearer;
use proptest::prelude::*;

/// An error message that is not AniList's refusal of the bearer.
fn other_message() -> impl Strategy<Value = String> {
    "\\PC{0,24}".prop_filter("not the refusal", |m| m != "Invalid token")
}

fn answer(messages: &[String]) -> Vec<u8> {
    let errors: Vec<_> = messages
        .iter()
        .map(|m| serde_json::json!({ "message": m, "status": 400 }))
        .collect();
    serde_json::to_vec(&serde_json::json!({ "data": null, "errors": errors })).unwrap()
}

proptest! {
    #[test]
    fn the_refusal_is_found_wherever_it_stands(
        before in proptest::collection::vec(other_message(), 0..3),
        after in proptest::collection::vec(other_message(), 0..3),
    ) {
        let mut messages = before;
        messages.push("Invalid token".to_owned());
        messages.extend(after);
        prop_assert!(refuses_bearer(&answer(&messages)));
    }

    #[test]
    fn other_errors_are_no_refusal(
        messages in proptest::collection::vec(other_message(), 0..4),
    ) {
        prop_assert!(!refuses_bearer(&answer(&messages)));
    }

    #[test]
    fn a_body_that_is_not_an_answer_is_no_refusal(body in proptest::collection::vec(any::<u8>(), 0..64)) {
        // Arbitrary bytes are almost never a JSON answer; one that happens
        // to be carries no `Invalid token` error.
        let text = String::from_utf8_lossy(&body);
        prop_assume!(!text.contains("Invalid token"));
        prop_assert!(!refuses_bearer(&body));
    }
}

#[test]
fn an_answer_with_data_and_no_errors_is_no_refusal() {
    assert!(!refuses_bearer(br#"{"data":{"Media":{"episodes":13}}}"#));
}

/// An error beside the refusal whose message is not a string — `null`,
/// a number, an object, or missing — hides nothing.
fn odd_error() -> impl Strategy<Value = serde_json::Value> {
    prop_oneof![
        Just(serde_json::json!({ "message": null, "status": 400 })),
        any::<i64>().prop_map(|n| serde_json::json!({ "message": n })),
        Just(serde_json::json!({ "message": { "text": "x" } })),
        Just(serde_json::json!({ "status": 400 })),
    ]
}

proptest! {
    #[test]
    fn the_refusal_is_found_beside_errors_whose_message_is_no_string(
        before in proptest::collection::vec(odd_error(), 0..3),
        after in proptest::collection::vec(odd_error(), 1..3),
    ) {
        let mut errors = before;
        errors.push(serde_json::json!({ "message": "Invalid token", "status": 400 }));
        errors.extend(after);
        let body = serde_json::to_vec(&serde_json::json!({ "data": null, "errors": errors })).unwrap();
        prop_assert!(refuses_bearer(&body));
    }
}

/// An entry in `errors` that is no object at all — a string, a number,
/// `null`, a list — hides nothing either.
fn stray_entry() -> impl Strategy<Value = serde_json::Value> {
    prop_oneof![
        "\\PC{0,12}".prop_map(serde_json::Value::String),
        any::<i64>().prop_map(|n| serde_json::json!(n)),
        Just(serde_json::Value::Null),
        Just(serde_json::json!(["Invalid token"])),
    ]
}

proptest! {
    #[test]
    fn the_refusal_is_found_beside_entries_that_are_no_object(
        before in proptest::collection::vec(stray_entry(), 0..3),
        after in proptest::collection::vec(stray_entry(), 1..3),
    ) {
        let mut errors = before;
        errors.push(serde_json::json!({ "message": "Invalid token", "status": 400 }));
        errors.extend(after);
        let body = serde_json::to_vec(&serde_json::json!({ "data": null, "errors": errors })).unwrap();
        prop_assert!(refuses_bearer(&body));
    }
}

#[test]
fn errors_that_are_no_list_are_no_refusal() {
    assert!(!refuses_bearer(br#"{"data":null,"errors":null}"#));
    assert!(!refuses_bearer(
        br#"{"data":null,"errors":"Invalid token"}"#
    ));
}
