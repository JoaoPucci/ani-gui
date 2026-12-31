//! A gathered lane's lookups wait for their window before they reach
//! the gate ([`gathered`]). A spare request stands back while any other
//! request waits for its turn, and lookups gathering in a lane are
//! waiting for theirs: so a spare lane whose window ends first leaves
//! the turn to a lane of other lookups still gathering beside it.
//!
//! A cold Home with the video sources on warms its Continue strip's
//! stills and banners and hands the strip's grouping read on at the same
//! moment, each gathered in a lane of its own; the grouping read, whose
//! lane happened to wake first, went to AniList ahead of the artwork
//! about half the time.

use std::time::Duration;

use super::*;
use crate::meta::anilist_gate::{as_spare, in_background, share_for_tests, Class, Pace, ANILIST};
use crate::meta::anilist_recording::Recording;

async fn anilist() -> wiremock::MockServer {
    let server = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::method("POST"))
        .respond_with(
            wiremock::ResponseTemplate::new(200).set_body_string(
                r#"{"data":{"Page":{"pageInfo":{"hasNextPage":false},"media":[]}}}"#,
            ),
        )
        .mount(&server)
        .await;
    server
}

/// Wait, up to five seconds, until `lane` of kind `K` gathers a lookup.
async fn until_gathering<K: Kind>(lane: &str) {
    let until = tokio::time::Instant::now() + Duration::from_secs(5);
    while K::lanes().gathered(lane) == 0 {
        assert!(
            tokio::time::Instant::now() < until,
            "the lookup never joined its lane"
        );
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
}

#[tokio::test]
async fn a_spare_lane_whose_window_ends_first_stands_back_for_a_lane_still_gathering() {
    let server = anilist().await;
    let base = server.uri();
    let gate = share_for_tests(
        &base,
        Pace {
            min_gap: Duration::from_millis(20),
            ..ANILIST
        },
    );
    let client = reqwest::Client::new();
    let lane = "a-strip-warm";
    let grouping = tokio::spawn({
        let (client, base) = (client.clone(), base.clone());
        in_background(as_spare(gathered(async move {
            crate::meta::anilist_recording::recording_coalesced(&client, lane, 1, Some(&base)).await
        })))
    });
    until_gathering::<Recording>(lane).await;
    // The artwork's lane opens early in the grouping lane's window, so
    // its own window ends just after the grouping lane's.
    tokio::time::sleep(WINDOW / 10).await;
    let stills = tokio::spawn({
        let (client, base) = (client.clone(), base.clone());
        in_background(gathered(async move {
            crate::meta::anilist_streaming_eps::streaming_listing_coalesced(
                &client,
                lane,
                Want {
                    mal: Some(1),
                    anilist: None,
                },
                Some(&base),
            )
            .await
        }))
    });
    let (grouping, stills) = tokio::time::timeout(Duration::from_secs(10), async {
        (grouping.await, stills.await)
    })
    .await
    .expect("both answered");
    // What either read made of the empty page is not what this holds.
    let _ = grouping.expect("the grouping task");
    let _ = stills.expect("the stills task");
    assert_eq!(
        gate.let_go(),
        [Class::Background, Class::Spare],
        "the grouping read went ahead of the stills gathering beside it"
    );
}
