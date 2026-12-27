//! The search page's cards and the show page say the same of a show:
//! both go by one verdict. Seeded with the rows a viewer's app kept
//! for Pokemon Black and White 2: Introduction Movie (Kitsu 7083,
//! MyAnimeList 14123, one episode), whose show page drew it as one
//! that cannot be played while its search card stood undimmed.
//!
//! What the rows say: both sources asked by number kept that they do
//! not carry it; the source with a list of its own lists it, and its
//! rows for the one episode both embed the second of those sources'
//! page for it by number; each source noted the episode not there, two
//! days before; and the listing source's kept row says the show is
//! there. Every row stands at the age it had when the viewer opened the
//! show page, so the case reads as that day did whenever it runs.

use std::sync::Arc;

use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::by_number_tests::seated_with;
use super::tests::answered;
use crate::api::test_router;
use crate::app::AppState;
use crate::scraper::table_provider::TableProvider;
use crate::sources::facts::now;
use crate::sources::registry::memory::testing::page_on;

/// When the viewer opened the show page: the last row's write.
const OPENED: u64 = 1_798_084_895;

/// The show page's question, as the page asks it.
const PAGE: &str = r#"{"title":"Pokemon Black and White 2: Introduction Movie","mode":"sub","kitsu_id":"7083","episode_count":1,"subtype":"ONA","year":2012,"status":"finished"}"#;

/// The search page's batch read of its cards.
const BATCH: &str = r#"{"kitsu_ids":["7083"],"mode":"sub"}"#;

/// The rows, as `(key, body, written, lifetime)`; a `{t:N}` in a body
/// is the time `N`, moved with the rest. The sources are named by
/// their place ([`named`]): `{first}` and `{second}` asked by number,
/// `{listing}` the one with a list of its own, and `{page}` the second
/// one's own host. `{availability}` is the verdicts' family at the
/// version this build reads: the viewer's build kept the listing
/// source's row at v25, a version the picker has since moved past, and
/// the case is about what the two surfaces make of the rows, not about
/// which picker wrote them. `{memory}` and `{memory_rows}` are the
/// listing source's memory, at the versions this build reads, for the
/// same reason.
const ROWS: &[(&str, &str, u64, u64)] = &[
    (
        "kitsu:external-ids:v3:k7083",
        r#"{"mal":14123,"anilist":14123,"cover":false}"#,
        1_797_947_335,
        2_592_000,
    ),
    (
        "anilist:media-ids-recording-mal:v1:14123",
        "14123",
        1_797_947_336,
        2_592_000,
    ),
    (
        "foundation:filing:v1:7083:m14123",
        r#""Alone""#,
        1_797_947_336,
        2_592_000,
    ),
    (
        "source-carried:v1:{first}:sub:m14123:7083",
        r#"{"carried":false,"at":{t:1797947336},"lasts":604800}"#,
        1_797_947_336,
        604_800,
    ),
    (
        "source-note:v1:{first}:sub:m14123e1:7083",
        r#"{"not_there_at":{t:1797947336}}"#,
        1_797_947_336,
        2_592_000,
    ),
    (
        "source-carried:v1:{second}:sub:m14123:7083",
        r#"{"carried":false,"at":{t:1797947338},"lasts":604800}"#,
        1_797_947_338,
        604_800,
    ),
    (
        "source-note:v1:{second}:sub:m14123e1:7083",
        r#"{"not_there_at":{t:1797947338}}"#,
        1_797_947_338,
        2_592_000,
    ),
    (
        "{availability}7083:sub",
        r#"{"available":true,"episode_count":1,"extra_episodes":[],"episode_count_approximate":false,"provider":"{listing}"}"#,
        1_797_947_343,
        2_592_000,
    ),
    (
        "anilist:media-id-for-mal:v1:14123",
        "14123",
        1_797_947_645,
        2_592_000,
    ),
    (
        "{memory_rows}{listing}:7083|{listing}:pokemon-black-and-white-2-introduction-movie-5361|1",
        r#"{"slot":1,"rows":[{"mode":"sub","name":"HD-1","embed_url":"{page}stream/mal/14123/1/sub"},{"mode":"sub","name":"ZokoStream","embed_url":"{page}stream/mal/14123/1/sub?s=backup"}]}"#,
        1_797_947_660,
        i64::MAX as u64,
    ),
    (
        "{memory}{listing}:7083",
        r#"{"copies":[{"label":null,"key":"{listing}:pokemon-black-and-white-2-introduction-movie-5361","title":"Pokémon Black and White 2: Introduction Movie","listed":[[1,"1"]],"offset":0,"unread_past":null,"extras":[]}],"alignment":"Plain","formers":[],"gone":[],"heard":{"run":1788228012514363195,"start":227,"at":228}}"#,
        1_797_947_660,
        i64::MAX as u64,
    ),
    (
        "kitsu:v5:anime:7083",
        r#"{"id":"7083","canonical_title":"Pokemon Black and White 2: Introduction Movie","titles":{"en_jp":"Pokemon Black and White 2: Introduction Movie","ja_jp":"ポケットモンスターブラック２・ホワイト２"},"abbreviated_titles":["Pokémon Black and White 2: Introduction Movie","Pocket Monsters Black and White 2: Introduction Movie"],"slug":"pokemon-black-and-white-2-introduction-movie","synopsis":"Promotional short for Pokemon Black and White 2.","start_date":"2012-05-16","end_date":"2012-05-16","episode_count":1,"average_rating":72.66,"subtype":"ONA","status":"finished","age_rating":"PG","popularity_rank":4607,"poster_image":{"tiny":"https://media.kitsu.app/anime/poster_images/7083/tiny.jpg","small":"https://media.kitsu.app/anime/poster_images/7083/small.jpg","medium":"https://media.kitsu.app/anime/poster_images/7083/medium.jpg","large":"https://media.kitsu.app/anime/poster_images/7083/large.jpg","original":"https://media.kitsu.app/anime/poster_images/7083/original.jpg"},"cover_image":null}"#,
        1_797_947_660,
        604_800,
    ),
    (
        "source-note:v1:{listing}:sub:e1:7083",
        r#"{"not_there_at":{t:1797947647}}"#,
        1_797_947_661,
        2_592_000,
    ),
    ("kitsu:episodes:7083:p1", "[]", 1_798_084_895, 604_800),
];

/// `body` with each `{t:N}` moved by `shift`.
fn moved(body: &str, shift: u64) -> String {
    let mut out = String::new();
    let mut rest = body;
    while let Some(at) = rest.find("{t:") {
        out.push_str(&rest[..at]);
        let tail = &rest[at + 3..];
        let end = tail.find('}').expect("a closed time");
        let time: u64 = tail[..end].parse().expect("a time");
        out.push_str(&(time + shift).to_string());
        rest = &tail[end + 1..];
    }
    out.push_str(rest);
    out
}

/// `text` with the sources' places and the verdicts' family named
/// ([`ROWS`]).
fn named(text: &str) -> String {
    use crate::sources::registry::ORDER;
    use crate::sources::Addressing;
    let by = |addressing: Addressing| {
        ORDER
            .iter()
            .filter(move |id| id.descriptor().addressing == addressing)
            .map(|id| id.label())
    };
    let numbered: Vec<&str> = by(Addressing::ByTrackerNumber).collect();
    let listing = by(Addressing::ByOwnListing)
        .next()
        .expect("a listing source");
    text.replace("{memory_rows}", crate::cache::families::SOURCE_MEMORY_ROWS)
        .replace("{memory}", crate::cache::families::SOURCE_MEMORY)
        .replace("{first}", numbered[0])
        .replace("{second}", numbered[1])
        .replace("{listing}", listing)
        .replace("{page}", &page_on(1, ""))
        .replace("{availability}", &crate::cache::families::availability())
}

/// The viewer's rows in `state`'s cache, each as old as it was when
/// the show page was opened.
fn seed(state: &AppState) {
    let shift = now() - OPENED;
    let conn = state.cache_pool.get().expect("conn");
    for (key, body, written, lifetime) in ROWS {
        conn.execute(
            "INSERT OR REPLACE INTO meta_cache(key, body, fetched_at, ttl_seconds) \
             VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![
                named(key),
                moved(&named(body), shift),
                i64::try_from(written + shift).expect("fits"),
                i64::try_from(*lifetime).expect("fits"),
            ],
        )
        .expect("seed a row");
    }
}

/// A seated state holding the viewer's rows: no site holds the show,
/// so whatever either surface says comes from what is kept.
async fn viewer() -> (MockServer, crate::scratch::Scratch<Arc<AppState>>) {
    let kitsu = MockServer::start().await;
    let (state, _, _) = seated_with(&kitsu, true, &[], &[], TableProvider::new());
    seed(&state);
    (kitsu, state)
}

/// Kitsu's answer for the film, as the show page asks for it.
async fn kitsu_answering(kitsu: &MockServer) {
    let entry = serde_json::json!({
        "data": { "id": "7083", "type": "anime", "attributes": {
            "canonicalTitle": "Pokemon Black and White 2: Introduction Movie",
            "titles": { "en_jp": "Pokemon Black and White 2: Introduction Movie" },
            "abbreviatedTitles": [], "slug": "pokemon-black-and-white-2-introduction-movie",
            "synopsis": "", "startDate": "2012-05-16", "endDate": "2012-05-16",
            "episodeCount": 1, "subtype": "ONA", "status": "finished",
            "posterImage": { "large": "https://media.kitsu.app/p.jpg" },
            "coverImage": { "large": "https://media.kitsu.app/c.jpg" } }},
        "included": [{ "id": "m7083", "type": "mappings",
            "attributes": { "externalSite": "myanimelist/anime", "externalId": "14123" } }]
    });
    Mock::given(method("GET"))
        .and(path("/anime/7083"))
        .respond_with(ResponseTemplate::new(200).set_body_string(entry.to_string()))
        .mount(kitsu)
        .await;
}

/// The verdict the search page draws a card on, read as the page reads
/// it: the batch's, and where the batch lists nothing, the card's own
/// check's. `None` when neither settles it, and the card is drawn as it
/// always is.
async fn searched(app: &axum::Router) -> Option<bool> {
    let batch = answered(app, "/api/availability/batch", BATCH).await;
    if let Some(kept) = batch["cached"]["7083"].as_bool() {
        return Some(kept);
    }
    let card = PAGE.replace(r#""status""#, r#""background":true,"status""#);
    let checked = answered(app, "/api/availability", &card).await;
    checked
        .get("unsettled")
        .is_none()
        .then(|| checked["available"].as_bool())
        .flatten()
}

/// The verdict the show page draws Play on: `false` draws the line
/// saying the show cannot be played, and no Play.
async fn paged(app: &axum::Router) -> Option<bool> {
    let page = answered(app, "/api/availability", PAGE).await;
    page.get("unsettled")
        .is_none()
        .then(|| page["available"].as_bool())
        .flatten()
}

#[tokio::test]
async fn the_search_card_and_the_show_page_agree_on_the_film() {
    let (_kitsu, state) = viewer().await;
    let app = test_router(Arc::clone(&state));
    // The batch itself says so: no card is left to its own check.
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert_eq!(batch["cached"]["7083"], false, "{batch}");
    assert_eq!(searched(&app).await, Some(false), "the search card");
    assert_eq!(paged(&app).await, Some(false), "the show page");
}

/// Kitsu's entry for the film is no longer kept, while what the sources
/// said of it is: the entry is written again only by a read of Kitsu's
/// entry (the show page's, a play's, a card's when the filing is not
/// kept), while a card's check rewrites what the sources said, and the
/// listing source's row and its rows of the film outlast both. The batch then
/// has no count to read the film by, and keeps no verdict on a yes the
/// count could overturn; the card's check, handed the count by the page,
/// says what the show page says.
#[tokio::test]
async fn they_agree_once_kitsus_entry_for_the_film_is_no_longer_kept() {
    let (kitsu, state) = viewer().await;
    crate::cache::meta_cache_delete(
        &state.cache_pool,
        &crate::commands::kitsu::anime_detail_key("7083"),
    )
    .expect("the entry dropped");
    kitsu_answering(&kitsu).await;
    let app = test_router(Arc::clone(&state));
    assert_eq!(searched(&app).await, Some(false), "the search card");
    assert_eq!(paged(&app).await, Some(false), "the show page");
}

/// A search result can carry a count Kitsu's kept entry no longer
/// gives, as a page of results kept from before a correction does. The
/// card's own check reads the film by the entry, as the batch does, so a
/// card checked one way and a card listed by the batch say the same.
#[tokio::test]
async fn the_cards_check_reads_the_film_by_kitsus_kept_entry_as_the_batch_does() {
    let (_kitsu, state) = viewer().await;
    let app = test_router(Arc::clone(&state));
    let stale = PAGE.replace(
        r#""episode_count":1,"#,
        r#""episode_count":2,"background":true,"#,
    );
    assert_ne!(stale, PAGE, "the question is the card's");
    let checked = answered(&app, "/api/availability", &stale).await;
    let batch = answered(&app, "/api/availability/batch", BATCH).await;
    assert!(checked.get("unsettled").is_none(), "a verdict: {checked}");
    assert_eq!(
        checked["available"], batch["cached"]["7083"],
        "{checked} against {batch}"
    );
    assert_eq!(batch["cached"]["7083"], false);
}

/// Kitsu's kept entry says the film has finished and gives no count, as
/// an entry Kitsu has not counted yet does. The card's check takes the
/// count the page sent; the batch has none, and keeps no verdict a count
/// could overturn, so the two still say the same.
#[tokio::test]
async fn they_agree_when_kitsus_kept_entry_gives_no_count() {
    let (_kitsu, state) = viewer().await;
    let key = crate::commands::kitsu::anime_detail_key("7083");
    let kept = crate::cache::meta_cache_get(&state.cache_pool, &key)
        .expect("read")
        .expect("the entry kept");
    let uncounted = kept.replace(r#""episode_count":1,"#, r#""episode_count":null,"#);
    assert_ne!(uncounted, kept, "the count is dropped");
    state
        .cache_pool
        .get()
        .expect("conn")
        .execute(
            "UPDATE meta_cache SET body = ?1 WHERE key = ?2",
            rusqlite::params![uncounted, key],
        )
        .expect("the entry uncounted");
    let app = test_router(Arc::clone(&state));
    assert_eq!(searched(&app).await, Some(false), "the search card");
    assert_eq!(paged(&app).await, Some(false), "the show page");
}
