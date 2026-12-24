//! Whether AniList's answer refuses the bearer itself.
//!
//! AniList does not answer a bearer it does not take with a 401. Sent a
//! made-up bearer, it answers HTTP 400 with a GraphQL error whose
//! message is `Invalid token`:
//!
//! ```json
//! {"data":null,"errors":[{"message":"Invalid token","status":400}]}
//! ```
//!
//! A revoked bearer, or one past its year, has not been observed
//! answering, and is taken to be answered the same way. Read as any other
//! 400, that is the tracker rejecting the request, and the renderer's
//! handling of a refused bearer — renewing the sign-in, or saying it
//! ended — never runs. The account transport asks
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
