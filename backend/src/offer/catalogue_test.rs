//! The catalogue's reads for the video sources happen in the video
//! sources' mode and in no other.

use std::sync::Mutex;

use serde_json::json;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::*;
use crate::offer::testing::state_switched;
use crate::sources::{Filing, RequestClass, SiteAccess, SourceError, SourceId};

const CX: Cx = Cx {
    class: RequestClass::CardCheck,
    site: SiteAccess::Open,
};

/// A source asked by tracker number that holds everything, and
/// counts what it was asked.
struct Site(Mutex<u32>);

#[async_trait::async_trait]
impl Witness for Site {
    fn id(&self) -> SourceId {
        crate::sources::registry::ORDER[0]
    }

    async fn holds(&self, _cx: &Cx, _entry: u32, _episode: u32) -> Result<bool, SourceError> {
        *self.0.lock().expect("asked") += 1;
        Ok(true)
    }
}

/// Kitsu answering for one show, entry 1, alone on MyAnimeList's
/// entry 1, with its first page of episodes: every read the
/// catalogue would make of it succeeds. The entry has a cover and a
/// MyAnimeList number of Kitsu's own, and each case keeps AniList's
/// answer of who records that number ([`seed_anilist`]), so nothing
/// about it is asked of AniList. Each case hands the read a stub for
/// AniList's address all the same and counts what reaches it.
async fn kitsu() -> MockServer {
    let server = MockServer::start().await;
    let entry = json!({
        "data": { "id": "1", "type": "anime", "attributes": {
            "canonicalTitle": "Show 1", "titles": { "en_jp": "Show 1" }, "abbreviatedTitles": [],
            "slug": "show-1", "synopsis": "", "startDate": "1998-04-03", "endDate": "1999-04-24",
            "episodeCount": 26, "subtype": "TV", "status": "finished",
            "posterImage": { "large": "https://media.kitsu.app/p.jpg" },
            "coverImage": { "large": "https://media.kitsu.app/c.jpg" } }},
        "included": [{ "id": "m1", "type": "mappings",
            "attributes": { "externalSite": "myanimelist/anime", "externalId": "1" } }]
    });
    Mock::given(method("GET"))
        .and(path("/anime/1"))
        .respond_with(ResponseTemplate::new(200).set_body_string(entry.to_string()))
        .mount(&server)
        .await;
    let mapped = json!({
        "data": [{ "id": "m1", "type": "mappings",
                   "relationships": { "item": { "data": { "type": "anime", "id": "1" } } } }],
        "included": [{ "id": "1", "type": "anime", "attributes": {
            "canonicalTitle": "Show 1", "titles": {}, "abbreviatedTitles": [],
            "episodeCount": 26, "startDate": "1998-04-03", "endDate": "1999-04-24",
            "subtype": "TV" } }],
        "meta": { "count": 1 }
    });
    let page = json!({ "data": [{ "id": "e1", "type": "episodes", "attributes": {
        "canonicalTitle": null, "seasonNumber": 1, "number": 1, "relativeNumber": 1,
        "length": 24, "synopsis": null, "airdate": "1998-04-03",
        "thumbnail": { "original": "https://media.kitsu.app/still.jpg" } } }] });
    Mock::given(method("GET"))
        .and(path("/anime/1/episodes"))
        .respond_with(ResponseTemplate::new(200).set_body_string(page.to_string()))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/mappings"))
        .respond_with(ResponseTemplate::new(200).set_body_string(mapped.to_string()))
        .mount(&server)
        .await;
    server
}

/// The AniList media recording MyAnimeList entry 1: none, kept, so
/// that the read asks AniList nothing.
const NO_MEDIA: (&str, &str) = ("1", "");

fn seed_anilist(state: &AppState) {
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!(
            "{}{}",
            crate::cache::families::ANILIST_MEDIA_RECORDING_MAL,
            NO_MEDIA.0
        ),
        NO_MEDIA.1,
        3600,
    )
    .expect("seed AniList's media for the entry");
}

/// Every row the cache holds, expired or not.
fn rows(state: &AppState) -> Vec<String> {
    crate::cache::meta_cache_entries_prefix(&state.cache_pool, "")
        .expect("rows")
        .into_iter()
        .map(|(key, _)| key)
        .collect()
}

/// How many rows the cache holds in each of the video sources' own
/// families: filings, and counts of rows Kitsu served on a page.
fn own_rows(state: &AppState) -> (usize, usize) {
    use crate::cache::families::{FOUNDATION_EPISODE_PAGE, FOUNDATION_FILING};
    let held = |family| {
        crate::cache::meta_cache_entries_prefix(&state.cache_pool, family)
            .expect("rows")
            .len()
    };
    (held(FOUNDATION_FILING), held(FOUNDATION_EPISODE_PAGE))
}

/// How many requests reached `anilist`.
async fn asked(anilist: &MockServer) -> usize {
    anilist.received_requests().await.expect("requests").len()
}

fn ask() -> Ask<'static> {
    Ask {
        kitsu_id: "1",
        title: "Show 1",
        aliases: &[],
        episode: Some(1),
    }
}

#[tokio::test]
async fn with_the_switch_off_nothing_is_asked_read_or_kept() {
    let kitsu = kitsu().await;
    let state = state_switched(&kitsu.uri(), false);
    seed_anilist(&state);
    let before = rows(&state);
    let site = Site(Mutex::new(0));
    let anilist = MockServer::start().await;
    let show = show_asking(&state, &ask(), &CX, &[&site], Some(&anilist.uri())).await;
    assert_eq!(show, None);
    assert_eq!(asked(&anilist).await, 0);
    // Kitsu would have answered every read. None was made.
    assert_eq!(kitsu.received_requests().await.expect("requests").len(), 0);
    assert_eq!(*site.0.lock().expect("asked"), 0);
    // No row of either of the video sources' own families, and no
    // other row either: the cache is as it was.
    assert_eq!(rows(&state), before);
    assert_eq!(own_rows(&state), (0, 0));
}

#[tokio::test]
async fn with_the_switch_on_the_show_is_read_and_its_rows_kept() {
    // The same show, the same Kitsu, the same cache: only the switch
    // differs, so the case above is not passing about nothing.
    let kitsu = kitsu().await;
    let state = state_switched(&kitsu.uri(), true);
    seed_anilist(&state);
    let site = Site(Mutex::new(0));
    let anilist = MockServer::start().await;
    let show = show_asking(&state, &ask(), &CX, &[&site], Some(&anilist.uri()))
        .await
        .expect("the video sources' mode reads the show");
    assert_eq!(asked(&anilist).await, 0);
    assert_eq!(show.query.mal_id, Some(1));
    assert_eq!(show.query.filing, Filing::Alone);
    assert_eq!(
        show.query.length_minutes(1),
        std::num::NonZeroU32::new(24),
        "the page of the episode asked for was read"
    );
    assert!(!kitsu
        .received_requests()
        .await
        .expect("requests")
        .is_empty());
    // The filing, and the count of rows Kitsu served on the page
    // of episodes the read fetched.
    assert_eq!(own_rows(&state), (1, 1));
}
