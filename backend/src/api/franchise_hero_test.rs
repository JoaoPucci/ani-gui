//! The artwork the franchise page's banner is framed from, over a
//! mocked Kitsu and a seeded cache: what the franchise's reads and the
//! stored detail already hold of the show the page is named for, in
//! every size, and no request made to learn more.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use serde_json::{json, Value};
use tempfile::TempDir;
use tower::ServiceExt;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use crate::app::AppState;
use crate::cache::meta_cache_put;
use crate::commands::anilist_banner_memo;

pub(super) const TODAY: &str = "2026-11-02";

/// The 2012 series, the show JoJo's franchise page is named for.
pub(super) const TV: &str = "7158";
/// Stardust Crusaders, its sequel: the show the page is opened from.
pub(super) const SC: &str = "8063";

pub(super) fn cover(id: &str) -> Value {
    json!({
        "tiny": format!("https://media.kitsu.app/anime/{id}/cover_image/tiny.jpg"),
        "small": format!("https://media.kitsu.app/anime/{id}/cover_image/small.jpg"),
        "large": format!("https://media.kitsu.app/anime/{id}/cover_image/large.jpg"),
        "original": format!("https://media.kitsu.app/anime/{id}/cover_image/original.png"),
    })
}

pub(super) fn poster(id: &str) -> Value {
    json!({
        "tiny": format!("https://media.kitsu.app/anime/{id}/poster_image/tiny.jpg"),
        "small": format!("https://media.kitsu.app/anime/{id}/poster_image/small.jpg"),
        "medium": format!("https://media.kitsu.app/anime/{id}/poster_image/medium.jpg"),
        "large": format!("https://media.kitsu.app/anime/{id}/poster_image/large.jpg"),
        "original": format!("https://media.kitsu.app/anime/{id}/poster_image/original.jpg"),
    })
}

/// A page of Kitsu's relations: `role` to the anime `id`, which carries
/// `poster` and `cover` as Kitsu serves them.
pub(super) fn listing(role: &str, id: &str, start: &str, poster: &Value, cover: &Value) -> Value {
    json!({
        "data": [{ "type": "mediaRelationships", "attributes": { "role": role },
            "relationships": { "destination": { "data": { "type": "anime", "id": id } } } }],
        "included": [{ "type": "anime", "id": id, "attributes": {
            "canonicalTitle": format!("T{id}"), "subtype": "TV", "status": "finished",
            "episodeCount": 24, "startDate": start,
            "posterImage": poster, "coverImage": cover } }],
        "meta": { "count": 1 }
    })
}

/// Kitsu relating the two series to each other, the 2012 series with
/// the artwork given.
pub(super) async fn kitsu(tv_poster: &Value, tv_cover: &Value) -> MockServer {
    let server = MockServer::start().await;
    for (of, body) in [
        (
            SC,
            listing("prequel", TV, "2012-10-06", tv_poster, tv_cover),
        ),
        (
            TV,
            listing("sequel", SC, "2014-04-05", &poster(SC), &cover(SC)),
        ),
    ] {
        Mock::given(method("GET"))
            .and(path(format!("/anime/{of}/media-relationships")))
            .respond_with(ResponseTemplate::new(200).set_body_json(body))
            .mount(&server)
            .await;
    }
    server
}

pub(super) fn state(td: &TempDir, kitsu: &MockServer) -> AppState {
    let mut state = crate::api::tests::test_app_state(td);
    state.kitsu = crate::meta::kitsu::KitsuClient::with_base(reqwest::Client::new(), kitsu.uri());
    state
}

/// A show's detail as the detail read stores it.
pub(super) fn seed_detail(state: &AppState, id: &str, start: &str, art: &Value) {
    let mut detail = json!({
        "id": id, "canonical_title": format!("T{id}"), "titles": {}, "abbreviated_titles": [],
        "slug": null, "synopsis": null, "start_date": start, "end_date": null,
        "episode_count": 24, "average_rating": null, "subtype": "TV", "status": "finished",
        "age_rating": null, "popularity_rank": null, "poster_image": null, "cover_image": null
    });
    for (k, v) in art.as_object().expect("art") {
        detail[k] = v.clone();
    }
    meta_cache_put(
        &state.cache_pool,
        &crate::commands::kitsu::anime_detail_key(id),
        &detail.to_string(),
        3600,
    )
    .expect("seed detail");
}

/// Stardust Crusaders' own detail: the walk reads the detail of the
/// show it starts from, and nothing here is about its artwork.
pub(super) fn seed_sc(state: &AppState) {
    seed_detail(state, SC, "2014-04-05", &json!({}));
}

/// The banner the trending feed remembered for a show.
pub(super) fn remember_banner(state: &AppState, id: &str, url: &str) {
    meta_cache_put(
        &state.cache_pool,
        &format!("{}{id}", crate::cache::families::ANILIST_BANNER),
        url,
        3600,
    )
    .expect("remember banner");
}

/// The franchise page's answer for `id`.
pub(super) async fn page(state: AppState, id: &str) -> Value {
    let router = crate::api::test_router(std::sync::Arc::new(state));
    let r = router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/watch-order/{id}/franchise"))
                .header("content-type", "application/json")
                .body(Body::from(json!({ "today": TODAY }).to_string()))
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert_eq!(r.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(r.into_body(), 1024 * 1024)
        .await
        .expect("body");
    let view: Value = serde_json::from_slice(&bytes).expect("json");
    view["page"].clone()
}

/// Every request Kitsu was sent, as paths.
async fn asked(kitsu: &MockServer) -> Vec<String> {
    let mut paths: Vec<String> = kitsu
        .received_requests()
        .await
        .expect("recorded")
        .iter()
        .map(|r| r.url.path().to_string())
        .collect();
    paths.sort();
    paths
}

pub(super) const BANNER: &str =
    "https://s4.anilist.co/file/anilistcdn/media/anime/banner/14719.jpg";

/// Opened from the sequel, the page is named for the 2012 series,
/// which only a listing has told the app about: the page carries the
/// cover and the poster in every size that listing held, the sizes the
/// show's own page picks its banner from.
#[tokio::test]
async fn the_page_carries_its_show_s_cover_and_poster_in_every_size_the_listing_held() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &cover(TV)).await;
    let state = state(&td, &kitsu);
    seed_sc(&state);
    let page = page(state, SC).await;
    assert_eq!(page["art"]["id"], TV, "the page is named for the series");
    assert_eq!(
        page["hero"],
        json!({ "cover_image": cover(TV), "poster_image": poster(TV) })
    );
}

/// Learning the artwork asks Kitsu for nothing the walk does not read:
/// the two listings, and no show's detail.
#[tokio::test]
async fn the_artwork_costs_no_request_beyond_the_franchise_s_listings() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    let state = state(&td, &kitsu);
    seed_sc(&state);
    let page = page(state, SC).await;
    assert_eq!(
        page["hero"],
        json!({ "cover_image": null, "poster_image": poster(TV) }),
        "a show with no cover anywhere is drawn from its poster"
    );
    assert_eq!(
        asked(&kitsu).await,
        vec![
            format!("/anime/{TV}/media-relationships"),
            format!("/anime/{SC}/media-relationships"),
        ]
    );
}

/// A show whose own page was opened has its detail stored, with the
/// banner that read found: the franchise page carries that artwork,
/// the one the show's page draws from, over the listing's.
#[tokio::test]
async fn a_show_whose_page_was_opened_brings_the_artwork_its_page_draws() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    let state = state(&td, &kitsu);
    seed_sc(&state);
    // Kitsu has no cover: the show's detail read filled it from AniList.
    let filled = json!({
        "anilist_banner": BANNER,
        "cover_image": { "tiny": null, "small": null, "large": BANNER, "original": BANNER },
        "poster_image": poster(TV),
    });
    seed_detail(&state, TV, "2012-10-06", &filled);
    assert_eq!(page(state, SC).await["hero"], filled);
}

/// The page opened for the series itself reads that show's detail in
/// its walk, and carries the banner the trending feed remembered for
/// it, as the show's page does.
#[tokio::test]
async fn the_page_s_own_show_brings_its_detail_and_the_banner_remembered_for_it() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &cover(TV)).await;
    let state = state(&td, &kitsu);
    seed_detail(
        &state,
        TV,
        "2012-10-06",
        &json!({ "cover_image": cover(TV), "poster_image": poster(TV) }),
    );
    remember_banner(&state, TV, BANNER);
    let page = page(state, TV).await;
    assert_eq!(page["art"]["id"], TV);
    assert_eq!(
        page["hero"],
        json!({ "anilist_banner": BANNER, "cover_image": cover(TV), "poster_image": poster(TV) })
    );
}

/// A show Kitsu has no cover for, whose page was never opened, takes
/// the banner the app already holds for it, in the cover's place as
/// the show's own detail would carry it.
#[tokio::test]
async fn a_show_with_no_kitsu_cover_takes_the_banner_the_app_already_holds() {
    let filled = json!({
        "anilist_banner": BANNER,
        "cover_image": { "tiny": null, "small": null, "large": BANNER, "original": BANNER },
        "poster_image": poster(TV),
    });

    // Remembered by the trending feed.
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &Value::Null).await;
    let listed = state(&td, &kitsu);
    seed_sc(&listed);
    remember_banner(&listed, TV, BANNER);
    assert_eq!(page(listed, SC).await["hero"], filled);

    // Found by a Continue strip's warm, which the show's detail read
    // takes once: the franchise page reads it and leaves it there.
    let td = tempfile::tempdir().expect("td");
    let warmed = state(&td, &kitsu);
    seed_sc(&warmed);
    anilist_banner_memo::remember_warmed(&warmed.cache_pool, TV, Some(BANNER));
    let pool = warmed.cache_pool.clone();
    assert_eq!(page(warmed, SC).await["hero"], filled);
    assert_eq!(
        anilist_banner_memo::warmed(&pool, TV),
        Some(Some(BANNER.to_string())),
        "the detail read still finds the warm's answer"
    );
}

/// A show with no artwork anywhere has none to carry: the banner is
/// then the page's accent alone.
#[tokio::test]
async fn a_show_with_no_artwork_carries_none() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&Value::Null, &Value::Null).await;
    let state = state(&td, &kitsu);
    seed_sc(&state);
    assert_eq!(
        page(state, SC).await["hero"],
        json!({ "cover_image": null, "poster_image": null })
    );
}

/// A listing stored before the read kept every size holds one cover and
/// one poster per show. It is read again, once, rather than served.
#[tokio::test]
async fn a_listing_stored_before_every_size_was_kept_is_read_again() {
    let td = tempfile::tempdir().expect("td");
    let kitsu = kitsu(&poster(TV), &cover(TV)).await;
    let state = state(&td, &kitsu);
    seed_sc(&state);
    for id in [TV, SC] {
        let other = if id == TV { SC } else { TV };
        let entry = json!({ "id": other, "title": format!("T{other}"), "subtype": "TV",
            "start": "2013-01-01", "episodes": 24, "status": "finished",
            "poster": null, "cover": null });
        let role = if id == TV { "sequel" } else { "prequel" };
        let old = json!({ "complete": true, "relations": [
            { "role": role, "kind": "anime", "id": other, "subtype": "TV", "entry": entry }] });
        meta_cache_put(
            &state.cache_pool,
            &format!("kitsu:franchise-rel:v1:{id}"),
            &old.to_string(),
            3600,
        )
        .expect("seed the old listing");
    }
    let page = page(state, SC).await;
    assert_eq!(
        page["hero"],
        json!({ "cover_image": cover(TV), "poster_image": poster(TV) })
    );
    assert_eq!(
        asked(&kitsu).await,
        vec![
            format!("/anime/{TV}/media-relationships"),
            format!("/anime/{SC}/media-relationships"),
        ]
    );
}

/// The paths an image host was asked for.
async fn fetched(images: &MockServer) -> Vec<String> {
    images
        .received_requests()
        .await
        .expect("recorded")
        .iter()
        .map(|r| r.url.path().to_string())
        .collect()
}

/// Kitsu can serve a size as a presigned link whose signature lasts
/// minutes, while a listing is kept for a day or a week. Every signed
/// size a listing keeps, of every show it relates, is fetched as the
/// listing is stored, while the signatures hold. A franchise page read
/// from the stored listings afterwards, however much later, draws its
/// show's upload from the bytes kept, as a show's own page does after
/// its detail read.
#[tokio::test]
async fn a_listing_s_signed_artwork_is_kept_while_its_signatures_hold() {
    let images = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![0u8; 8]))
        .mount(&images)
        .await;
    let signed = |name: &str| format!("{}/{name}.png?X-Amz-Signature=deadbeef", images.uri());
    // Each show's sized variants are on the CDN and its uploads behind
    // a signature, as the recorded listing of anime 12 has anime 11551:
    // an entry is drawn with its `large` cover, which is not signed.
    let mut tv_cover = cover(TV);
    tv_cover["original"] = json!(signed("tv-cover"));
    let mut tv_poster = poster(TV);
    tv_poster["original"] = json!(signed("tv-poster"));
    let mut sc_cover = cover(SC);
    sc_cover["original"] = json!(signed("sc-cover"));
    let kitsu = MockServer::start().await;
    for (of, body) in [
        (
            SC,
            listing("prequel", TV, "2012-10-06", &tv_poster, &tv_cover),
        ),
        (
            TV,
            listing("sequel", SC, "2014-04-05", &poster(SC), &sc_cover),
        ),
    ] {
        Mock::given(method("GET"))
            .and(path(format!("/anime/{of}/media-relationships")))
            .respond_with(ResponseTemplate::new(200).set_body_json(body))
            .mount(&kitsu)
            .await;
    }
    let td = tempfile::tempdir().expect("td");
    let state = std::sync::Arc::new(state(&td, &kitsu));
    seed_sc(&state);

    // The walk alone, as a show page's strip or the rail reads it: the
    // listings are read and stored, and every upload they keep is
    // fetched. The fetches are spawned: poll for them; the deadline
    // only bounds a failure.
    crate::commands::franchise::franchise(&state, SC)
        .await
        .expect("the walk");
    let uploads = ["/sc-cover.png", "/tv-cover.png", "/tv-poster.png"];
    let kept = || async {
        let mut paths = fetched(&images).await;
        paths.sort();
        paths.dedup();
        paths
    };
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
    while kept().await.len() < uploads.len() && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert_eq!(kept().await, uploads);
    // A fetch is seen by the host before its bytes are on disk: wait
    // for the bytes themselves.
    let on_disk = || {
        ["tv-cover", "tv-poster", "sc-cover"].iter().all(|name| {
            crate::meta::images::read_cached(&state.image_cache_dir, &signed(name)).is_some()
        })
    };
    while !on_disk() && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert!(on_disk(), "every upload's bytes are kept");

    // The signatures lapse: the host refuses every link from here on.
    images.reset().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(403))
        .mount(&images)
        .await;

    // The page, named for the 2012 series, read from the stored
    // listings: it carries the signed uploads, and each is served from
    // the bytes kept.
    let router = crate::api::test_router(state.clone());
    let r = router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/watch-order/{SC}/franchise"))
                .header("content-type", "application/json")
                .body(Body::from(json!({ "today": TODAY }).to_string()))
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert_eq!(r.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(r.into_body(), 1024 * 1024)
        .await
        .expect("body");
    let view: Value = serde_json::from_slice(&bytes).expect("json");
    let hero = &view["page"]["hero"];
    assert_eq!(hero["cover_image"]["original"], json!(signed("tv-cover")));
    assert_eq!(hero["poster_image"]["original"], json!(signed("tv-poster")));
    for name in ["tv-cover", "tv-poster", "sc-cover"] {
        let served = crate::meta::images::get_or_fetch(
            &state.meta_http,
            &state.image_cache_dir,
            &state.cache_pool,
            &signed(name),
        )
        .await;
        assert!(
            served.is_ok(),
            "{name} is drawn from the bytes kept, not asked of the host again: {served:?}"
        );
    }
    assert_eq!(fetched(&images).await, Vec::<String>::new());
}

/// A show whose page was opened has its detail stored, and the
/// franchise page reads that row straight from the cache, past the
/// detail read that warms a row's signed links. A signed size of that
/// artwork whose bytes are not kept (the fetch failed when the row was
/// written, or the bytes were pruned since) is asked for as the page
/// is read, as a read of the detail itself would ask.
#[tokio::test]
async fn a_stored_detail_s_signed_artwork_is_asked_for_as_the_page_is_read() {
    let images = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![0u8; 8]))
        .mount(&images)
        .await;
    let signed = format!(
        "{}/tv-detail-cover.png?X-Amz-Signature=deadbeef",
        images.uri()
    );
    let mut tv_cover = cover(TV);
    tv_cover["original"] = json!(signed);
    // The listings carry no signed link: what is asked for below comes
    // from the stored detail alone.
    let kitsu = kitsu(&poster(TV), &cover(TV)).await;
    let td = tempfile::tempdir().expect("td");
    let state = state(&td, &kitsu);
    seed_sc(&state);
    seed_detail(
        &state,
        TV,
        "2012-10-06",
        &json!({ "cover_image": tv_cover, "poster_image": poster(TV) }),
    );
    assert!(crate::meta::images::read_cached(&state.image_cache_dir, &signed).is_none());

    let page = page(state, SC).await;
    assert_eq!(page["hero"]["cover_image"]["original"], json!(signed));
    // The fetch is spawned: poll for it; the deadline only bounds a
    // failure.
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
    while fetched(&images).await.is_empty() && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert_eq!(
        fetched(&images).await,
        vec!["/tv-detail-cover.png".to_string()]
    );
}
