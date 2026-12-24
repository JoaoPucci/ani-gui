//! Whether AniList's answer refuses the bearer itself.
//!
//! AniList does not answer a bearer it no longer takes — revoked from
//! anilist.co, or past its year — with a 401. It answers HTTP 400 with
//! a GraphQL error whose message is `Invalid token`:
//!
//! ```json
//! {"data":null,"errors":[{"message":"Invalid token","status":400}]}
//! ```
//!
//! Read as any other 400, that is the tracker rejecting the request,
//! and the app neither renews the sign-in nor says it ended: every
//! write answers "Couldn't save" instead. The account transport asks
//! [`refuses_bearer`] of a 400's body and answers such a refusal as the
//! 401 it means. Split from [`super::anilist_user`] so that file stays
//! inside the CRAP gate's per-file bar.

use serde::Deserialize;

/// The message AniList's refusal of a bearer carries.
const INVALID_TOKEN: &str = "Invalid token";

/// Whether `body`, the answer to an authenticated request, says AniList
/// refused the bearer: one of its GraphQL errors is `Invalid token`.
/// A body that is not such an answer says nothing of the bearer.
#[must_use]
pub(crate) fn refuses_bearer(body: &[u8]) -> bool {
    #[derive(Deserialize)]
    struct Answer {
        #[serde(default)]
        errors: Vec<Error>,
    }
    // Each error's message as whatever JSON it is: one that is `null`,
    // a number or missing must not fail the parse and hide the refusal
    // beside it.
    #[derive(Deserialize)]
    struct Error {
        #[serde(default)]
        message: serde_json::Value,
    }
    serde_json::from_slice::<Answer>(body).is_ok_and(|answer| {
        answer
            .errors
            .iter()
            .any(|e| e.message.as_str() == Some(INVALID_TOKEN))
    })
}

#[cfg(test)]
#[path = "anilist_refusal_prop_test.rs"]
mod prop_tests;
