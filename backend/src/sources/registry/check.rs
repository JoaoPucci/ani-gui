//! "Check now": one request to a source's site, because a viewer
//! asked, and its health recorded from the answer. It is read as a
//! trial (`docs/sources.md`, "A source's health"), run whether or not
//! one is due and whether or not the source is switched on: the viewer
//! pressed the button for that source. Before a resting source's trial
//! is due, an answer brings it up and a failure changes nothing
//! ([`crate::sources::health::after`]).
//!
//! What is asked is the cheapest question each kind of source
//! answers, about a show every catalogue carries, and the answer
//! itself is not kept: a source asked by number is asked whether it
//! has the first episode of MyAnimeList's entry [`ENTRY`], and a
//! source with a list of its own is asked for [`TITLE`] in it. Only
//! whether the site answered counts.

/// The MyAnimeList entry a source asked by number is asked about.
pub const ENTRY: u32 = 1;

/// The title a source with a list of its own is searched for.
pub const TITLE: &str = "Cowboy Bebop";

/// How long the site has to answer before the check counts it as not
/// answering.
pub const BUDGET: std::time::Duration = std::time::Duration::from_secs(6);

use std::sync::Arc;

use crate::app::AppState;
use crate::error::AniError;
use crate::scraper::gate::ScrapePriority;
use crate::sources::health::{self, failure_of, Failure, Outcome};
use crate::sources::{Audio, SourceId};

/// Ask `id`'s site the check's one question and record in its health
/// what the answer says of the site; whether the answer said anything
/// of it. Nothing is said where the source cannot be built on this
/// build, or the answer says nothing of the site (the app's own gate
/// held the request, say).
pub async fn check_now(state: &Arc<AppState>, id: SourceId) -> bool {
    let Some(answer) = asked(state, id).await else {
        return false;
    };
    let Some(outcome) = outcome_of(&answer) else {
        return false;
    };
    health::record(&state.cache_pool, id, outcome, crate::sources::facts::now());
    true
}

/// The site's answer to the check, or `None` when there is no site to
/// ask on this build.
async fn asked(state: &Arc<AppState>, id: SourceId) -> Option<Result<(), AniError>> {
    if let Some(pages) = super::clients::pages_for(state, id) {
        let by = tokio::time::Instant::now() + BUDGET;
        return Some(pages.has_by(ENTRY, 1, Audio::Sub, by).await.map(|_| ()));
    }
    let provider = super::listing_provider(id)?;
    let answer = match super::clients::client_for(state, provider, ScrapePriority::Interactive) {
        Ok(client) => tokio::time::timeout(BUDGET, client.search(TITLE))
            .await
            .unwrap_or(Err(AniError::Timeout))
            .map(|_| ()),
        Err(error) => Err(error),
    };
    Some(answer)
}

/// What the check's `answer` says of the site, for its health: `None`
/// when it says nothing of it. A failure health counts is that
/// failure, except that a site out of time is down at once: the check
/// is a trial the viewer asked for, not one slow answer among a
/// play's, and the page says what it found. Any other answer from the
/// site, its "not found" or its refusal of the request included, is
/// the site answering; the app's own failures say nothing.
#[must_use]
pub fn outcome_of(answer: &Result<(), AniError>) -> Option<Outcome> {
    match answer {
        Ok(()) => Some(Outcome::Answered),
        Err(error) => match failure_of(error) {
            Some(Failure::Slow) => Some(Outcome::Failed(Failure::AtOnce)),
            Some(failure) => Some(Outcome::Failed(failure)),
            None => matches!(error, AniError::Upstream { .. }).then_some(Outcome::Answered),
        },
    }
}

#[cfg(test)]
#[path = "check_test.rs"]
mod tests;
