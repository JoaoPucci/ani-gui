//! A show's thumbnail lookup in flight is shared within an app state.
//! A held-back fill's retry runs on a copy of the state (`held_fill`),
//! which shares the state's cache and its clients. A page never waits on
//! a lookup the retry leads.

use super::*;

/// The AniList request for show 1555's listing (MAL 21).
fn asks_for_the_listing() -> wiremock::MockBuilder {
    wiremock::Mock::given(wiremock::matchers::method("POST")).and(
        wiremock::matchers::body_partial_json(serde_json::json!({ "variables": { "idMal": 21 } })),
    )
}

/// How many times `server` was asked for the listing.
async fn listing_requests(server: &wiremock::MockServer) -> usize {
    server
        .received_requests()
        .await
        .expect("requests recorded")
        .iter()
        .filter(|request| request.method == wiremock::http::Method::POST)
        .count()
}
/// A page's lookup of a show's thumbnails that a held-back fill's retry
/// is already looking up runs on its own rather than wait for the
/// retry's. The retry's AniList request goes at a retry's rank, which
/// stands back for every other request and is refused where a page's is
/// sent; a page handed that refusal would keep its placeholder stills.
/// The retry's request is answered a minute late, so a page that waits
/// on the retry's lookup is seen to wait, while one that runs its own is
/// answered meanwhile.
#[tokio::test]
async fn a_page_does_not_wait_on_a_thumbnail_lookup_a_retry_leads() {
    let kitsu = kitsu_with_mappings("1555", &[("myanimelist/anime", 21)]).await;
    let anilist = wiremock::MockServer::start().await;
    asks_for_the_listing()
        .respond_with(crate::held::FirstLate::new(
            wiremock::ResponseTemplate::new(200).set_body_string(ONE_EP_BODY),
        ))
        .mount(&anilist)
        .await;
    let state = state_with_kitsu_at(&kitsu.uri());
    let copy: AppState = AppState::clone(&state);
    let base = anilist.uri();

    let retry = crate::meta::anilist_gate::as_retry(thumbs_for_show_with_anilist_base(
        &copy,
        "1555",
        Some(&base),
    ));
    tokio::pin!(retry);
    let page = async {
        // The retry's request is out at AniList.
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(30);
        while listing_requests(&anilist).await == 0 {
            assert!(
                tokio::time::Instant::now() < deadline,
                "the retry never asked AniList"
            );
            tokio::time::sleep(std::time::Duration::from_millis(2)).await;
        }
        let lookup = thumbs_for_show_with_anilist_base(&state, "1555", Some(&base));
        tokio::time::timeout(std::time::Duration::from_secs(30), lookup)
            .await
            .ok()
    };
    let page = tokio::select! {
        listing = &mut retry => panic!("the retry's lookup was answered first: {listing:?}"),
        page = page => page,
    };

    let page = page.expect("the page's lookup waited on the lookup the retry leads");
    assert_eq!(page, one_ep_listing());
    assert_eq!(listing_requests(&anilist).await, 2);
}
