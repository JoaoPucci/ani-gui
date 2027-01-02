//! The check's two routes: "what of this show can be played, and how
//! far", for one show and for a list of them.
//!
//! Each reads the launch's mode once and branches on it. On the
//! released path a route is the released handler, handed the request
//! as it arrived. In the video sources' mode the check answers what
//! the sources offer ([`crate::offer::answer`]), and an answer that
//! went out ahead of a reading still running carries that reading's
//! ticket the way a page read does ([`super::refill`]): the page
//! waits on the ticket and reads once more when it lands.
//!
//! Beside them, two reads a page makes over what it holds. Where a
//! viewer goes from where they stand reads what the page sends, and in
//! the video sources' mode what this machine keeps of the show's files
//! and holes, asking no site. What is known of the other audio is the
//! batch read of it, and so branches as the batch does. And the seed a
//! page sends before it checks a list's cards one at a time.

use std::future::Future;
use std::sync::Arc;

use axum::extract::{FromRequest, Request, State};
use axum::response::{IntoResponse, Response};
use axum::Json;

use super::availability_inner::{
    AvailabilityArgs, AvailabilityBatchArgs, AvailabilityBatchResponse,
};
use super::refill::with_refills;
use crate::app::AppState;
use crate::commands::held_fill;
use crate::offer::answer::{self, Question};
use crate::offer::merge::ShowOffer;
use crate::offer::resume::OtherAudio;
use crate::offer::steps::OtherAudioAsk;
use crate::offer::steps_joined::{self, ShowAnswers, ShowAsks};
use crate::offer::{self, Mode};

/// `POST /api/availability`.
///
/// The body is read after the mode, by the mode's own reader: the
/// released path reads the released question and refuses what the
/// released handler refuses, in the same words.
pub(super) async fn check(State(state): State<Arc<AppState>>, request: Request) -> Response {
    match offer::mode::of(&state).await {
        Mode::Legacy => match Json::<AvailabilityArgs>::from_request(request, &state).await {
            Ok(args) => super::post_availability(State(state), args)
                .await
                .into_response(),
            Err(refused) => refused.into_response(),
        },
        Mode::Sources(on) => match Json::<Question>::from_request(request, &state).await {
            Ok(Json(asked)) => served(answer::offer(&state, on, &asked)).await,
            Err(refused) => refused.into_response(),
        },
    }
}

/// `reading`'s answer as the response, carrying the tickets of the
/// work it left running.
async fn served(reading: impl Future<Output = ShowOffer>) -> Response {
    let (offer, tickets) = held_fill::collect(reading).await;
    with_refills(Json(offer), &tickets)
}

/// `POST /api/availability/batch`: what is kept, in either mode.
pub(super) async fn batch(
    State(state): State<Arc<AppState>>,
    Json(args): Json<AvailabilityBatchArgs>,
) -> Json<AvailabilityBatchResponse> {
    match offer::mode::of(&state).await {
        Mode::Legacy => super::post_availability_batch(State(state), Json(args)).await,
        Mode::Sources(on) => Json(answer::kept_verdicts(&state, on, &args).await),
    }
}

/// `POST /api/availability/steps`: where each viewer asked about
/// goes from where they stand, from what the page holds
/// ([`crate::offer::steps`]). In the video sources' mode, across the
/// files the show's sources keep as holding several episodes, read for
/// an ask that names its show ([`crate::offer::steps_joined`]); the
/// released mode reads nothing.
pub(super) async fn steps(
    State(state): State<Arc<AppState>>,
    Json(asks): Json<ShowAsks>,
) -> Json<ShowAnswers> {
    Json(steps_joined::answers(&state, &asks).await)
}

/// `POST /api/availability/other-audio`: what is known of the other
/// audio of a show, read as the batch reads it in the launch's mode,
/// asking nobody.
pub(super) async fn other_audio(
    State(state): State<Arc<AppState>>,
    Json(asked): Json<OtherAudioAsk>,
) -> Json<OtherAudio> {
    let Json(kept) = batch(State(state), Json(asked.batch())).await;
    Json(asked.answer(&kept))
}

/// The most shows one seed carries: one page of AniList's batch. Any
/// past it are left to their cards' checks, which ask one at a time.
const SEED_MAX: usize = crate::meta::anilist_pages::PAGE_CAP;

/// Body of `POST /api/availability/seed`: the Kitsu shows of the cards
/// a page is about to check.
#[derive(Debug, serde::Deserialize)]
pub(super) struct SeedBody {
    kitsu_ids: Vec<String>,
}

/// `POST /api/availability/seed`: with the video sources on, ask
/// together what the checks of the cards `kitsu_ids` name will each
/// read on their own, which AniList media record their show's
/// MyAnimeList id
/// ([`crate::commands::anilist_ids::keep_checks_recordings`]), and
/// answer once it is kept: the first [`SEED_MAX`] shows, each once.
/// With the switch off nothing reads it, and nothing is asked. A page
/// sends it with its reads' signal and does not wait for it: the search
/// page for its cards, Home for its Continue rows matched by title. A
/// page left closes the request, and drops the seed.
pub(super) async fn seed(
    State(state): State<Arc<AppState>>,
    Json(body): Json<SeedBody>,
) -> axum::http::StatusCode {
    let shows: Vec<&str> = body
        .kitsu_ids
        .iter()
        .take(SEED_MAX)
        .map(String::as_str)
        .collect();
    crate::commands::anilist_ids::keep_checks_recordings(&state, &shows, None).await;
    axum::http::StatusCode::NO_CONTENT
}

#[cfg(test)]
#[path = "availability_test.rs"]
mod tests;

#[cfg(test)]
#[path = "availability_by_number_test.rs"]
mod by_number_tests;

#[cfg(test)]
#[path = "availability_steps_test.rs"]
mod steps_tests;

#[cfg(test)]
#[path = "availability_steps_oracle_test.rs"]
mod steps_oracle_tests;

#[cfg(test)]
#[path = "availability_warm_sources_test.rs"]
mod warm_sources_tests;

#[cfg(test)]
#[path = "availability_joined_test.rs"]
mod joined_tests;

#[cfg(test)]
#[path = "availability_hole_table_test.rs"]
mod hole_table_tests;

#[cfg(test)]
#[path = "availability_agree_test.rs"]
mod agree_tests;

#[cfg(test)]
#[path = "availability_reading_down_test.rs"]
mod reading_down_tests;
