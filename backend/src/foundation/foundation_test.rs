//! What the catalogue reads of a show for the video sources: its
//! MyAnimeList number, the filing of its episodes on that entry,
//! Kitsu's facts of its episodes, and how far to look.
//!
//! Kitsu is a stub server, and so is AniList: every case hands the
//! read a stub's address for it, the case for the clock included.
//! The witnesses are values in the test, standing for sources asked
//! by tracker number; they are given the registry's first two ids so
//! that no source is named here.

use std::num::NonZeroU32;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::episodes::tests::Row;
use super::*;
use crate::offer::testing::state_switched;
use crate::sources::registry::ORDER;
use crate::sources::{Numbered, RequestClass, SiteAccess, SourceError, SourceId};

/// 2026-12-07, as days since 1970-01-01.
const TODAY: i64 = 20_794;

const CX: Cx = Cx {
    class: RequestClass::ShowPage,
    site: SiteAccess::Open,
};

/// A source asked by tracker number, as a witness: the episodes of
/// the entry it holds, and whether it answers at all.
struct Site {
    id: SourceId,
    held: Vec<u32>,
    answer: fn() -> Option<SourceError>,
    asked: Mutex<Vec<(u32, u32)>>,
}

impl Site {
    /// The witness in place `place` of the order, holding `held`.
    fn holding(place: usize, held: &[u32]) -> Self {
        Self {
            id: ORDER[place],
            held: held.to_vec(),
            answer: || None,
            asked: Mutex::new(Vec::new()),
        }
    }

    /// The witness in place `place`, failing every ask as `answer`
    /// says.
    fn failing(place: usize, answer: fn() -> Option<SourceError>) -> Self {
        Self {
            answer,
            ..Self::holding(place, &[])
        }
    }

    fn asked(&self) -> Vec<(u32, u32)> {
        self.asked.lock().expect("asked").clone()
    }
}

#[async_trait::async_trait]
impl Witness for Site {
    fn id(&self) -> SourceId {
        self.id
    }

    async fn holds(&self, _cx: &Cx, entry: u32, episode: u32) -> Result<bool, SourceError> {
        self.asked.lock().expect("asked").push((entry, episode));
        match (self.answer)() {
            Some(error) => Err(error),
            None => Ok(self.held.contains(&episode)),
        }
    }
}

/// A witness whose answer about an entry's third episode is lost.
struct Half(Site);

#[async_trait::async_trait]
impl Witness for Half {
    fn id(&self) -> SourceId {
        self.0.id
    }

    async fn holds(&self, cx: &Cx, entry: u32, episode: u32) -> Result<bool, SourceError> {
        if episode == 3 {
            return Err(SourceError::Inconclusive);
        }
        self.0.holds(cx, entry, episode).await
    }
}

fn silent() -> Option<SourceError> {
    Some(SourceError::Unreachable(crate::error::AniError::Network))
}

/// Kitsu's entry `id`, as its detail and its mappings read it.
fn anime(id: &str, count: Option<u32>, start: &str, mal: Option<u32>, status: &str) -> String {
    let included: Vec<_> = mal
        .map(|m| {
            json!({ "id": format!("m{id}"), "type": "mappings",
                    "attributes": { "externalSite": "myanimelist/anime", "externalId": m.to_string() } })
        })
        .into_iter()
        .collect();
    json!({
        "data": { "id": id, "type": "anime", "attributes": {
            "canonicalTitle": format!("Show {id}"), "titles": { "en_jp": format!("Show {id}") },
            "abbreviatedTitles": [], "slug": format!("show-{id}"), "synopsis": "",
            "startDate": start, "endDate": start, "episodeCount": count, "subtype": "TV",
            "status": status,
            "posterImage": { "large": "https://media.kitsu.app/p.jpg" },
            "coverImage": { "large": "https://media.kitsu.app/c.jpg" }
        }},
        "included": included
    })
    .to_string()
}

/// Kitsu's entry `body` with no cover image, as Kitsu lists a show
/// nobody has uploaded one for.
fn without_cover(body: &str) -> String {
    let mut entry: serde_json::Value = serde_json::from_str(body).expect("an entry");
    entry["data"]["attributes"]["coverImage"] = serde_json::Value::Null;
    entry.to_string()
}

async fn kitsu_entry(server: &MockServer, id: &str, body: String) {
    Mock::given(method("GET"))
        .and(path(format!("/anime/{id}")))
        .respond_with(ResponseTemplate::new(200).set_body_string(body))
        .mount(server)
        .await;
}

/// Kitsu's mappings page for external id `external`: `body`.
async fn kitsu_mapped(server: &MockServer, external: u32, body: String) {
    Mock::given(method("GET"))
        .and(path("/mappings"))
        .and(query_param("filter[externalId]", external.to_string()))
        .respond_with(ResponseTemplate::new(200).set_body_string(body))
        .mount(server)
        .await;
}

/// The mappings page listing `entries`, each `(kitsu id, count,
/// start)`, which Kitsu counts as `counted` mappings.
fn mapped_of(entries: &[(&str, u32, &str)], counted: usize) -> String {
    let data: Vec<_> = entries
        .iter()
        .map(|(id, _, _)| {
            json!({ "id": format!("m{id}"), "type": "mappings",
                    "relationships": { "item": { "data": { "type": "anime", "id": id } } } })
        })
        .collect();
    let included: Vec<_> = entries
        .iter()
        .map(|(id, count, start)| {
            json!({ "id": id, "type": "anime", "attributes": {
                "canonicalTitle": format!("Show {id}"), "titles": {}, "abbreviatedTitles": [],
                "episodeCount": count, "startDate": start, "endDate": start, "subtype": "special" } })
        })
        .collect();
    json!({ "data": data, "included": included, "meta": { "count": counted } }).to_string()
}

fn mapped(entries: &[(&str, u32, &str)]) -> String {
    mapped_of(entries, entries.len())
}

/// The AniList media recording MyAnimeList entry `mal`, kept so that
/// the ownership read asks AniList nothing.
fn anilist_records(state: &AppState, mal: u32, media: &[u32]) {
    let body: Vec<String> = media.iter().map(u32::to_string).collect();
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!(
            "{}{mal}",
            crate::cache::families::ANILIST_MEDIA_RECORDING_MAL
        ),
        &body.join(","),
        3600,
    )
    .expect("seed AniList's media for the entry");
}

/// AniList's aired count for `kitsu_id`, as the show's page keeps it.
fn airing_row(state: &AppState, kitsu_id: &str, aired: u32) {
    let body = json!({ "aired": aired, "next_episode": aired + 1,
                       "next_airing_at": 4_102_444_800u64, "upcoming": [] });
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("{}{kitsu_id}", crate::cache::families::AIRING),
        &body.to_string(),
        3600,
    )
    .expect("seed the airing row");
}

/// A page of Kitsu's episodes for `kitsu_id` as the show's own page
/// keeps one: `episodes`, each `(number, minutes, air date)` and
/// each with a title, put through the parser, and no count of the
/// rows Kitsu served.
fn kept_page(
    state: &AppState,
    kitsu_id: &str,
    place: u32,
    episodes: &[(u32, Option<u32>, Option<&'static str>)],
) {
    let rows: Vec<Row> = episodes
        .iter()
        .map(|(number, minutes, airdate)| Row {
            airdate: *airdate,
            ..Row::titled(*number).minutes(*minutes)
        })
        .collect();
    let page = super::episodes::tests::kept(&rows).kept;
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!(
            "{}{kitsu_id}:p{place}",
            crate::cache::families::KITSU_EPISODES
        ),
        &serde_json::to_string(&page).expect("page"),
        3600,
    )
    .expect("seed the page");
}

/// Kitsu serving `rows` as page `place` of show `id`'s episodes.
async fn kitsu_rows(server: &MockServer, id: &str, place: u32, rows: &[Row]) {
    Mock::given(method("GET"))
        .and(path(format!("/anime/{id}/episodes")))
        .and(query_param("page[offset]", ((place - 1) * 20).to_string()))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(super::episodes::tests::body(rows)))
        .mount(server)
        .await;
}

/// The counts of rows served the catalogue has recorded, by key.
fn counts(state: &AppState) -> Vec<String> {
    crate::cache::meta_cache_entries_prefix(
        &state.cache_pool,
        crate::cache::families::FOUNDATION_EPISODE_PAGE,
    )
    .expect("rows")
    .into_iter()
    .map(|(key, _)| key)
    .collect()
}

/// The keys of the entries the catalogue has kept for itself.
fn entry_rows(state: &AppState) -> Vec<String> {
    crate::cache::meta_cache_entries_prefix(&state.cache_pool, "foundation:entry:v1:")
        .expect("rows")
        .into_iter()
        .map(|(key, _)| key)
        .collect()
}

/// Every filing row the cache holds, expired or not.
fn filing_rows(state: &AppState) -> Vec<(String, String)> {
    crate::cache::meta_cache_entries_prefix(
        &state.cache_pool,
        crate::cache::families::FOUNDATION_FILING,
    )
    .expect("rows")
}

/// The filing row's lifetime for `kitsu_id` on `mal`, in seconds.
fn kept_for(state: &AppState, kitsu_id: &str, mal: u32) -> Option<u64> {
    crate::cache::meta_cache_row(&state.cache_pool, &filing::key(kitsu_id, mal))
        .expect("row")
        .map(|row| row.ttl_seconds)
}

async fn requests(server: &MockServer) -> usize {
    server.received_requests().await.map_or(0, |r| r.len())
}

fn ask(kitsu_id: &str) -> Ask<'_> {
    Ask {
        kitsu_id,
        title: "A Show",
        aliases: &[],
        episode: None,
    }
}

/// Read `ask` with `witnesses`, AniList at `anilist`.
async fn read(
    state: &Arc<AppState>,
    ask: &Ask<'_>,
    witnesses: &[&dyn Witness],
    anilist: &MockServer,
) -> Show {
    let on = crate::offer::mode::on_in(state).await;
    let uri = anilist.uri();
    let seams = Seams {
        anilist: Some(&uri),
        today: TODAY,
    };
    show_at(state, on, ask, &CX, witnesses, &seams).await
}

/// Cowboy Bebop: Kitsu's entry 1, alone on MyAnimeList's entry 1.
async fn bebop(kitsu: &MockServer) {
    kitsu_entry(
        kitsu,
        "1",
        anime("1", Some(26), "1998-04-03", Some(1), "finished"),
    )
    .await;
    kitsu_mapped(kitsu, 1, mapped(&[("1", 26, "1998-04-03")])).await;
}

/// Attack on Titan's Final Chapters: Kitsu's two one-episode entries,
/// both mapped to MyAnimeList's two-episode entry 51535.
async fn final_chapters(kitsu: &MockServer) {
    kitsu_entry(
        kitsu,
        "46038",
        anime("46038", Some(1), "2023-03-03", Some(51535), "finished"),
    )
    .await;
    kitsu_entry(
        kitsu,
        "47132",
        anime("47132", Some(1), "2023-11-04", Some(51535), "finished"),
    )
    .await;
    kitsu_mapped(
        kitsu,
        51535,
        mapped(&[("46038", 1, "2023-03-03"), ("47132", 1, "2023-11-04")]),
    )
    .await;
}

#[tokio::test]
async fn a_show_alone_on_its_entry_is_filed_number_for_number_and_no_site_is_asked() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    bebop(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    let site = Site::holding(0, &[]);
    let show = read(&s, &ask("1"), &[&site], &anilist).await;
    assert_eq!(show.query.mal_id, Some(1));
    assert_eq!(show.query.filing, Filing::Alone);
    assert_eq!(show.query.episode_count, Some(26));
    assert_eq!(
        show.query.numbered(26),
        Numbered::At {
            entry: 1,
            episode: 26
        }
    );
    // The caller's names for the show are handed on as they came.
    assert_eq!(show.query.kitsu_id, "1");
    assert_eq!(show.query.title, "A Show");
    // Whether a site carries the show's last episode is not asked
    // here: how far a source goes is the source's to find.
    assert_eq!(site.asked(), []);
    assert_eq!(requests(&anilist).await, 0);
    // Settled, so kept as long as a settled episode map.
    assert_eq!(
        kept_for(&s, "1", 1),
        Some(crate::cache::ttl::TRACKER_MAP_TTL.as_secs())
    );
}

#[tokio::test]
async fn the_show_is_handed_on_with_the_year_it_began_and_kitsus_kind_of_show() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    bebop(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    let show = read(&s, &ask("1"), &[], &anilist).await;
    // What a source with a list of its own tells shows of one name
    // apart by: read from Kitsu's entry, for every source alike.
    assert_eq!(show.query.year, Some(1998));
    assert_eq!(show.query.subtype.as_deref(), Some("TV"));
    // A show nothing was read of says neither.
    let unread = Show::unread(&ask("1"));
    assert_eq!(unread.query.year, None);
    assert_eq!(unread.query.subtype, None);
}

#[tokio::test]
async fn the_show_is_handed_on_with_kitsus_word_on_whether_it_is_airing() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    bebop(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    let show = read(&s, &ask("1"), &[], &anilist).await;
    // What a source with a list of its own sets the life of its
    // kept answer by, as Kitsu writes it.
    assert_eq!(show.query.status.as_deref(), Some("finished"));
    assert_eq!(Show::unread(&ask("1")).query.status, None);
}

#[tokio::test]
async fn a_show_kitsu_has_no_cover_for_is_read_without_asking_anilist_for_a_banner() {
    // The show's own page fills a cover Kitsu lacks from AniList's
    // banner, and keeps the entry with the answer. The catalogue
    // shows no banner, so it does not ask for one: a play is not held
    // up on AniList for a picture it does not draw.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "1",
        without_cover(&anime("1", Some(26), "1998-04-03", Some(1), "finished")),
    )
    .await;
    kitsu_mapped(&kitsu, 1, mapped(&[("1", 26, "1998-04-03")])).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    let show = read(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(show.query.mal_id, Some(1));
    assert_eq!(show.query.filing, Filing::Alone);
    assert_eq!(show.ceiling, Ceiling::Count(26));
    assert_eq!(
        requests(&anilist).await,
        0,
        "AniList was asked for a banner"
    );
    // The entry is not kept as the page's row either. That row is the
    // page's, kept with the banner the page asks for, and one kept
    // here would show the page a show with no banner until it expired.
    let row = crate::cache::meta_cache_get(
        &s.cache_pool,
        &crate::commands::kitsu::anime_detail_key("1"),
    )
    .expect("the cache");
    assert_eq!(row, None);
}

#[tokio::test]
async fn a_show_with_no_cover_that_was_never_opened_is_asked_of_kitsu_once() {
    // Its entry cannot be kept as the page's row, which waits for
    // the banner the page asks for. A playable check reads the
    // catalogue for every show it is asked about, opened or not, so
    // the entry is kept in a row of the catalogue's own and the
    // second read asks Kitsu nothing.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "1",
        without_cover(&anime("1", Some(26), "1998-04-03", Some(1), "finished")),
    )
    .await;
    kitsu_mapped(&kitsu, 1, mapped(&[("1", 26, "1998-04-03")])).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    let first = read(&s, &ask("1"), &[], &anilist).await;
    let asked = requests(&kitsu).await;
    let second = read(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(second, first);
    assert_eq!(second.ceiling, Ceiling::Count(26));
    assert_eq!(second.query.year, Some(1998));
    assert_eq!(requests(&kitsu).await, asked, "Kitsu was asked again");
    assert_eq!(requests(&anilist).await, 0);
    assert_eq!(entry_rows(&s), ["foundation:entry:v1:1"]);

    // The page's row is still the page's to keep: its own read asks
    // AniList for the banner, and is not served the catalogue's row.
    let page_row = crate::commands::kitsu::anime_detail_key("1");
    assert_eq!(
        crate::cache::meta_cache_get(&s.cache_pool, &page_row).expect("the cache"),
        None
    );
}

#[tokio::test]
async fn the_catalogues_own_copy_of_an_entry_is_kept_for_a_day() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "1",
        without_cover(&anime("1", Some(26), "1998-04-03", Some(1), "finished")),
    )
    .await;
    kitsu_mapped(&kitsu, 1, mapped(&[("1", 26, "1998-04-03")])).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    read(&s, &ask("1"), &[], &anilist).await;
    let copy = crate::cache::meta_cache_row(&s.cache_pool, &crate::foundation::entry_copy_key("1"))
        .expect("the cache")
        .expect("the copy");
    assert_eq!(copy.ttl_seconds, 24 * 60 * 60);
}

#[tokio::test]
async fn an_entry_the_page_keeps_is_not_kept_twice() {
    // With a cover there is nothing to wait on AniList for, the
    // entry is kept as the page's row, and the catalogue keeps no
    // copy of it.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    bebop(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    read(&s, &ask("1"), &[], &anilist).await;
    let asked = requests(&kitsu).await;
    read(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(requests(&kitsu).await, asked);
    assert_eq!(entry_rows(&s), Vec::<String>::new());
}

#[tokio::test]
async fn the_pages_row_is_read_before_the_catalogues_own() {
    // Once the page has kept the entry with AniList's answer, that
    // row is the fresher reading, and the catalogue's copy is passed
    // by.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "1",
        without_cover(&anime("1", Some(26), "1998-04-03", Some(1), "finished")),
    )
    .await;
    kitsu_mapped(&kitsu, 1, mapped(&[("1", 26, "1998-04-03")])).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    read(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(entry_rows(&s).len(), 1);
    // The page's row, saying Kitsu now counts 27.
    let page = crate::meta::kitsu::KitsuAnimeRef {
        episode_count: Some(27),
        ..crate::commands::kitsu::kitsu_anime_entry(&s, "1", None)
            .await
            .expect("the entry")
    };
    crate::cache::meta_cache_put(
        &s.cache_pool,
        &crate::commands::kitsu::anime_detail_key("1"),
        &serde_json::to_string(&page).expect("a row"),
        3600,
    )
    .expect("kept");
    let show = read(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(show.query.episode_count, Some(27));
}

#[tokio::test]
async fn an_entry_with_a_cover_is_kept_as_the_row_the_shows_page_reads() {
    // Nothing is left to ask AniList for, so what was read is the
    // row the page would keep, and the page's next read is served by
    // it.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    bebop(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    read(&s, &ask("1"), &[], &anilist).await;
    let before = (requests(&kitsu).await, requests(&anilist).await);
    let uri = anilist.uri();
    let detail = crate::commands::kitsu::kitsu_anime_detail_with_anilist_base(&s, "1", Some(&uri))
        .await
        .expect("the page's read");
    assert_eq!(detail.episode_count, Some(26));
    assert_eq!(
        requests(&kitsu).await,
        before.0,
        "the page asked Kitsu again"
    );
    assert_eq!(requests(&anilist).await, before.1, "the page asked AniList");
}

#[tokio::test]
async fn a_kept_filing_is_served_without_reading_the_entrys_owners_again() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    bebop(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    let first = read(&s, &ask("1"), &[], &anilist).await;
    let before = requests(&kitsu).await;
    let again = read(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(again, first);
    assert_eq!(requests(&kitsu).await, before, "every read is kept");
}

#[tokio::test]
async fn a_show_with_no_myanimelist_number_is_an_answer_not_an_error() {
    // Kitsu maps nothing and names no AniList entry.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "5",
        anime("5", Some(1), "2001-01-01", None, "finished"),
    )
    .await;
    let s = state_switched(&kitsu.uri(), true);
    let site = Site::holding(0, &[1]);
    let show = read(&s, &ask("5"), &[&site], &anilist).await;
    assert_eq!(show.query.mal_id, None);
    assert_eq!(show.query.filing, Filing::NoEntry);
    assert_eq!(show.query.numbered(1), Numbered::Nowhere);
    // The rest of the show is still read.
    assert_eq!(show.query.episode_count, Some(1));
    assert_eq!(show.ceiling, Ceiling::Count(1));
    assert_eq!(site.asked(), []);
    assert_eq!(filing_rows(&s), [], "there is no entry to keep a filing on");
}

#[tokio::test]
async fn a_number_only_anilist_records_is_read_where_kitsu_gives_none() {
    // Kitsu maps the show to AniList's media 146984 alone, and
    // AniList records MyAnimeList's 51535 for it.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    let entry = json!({
        "data": { "id": "46038", "type": "anime", "attributes": {
            "canonicalTitle": "Part 1", "titles": { "en_jp": "Part 1" }, "abbreviatedTitles": [],
            "slug": "show-46038", "synopsis": "", "startDate": "2023-03-03", "endDate": "2023-03-03",
            "episodeCount": 1, "subtype": "TV", "status": "finished" }},
        "included": [{ "id": "a46038", "type": "mappings",
            "attributes": { "externalSite": "anilist/anime", "externalId": "146984" } }]
    })
    .to_string();
    kitsu_entry(&kitsu, "46038", entry).await;
    kitsu_mapped(&kitsu, 51535, mapped(&[])).await;
    kitsu_mapped(&kitsu, 146_984, mapped(&[("46038", 1, "2023-03-03")])).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[146_984]);
    crate::cache::meta_cache_put(
        &s.cache_pool,
        &format!("{}146984", crate::cache::families::ANILIST_MAL_FOR_MEDIA),
        "51535",
        3600,
    )
    .expect("seed AniList's idMal");
    let show = read(&s, &ask("46038"), &[], &anilist).await;
    assert_eq!(show.query.mal_id, Some(51535));
    assert_eq!(show.query.filing, Filing::Alone);
}

#[tokio::test]
async fn kitsu_not_answering_reads_nothing_and_keeps_nothing() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(500))
        .mount(&kitsu)
        .await;
    let s = state_switched(&kitsu.uri(), true);
    let show = read(&s, &ask("9"), &[], &anilist).await;
    assert_eq!(show, Show::unread(&ask("9")));
    // Unread, which is not "no number": a source answers that it
    // does not know, not that it does not carry the show.
    assert_eq!(show.query.numbered(1), Numbered::Unread);
    assert_eq!(filing_rows(&s), []);
}

#[tokio::test]
async fn a_later_part_sharing_its_entry_is_filed_after_the_part_before_it() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    // The entry has exactly two episodes: the site holds the second
    // and not a third.
    let site = Site::holding(0, &[1, 2]);
    let part2 = read(&s, &ask("47132"), &[&site], &anilist).await;
    assert_eq!(part2.query.mal_id, Some(51535));
    assert_eq!(part2.query.filing, Filing::Shared { lead: 1, count: 1 });
    assert_eq!(
        part2.query.numbered(1),
        Numbered::At {
            entry: 51535,
            episode: 2
        }
    );
    assert_eq!(site.asked(), [(51535, 2), (51535, 3)]);
    // Kept: reading the show again asks no site.
    let again = read(&s, &ask("47132"), &[&site], &anilist).await;
    assert_eq!(again.query.filing, Filing::Shared { lead: 1, count: 1 });
    assert_eq!(site.asked().len(), 2);
    // Part 1 is the entry's first episode.
    let part1 = read(&s, &ask("46038"), &[&site], &anilist).await;
    assert_eq!(part1.query.filing, Filing::Shared { lead: 0, count: 1 });
    assert_eq!(
        part1.query.numbered(1),
        Numbered::At {
            entry: 51535,
            episode: 1
        }
    );
    assert_eq!(part1.query.numbered(2), Numbered::NoSuchEpisode);
}

#[tokio::test]
async fn the_row_records_which_source_gave_the_entrys_total() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    // The first does not hold the entry that far, which says nothing
    // of its total. The second holds exactly two.
    let first = Site::holding(0, &[1]);
    let second = Site::holding(1, &[1, 2]);
    let show = read(&s, &ask("47132"), &[&first, &second], &anilist).await;
    assert_eq!(show.query.filing, Filing::Shared { lead: 1, count: 1 });
    assert_eq!(first.asked(), [(51535, 2)]);
    assert_eq!(second.asked(), [(51535, 2), (51535, 3)]);
    let rows = filing_rows(&s);
    let [(key, body)] = rows.as_slice() else {
        panic!("one row, got {rows:?}");
    };
    assert_eq!(key, &filing::key("47132", 51535));
    let kept: serde_json::Value = serde_json::from_str(body).expect("row");
    assert_eq!(
        kept,
        json!({ "Shared": {
            "lead": 1,
            "count": 1,
            "total": 2,
            "witness": ORDER[1].label(),
            "parts": ["46038"],
        } })
    );
    assert_eq!(
        kept_for(&s, "47132", 51535),
        Some(crate::cache::ttl::TRACKER_MAP_TTL.as_secs())
    );
}

#[tokio::test]
async fn a_first_source_that_did_not_answer_does_not_stop_the_second_settling_it() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    let first = Site::failing(0, silent);
    let second = Site::holding(1, &[1, 2]);
    let show = read(&s, &ask("47132"), &[&first, &second], &anilist).await;
    assert_eq!(show.query.filing, Filing::Shared { lead: 1, count: 1 });
}

#[tokio::test]
async fn a_source_that_answers_it_does_not_carry_the_entry_is_read_as_not_holding_it() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    // Every source answered, and none holds the entry as far as the
    // parts sum to: nothing confirms the total.
    let first = Site::failing(0, || Some(SourceError::NotCarried));
    let second = Site::failing(1, || Some(SourceError::NoSuchEpisode));
    let show = read(&s, &ask("47132"), &[&first, &second], &anilist).await;
    assert_eq!(show.query.filing, Filing::Unexplained);
    assert_eq!(show.query.numbered(1), Numbered::Nowhere);
    // Asked again in a day: a site may carry it by then.
    assert_eq!(
        kept_for(&s, "47132", 51535),
        Some(crate::cache::ttl::TRACKER_MAP_UNSETTLED_TTL.as_secs())
    );
}

#[tokio::test]
async fn parts_that_do_not_sum_to_the_entrys_total_are_not_explained() {
    // The site holds a third episode the two parts do not account for.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    let first = Site::holding(0, &[1, 2, 3]);
    let second = Site::holding(1, &[1, 2]);
    let show = read(&s, &ask("47132"), &[&first, &second], &anilist).await;
    assert_eq!(show.query.mal_id, Some(51535));
    assert_eq!(show.query.filing, Filing::Unexplained);
    // The first source that holds the entry that far settles it.
    assert_eq!(second.asked(), []);
    assert_eq!(
        kept_for(&s, "47132", 51535),
        Some(crate::cache::ttl::TRACKER_MAP_UNSETTLED_TTL.as_secs())
    );
}

#[tokio::test]
async fn sources_that_do_not_answer_leave_a_shared_entry_unread_and_keep_nothing() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    let first = Site::failing(0, silent);
    let second = Site::failing(1, || Some(SourceError::Inconclusive));
    let show = read(&s, &ask("47132"), &[&first, &second], &anilist).await;
    assert_eq!(show.query.mal_id, Some(51535));
    assert_eq!(show.query.filing, Filing::Unread);
    assert_eq!(show.query.numbered(1), Numbered::Unread);
    assert_eq!(filing_rows(&s), [], "the next read asks again");
    // One source answering that it does not hold it does not make
    // the other's silence an answer.
    let lacking = Site::holding(0, &[1]);
    let show = read(&s, &ask("47132"), &[&lacking, &second], &anilist).await;
    assert_eq!(show.query.filing, Filing::Unread);
    assert_eq!(filing_rows(&s), []);
}

#[tokio::test]
async fn a_source_silent_about_the_episode_after_the_last_settles_nothing() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    // It holds the second episode, and its answer about a third is
    // lost. The second source then settles it.
    let half = Half(Site::holding(0, &[1, 2]));
    let alone = read(&s, &ask("47132"), &[&half], &anilist).await;
    assert_eq!(alone.query.filing, Filing::Unread);
    assert_eq!(filing_rows(&s), []);
    let second = Site::holding(1, &[1, 2]);
    let both = read(&s, &ask("47132"), &[&half, &second], &anilist).await;
    assert_eq!(both.query.filing, Filing::Shared { lead: 1, count: 1 });
}

#[tokio::test]
async fn with_no_source_to_ask_a_shared_entry_is_unread() {
    // Every source asked by number is switched off or down: nothing
    // would be asked by number anyway, and nothing is kept.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    let show = read(&s, &ask("47132"), &[], &anilist).await;
    assert_eq!(show.query.filing, Filing::Unread);
    assert_eq!(filing_rows(&s), []);
}

#[tokio::test]
async fn a_part_kitsu_files_only_under_anilist_still_shares_the_entry() {
    // Part 1 carries no MyAnimeList mapping on Kitsu, only AniList's
    // media 146984, whose idMal is 51535; Part 2 maps to 51535 itself.
    // Part 2 is the entry's second episode, not its first.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    let part1 = json!({
        "data": { "id": "46038", "type": "anime", "attributes": {
            "canonicalTitle": "Part 1", "titles": { "en_jp": "Part 1" }, "abbreviatedTitles": [],
            "slug": "show-46038", "synopsis": "", "startDate": "2023-03-03", "endDate": "2023-03-03",
            "episodeCount": 1, "subtype": "TV", "status": "finished" }},
        "included": [{ "id": "a46038", "type": "mappings",
            "attributes": { "externalSite": "anilist/anime", "externalId": "146984" } }]
    })
    .to_string();
    kitsu_entry(&kitsu, "46038", part1).await;
    kitsu_entry(
        &kitsu,
        "47132",
        anime("47132", Some(1), "2023-11-04", Some(51535), "finished"),
    )
    .await;
    kitsu_mapped(&kitsu, 51535, mapped(&[("47132", 1, "2023-11-04")])).await;
    kitsu_mapped(&kitsu, 146_984, mapped(&[("46038", 1, "2023-03-03")])).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[146_984]);
    crate::cache::meta_cache_put(
        &s.cache_pool,
        &format!("{}146984", crate::cache::families::ANILIST_MAL_FOR_MEDIA),
        "51535",
        3600,
    )
    .expect("seed AniList's idMal");
    let site = Site::holding(0, &[1, 2]);
    let show = read(&s, &ask("47132"), &[&site], &anilist).await;
    assert_eq!(show.query.filing, Filing::Shared { lead: 1, count: 1 });
}

#[tokio::test]
async fn mappings_kitsu_did_not_list_whole_leave_the_filing_unexplained() {
    // Kitsu counts three entries mapped to the number and the page
    // holds one: who shares the entry is not known.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "1",
        anime("1", Some(26), "1998-04-03", Some(1), "finished"),
    )
    .await;
    kitsu_mapped(&kitsu, 1, mapped_of(&[("1", 26, "1998-04-03")], 3)).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    let site = Site::holding(0, &[26]);
    let show = read(&s, &ask("1"), &[&site], &anilist).await;
    assert_eq!(show.query.filing, Filing::Unexplained);
    assert_eq!(site.asked(), []);
    assert_eq!(
        kept_for(&s, "1", 1),
        Some(crate::cache::ttl::TRACKER_MAP_UNSETTLED_TTL.as_secs())
    );
}

#[tokio::test]
async fn anilist_not_answering_for_the_entrys_owners_leaves_the_filing_unread() {
    // Who is filed on a MyAnimeList entry includes the Kitsu entries
    // mapped to an AniList media that records it. With AniList down
    // and no kept answer that set is not known, and guessing it could
    // play another part's episode.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(500))
        .mount(&anilist)
        .await;
    bebop(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    let show = read(&s, &ask("1"), &[], &anilist).await;
    // The number is Kitsu's and stands.
    assert_eq!(show.query.mal_id, Some(1));
    assert_eq!(show.query.filing, Filing::Unread);
    assert_eq!(show.ceiling, Ceiling::Count(26));
    assert_eq!(filing_rows(&s), []);
}

#[tokio::test(start_paused = true)]
async fn a_read_that_outlasts_its_budget_is_unread_and_keeps_nothing() {
    // Kitsu accepts the request and answers nothing for half a
    // minute. The runtime's clock is paused, so the budget elapses as
    // soon as nothing else is left to run; the wall clock says the
    // read did not wait Kitsu out.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string("{}")
                .set_delay(Duration::from_secs(30)),
        )
        .mount(&kitsu)
        .await;
    let s = state_switched(&kitsu.uri(), true);
    let wall = std::time::Instant::now();
    let started = tokio::time::Instant::now();
    let show = read(&s, &ask("13"), &[], &anilist).await;
    assert!(
        wall.elapsed() < Duration::from_secs(20),
        "the read waited Kitsu out: {:?}",
        wall.elapsed()
    );
    assert!(started.elapsed() >= BUDGET, "it ends at the budget");
    assert_eq!(show, Show::unread(&ask("13")));
    assert_eq!(filing_rows(&s), []);
}

#[tokio::test]
async fn kitsus_lengths_and_air_days_are_read_from_the_pages_already_kept() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    bebop(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    kept_page(
        &s,
        "1",
        1,
        &[
            (1, Some(25), Some("1998-04-03")),
            (2, None, Some("1998-04-10")),
            (3, Some(0), None),
        ],
    );
    // Another show's pages are not this show's.
    kept_page(&s, "11", 1, &[(4, Some(99), None)]);
    let show = read(&s, &ask("1"), &[], &anilist).await;
    let numbers: Vec<u32> = show.query.episodes.iter().map(|e| e.number).collect();
    assert_eq!(numbers, [1, 2, 3]);
    assert_eq!(show.query.length_minutes(1), NonZeroU32::new(25));
    // No length from Kitsu is no length, and so is a zero.
    assert_eq!(show.query.length_minutes(2), None);
    assert_eq!(show.query.length_minutes(3), None);
    assert_eq!(show.query.facts(1).and_then(|f| f.aired_on), Some(10_319));
    // No page was asked for: the ask named no episode.
    let pages = kitsu
        .received_requests()
        .await
        .expect("requests")
        .iter()
        .filter(|r| r.url.path().ends_with("/episodes"))
        .count();
    assert_eq!(pages, 0);
}

/// Kitsu's page of episodes for show `id` at `offset`: one episode,
/// `number`, 24 minutes, with the still `still` gives it.
async fn kitsu_page_with(
    server: &MockServer,
    id: &str,
    offset: u32,
    number: u32,
    still: serde_json::Value,
) {
    let body = json!({ "data": [{ "id": format!("e{number}"), "type": "episodes", "attributes": {
        "canonicalTitle": null, "seasonNumber": 1, "number": number, "relativeNumber": number,
        "length": 24, "synopsis": null, "airdate": "1998-10-02", "thumbnail": still } }] });
    Mock::given(method("GET"))
        .and(path(format!("/anime/{id}/episodes")))
        .and(query_param("page[offset]", offset.to_string()))
        .respond_with(ResponseTemplate::new(200).set_body_string(body.to_string()))
        .mount(server)
        .await;
}

/// [`kitsu_page_with`], the episode having a still of Kitsu's own.
async fn kitsu_page(server: &MockServer, id: &str, offset: u32, number: u32) {
    let still = json!({ "original": "https://media.kitsu.app/still.jpg" });
    kitsu_page_with(server, id, offset, number, still).await;
}

#[tokio::test]
async fn a_plays_page_is_asked_of_kitsu_alone_and_no_still_is_looked_up_for_it() {
    // The show's own page fills an episode's missing still from
    // AniList. A play reads the page for a length and shows no
    // still, so it makes no such lookup. The show here has no id a
    // lookup could ask AniList by, so one would end at Kitsu's answer
    // and keep a row saying so, which is how it would show.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "5",
        anime("5", Some(1), "2001-01-01", None, "finished"),
    )
    .await;
    kitsu_page_with(&kitsu, "5", 0, 1, serde_json::Value::Null).await;
    let s = state_switched(&kitsu.uri(), true);
    let play = Ask {
        episode: Some(1),
        ..ask("5")
    };
    let show = read(&s, &play, &[], &anilist).await;
    assert_eq!(show.query.length_minutes(1), NonZeroU32::new(24));
    let looked_up = crate::cache::meta_cache_entries_prefix(
        &s.cache_pool,
        crate::cache::families::ANILIST_EPS_THUMBS,
    )
    .expect("rows");
    assert_eq!(looked_up, [], "a still was looked up for a play");
    assert_eq!(requests(&anilist).await, 0);
}

#[tokio::test]
async fn a_page_that_stalls_leaves_what_was_read_of_the_show_standing() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    bebop(&kitsu).await;
    // Kitsu accepts the request for a page of episodes and answers
    // nothing for half a minute.
    Mock::given(method("GET"))
        .and(path("/anime/1/episodes"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string("{}")
                .set_delay(Duration::from_secs(30)),
        )
        .mount(&kitsu)
        .await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    // The show is read once with no episode asked for, so its number,
    // its entry and its filing are kept.
    let kept = read(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(kept.query.filing, Filing::Alone);
    // Then a play. From here the runtime's clock is paused: nothing
    // but the page is left to wait on, so the budget elapses as soon
    // as the page is all that is pending.
    tokio::time::pause();
    let wall = std::time::Instant::now();
    let started = tokio::time::Instant::now();
    let play = Ask {
        episode: Some(26),
        ..ask("1")
    };
    let show = read(&s, &play, &[], &anilist).await;
    assert!(
        wall.elapsed() < Duration::from_secs(20),
        "the read waited Kitsu out: {:?}",
        wall.elapsed()
    );
    assert!(started.elapsed() >= BUDGET, "the page has the budget");
    assert!(
        started.elapsed() < BUDGET + Duration::from_secs(1),
        "the read outlasted its budget: {:?}",
        started.elapsed()
    );
    // What was read stands. What the page would have said is
    // missing: here, the episode's length.
    assert_eq!(show.query.mal_id, Some(1));
    assert_eq!(show.query.filing, Filing::Alone);
    assert_eq!(
        show.query.numbered(26),
        Numbered::At {
            entry: 1,
            episode: 26
        }
    );
    assert_eq!(show.ceiling, Ceiling::Count(26));
    assert_eq!(show.query.length_minutes(26), None);
}

#[tokio::test]
async fn a_play_reads_the_page_holding_its_episode_so_its_length_is_at_hand() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    bebop(&kitsu).await;
    // Episode 26 is on the second page of twenty.
    kitsu_page(&kitsu, "1", 20, 26).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    let play = Ask {
        episode: Some(26),
        ..ask("1")
    };
    let show = read(&s, &play, &[], &anilist).await;
    assert_eq!(show.query.length_minutes(26), NonZeroU32::new(24));
    // Kept as the page the show's own page reads, so the next play
    // asks Kitsu nothing.
    let before = requests(&kitsu).await;
    let again = read(&s, &play, &[], &anilist).await;
    assert_eq!(again.query.length_minutes(26), NonZeroU32::new(24));
    assert_eq!(requests(&kitsu).await, before);
}

#[tokio::test]
async fn a_page_kitsu_does_not_answer_for_leaves_the_length_absent_and_the_rest_standing() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    bebop(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    let play = Ask {
        episode: Some(26),
        ..ask("1")
    };
    let show = read(&s, &play, &[], &anilist).await;
    assert_eq!(show.query.length_minutes(26), None);
    assert_eq!(show.query.filing, Filing::Alone);
    assert_eq!(show.ceiling, Ceiling::Count(26));
}

/// A show on air: Kitsu's entry 77, no count, alone on MyAnimeList's
/// entry 770.
async fn on_air(kitsu: &MockServer) {
    kitsu_entry(
        kitsu,
        "77",
        anime("77", None, "2026-10-05", Some(770), "current"),
    )
    .await;
    kitsu_mapped(kitsu, 770, mapped(&[("77", 0, "2026-10-05")])).await;
}

#[tokio::test]
async fn a_show_on_air_is_hinted_by_kitsus_dates_before_anilists_count() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    on_air(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 770, &[]);
    airing_row(&s, "77", 9);
    // Dated a week ago, today, and a week from now.
    kept_page(
        &s,
        "77",
        1,
        &[
            (8, Some(24), Some("2026-11-30")),
            (9, Some(24), Some("2026-12-07")),
            (10, None, Some("2026-12-14")),
        ],
    );
    let show = read(&s, &ask("77"), &[], &anilist).await;
    assert_eq!(show.ceiling, Ceiling::Hint(9));
    // With a different AniList count the dates still decide.
    airing_row(&s, "77", 4);
    let show = read(&s, &ask("77"), &[], &anilist).await;
    assert_eq!(show.ceiling, Ceiling::Hint(9));
    assert_eq!(requests(&anilist).await, 0);
}

#[tokio::test]
async fn with_no_dated_episode_the_hint_is_anilists_kept_count_and_anilist_is_not_asked() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    on_air(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 770, &[]);
    airing_row(&s, "77", 9);
    kept_page(&s, "77", 1, &[(1, Some(24), None), (2, Some(24), None)]);
    let show = read(&s, &ask("77"), &[], &anilist).await;
    assert_eq!(show.ceiling, Ceiling::Hint(9));
    assert_eq!(requests(&anilist).await, 0);
}

/// Kitsu's entry `id`, counting `count`, alone on MyAnimeList's entry
/// `mal`, its kept page listing the season's episodes from `first` on:
/// `rows`, each `(minutes, air date)`, numbered from `first`.
async fn numbered_from(
    kitsu: &MockServer,
    s: &AppState,
    (id, mal, count, status): (&str, u32, u32, &str),
    first: u32,
    rows: &[(Option<u32>, Option<&'static str>)],
) {
    kitsu_entry(
        kitsu,
        id,
        anime(id, Some(count), "2026-10-05", Some(mal), status),
    )
    .await;
    kitsu_mapped(kitsu, mal, mapped(&[(id, count, "2026-10-05")])).await;
    anilist_records(s, mal, &[]);
    let episodes: Vec<_> = (first..)
        .zip(rows)
        .map(|(number, (minutes, airdate))| (number, *minutes, *airdate))
        .collect();
    kept_page(s, id, 1, &episodes);
}

/// The weekly air dates of twelve episodes, the sixth of them aired
/// today ([`TODAY`]).
const SIX_OUT: [Option<&str>; 12] = [
    Some("2026-11-02"),
    Some("2026-11-09"),
    Some("2026-11-16"),
    Some("2026-11-23"),
    Some("2026-11-30"),
    Some("2026-12-07"),
    Some("2026-12-14"),
    Some("2026-12-21"),
    Some("2026-12-28"),
    Some("2027-01-04"),
    Some("2027-01-11"),
    Some("2027-01-18"),
];

#[tokio::test]
async fn a_season_kitsu_numbers_on_is_not_hinted_by_the_numbers_of_its_dated_rows() {
    // Twelve counted, six out, and Kitsu lists them 13 to 24: its 13
    // to 18, aired, are the season's first six, not its thirteenth to
    // eighteenth. The hint is AniList's six.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    let rows: Vec<_> = SIX_OUT.iter().map(|day| (Some(24), *day)).collect();
    numbered_from(&kitsu, &s, ("78", 780, 12, "current"), 13, &rows).await;
    airing_row(&s, "78", 6);
    let show = read(&s, &ask("78"), &[], &anilist).await;
    assert_eq!(show.ceiling, Ceiling::Hint(6));
    assert!(show.query.episodes.is_empty(), "{:?}", show.query.episodes);
    assert_eq!(requests(&anilist).await, 0);
}

#[tokio::test]
async fn the_same_season_listed_from_one_is_hinted_by_its_dated_rows() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    let rows: Vec<_> = SIX_OUT.iter().map(|day| (Some(24), *day)).collect();
    numbered_from(&kitsu, &s, ("78", 780, 12, "current"), 1, &rows).await;
    airing_row(&s, "78", 4);
    let show = read(&s, &ask("78"), &[], &anilist).await;
    assert_eq!(show.ceiling, Ceiling::Hint(6));
}

#[tokio::test]
async fn a_season_kitsu_numbers_on_gives_no_length_by_the_numbers_of_its_rows() {
    // Thirteen counted, listed 13 to 25. Kitsu's 13 is the season's
    // first episode, 24 minutes; the season's thirteenth, a double, is
    // its 25. Neither the play nor the steps take 13's length for the
    // thirteenth.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    let mut rows = vec![(Some(24), None); 12];
    rows.push((Some(48), None));
    numbered_from(&kitsu, &s, ("79", 790, 13, "finished"), 13, &rows).await;
    let show = read(&s, &ask("79"), &[], &anilist).await;
    assert_eq!(show.query.length_minutes(13), None);
    assert!(show.query.episodes.is_empty(), "{:?}", show.query.episodes);
    // The steps read the same pages against the count the page draws.
    let reading = crate::cache::as_of::Reading::now(&s.cache_pool);
    let steps =
        |episode, count| crate::foundation::kept_length_minutes_in(&reading, "79", episode, count);
    assert_eq!(steps(13, Some(13)), None);
    // A count well past the list's start: a list numbered from 1 that
    // lacks its first twelve, read by number.
    assert_eq!(steps(13, Some(26)), Some(24));
}

#[tokio::test]
async fn with_no_kept_count_there_is_no_hint_and_anilist_is_still_not_asked() {
    // AniList would refuse: nothing asks it, so nothing fails.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(429))
        .mount(&anilist)
        .await;
    on_air(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 770, &[]);
    let show = read(&s, &ask("77"), &[], &anilist).await;
    assert_eq!(show.ceiling, Ceiling::Unknown);
    assert_eq!(show.query.filing, Filing::Alone);
    assert_eq!(requests(&anilist).await, 0);
}

#[tokio::test]
async fn an_airing_row_that_does_not_parse_is_no_hint() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    on_air(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 770, &[]);
    crate::cache::meta_cache_put(
        &s.cache_pool,
        &format!("{}77", crate::cache::families::AIRING),
        "not json",
        3600,
    )
    .expect("seed");
    let show = read(&s, &ask("77"), &[], &anilist).await;
    assert_eq!(show.ceiling, Ceiling::Unknown);
}

#[tokio::test]
async fn the_day_is_read_off_the_clock_in_japan() {
    // The public read takes today from the clock. A show whose
    // first episode aired long ago and whose second is dated far
    // ahead is hinted at the first whatever day the test runs.
    //
    // This is the public read but for AniList's address, which is a
    // stub here as everywhere, so that a read which came to ask
    // AniList would be counted and would not leave the machine.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    on_air(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 770, &[]);
    kept_page(
        &s,
        "77",
        1,
        &[
            (1, Some(24), Some("2001-01-01")),
            (2, Some(24), Some("2999-01-01")),
        ],
    );
    let on = crate::offer::mode::on_in(&s).await;
    let show = show_asking(&s, on, &ask("77"), &CX, &[], Some(&anilist.uri())).await;
    assert_eq!(show.ceiling, Ceiling::Hint(1));
    assert_eq!(requests(&anilist).await, 0);
}

/// Twenty rows dated a day apart up to today, the last today, less
/// row `bare`, which has neither a title nor a date.
fn aired_page(bare: Option<u32>) -> Vec<Row> {
    const DAYS: [&str; 20] = [
        "2026-11-18",
        "2026-11-19",
        "2026-11-20",
        "2026-11-21",
        "2026-11-22",
        "2026-11-23",
        "2026-11-24",
        "2026-11-25",
        "2026-11-26",
        "2026-11-27",
        "2026-11-28",
        "2026-11-29",
        "2026-11-30",
        "2026-12-01",
        "2026-12-02",
        "2026-12-03",
        "2026-12-04",
        "2026-12-05",
        "2026-12-06",
        "2026-12-07",
    ];
    (1..=20u32)
        .zip(DAYS)
        .map(|(n, day)| {
            if bare == Some(n) {
                Row::bare(n)
            } else {
                Row::dated(n, day)
            }
        })
        .collect()
}

#[tokio::test]
async fn a_full_page_with_a_row_dropped_is_not_where_a_show_on_air_ends() {
    // A show of thirty episodes on air. Kitsu gives the twelfth
    // neither a title nor a date, and the app keeps the first page
    // without it: nineteen rows. A play of the fifth episode reads
    // that page and no other. Nineteen kept is not Kitsu's list
    // ending on the page, so the twentieth episode is not known to
    // be the newest, and there is no hint to give.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    on_air(&kitsu).await;
    kitsu_rows(&kitsu, "77", 1, &aired_page(Some(12))).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 770, &[]);
    let play = Ask {
        episode: Some(5),
        ..ask("77")
    };
    let show = read(&s, &play, &[], &anilist).await;
    assert_eq!(show.query.episodes.len(), 19);
    assert_eq!(show.ceiling, Ceiling::Unknown);
    // With AniList's count kept, that is the hint.
    airing_row(&s, "77", 23);
    let show = read(&s, &play, &[], &anilist).await;
    assert_eq!(show.ceiling, Ceiling::Hint(23));
    assert_eq!(requests(&anilist).await, 0);
}

#[tokio::test]
async fn a_page_kitsu_served_short_and_whole_is_where_a_show_on_air_ends() {
    // Seven episodes, all aired, and Kitsu lists no more: it served
    // seven rows where twenty were asked for, and every one is at
    // hand. The seventh is the newest.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    on_air(&kitsu).await;
    kitsu_rows(&kitsu, "77", 1, &aired_page(None)[..7]).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 770, &[]);
    let play = Ask {
        episode: Some(5),
        ..ask("77")
    };
    let show = read(&s, &play, &[], &anilist).await;
    assert_eq!(show.ceiling, Ceiling::Hint(7));
    assert_eq!(
        counts(&s),
        [format!(
            "{}77:p1",
            crate::cache::families::FOUNDATION_EPISODE_PAGE
        )]
    );
}

#[tokio::test]
async fn a_short_page_with_a_row_dropped_is_not_known_to_end_at_its_last_kept_episode() {
    // Kitsu served eight rows and the eighth has neither a title nor
    // a date, as an episode about to air does. Seven are kept. The
    // list does end on this page, but not at an episode that is
    // known to be the last.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    on_air(&kitsu).await;
    let mut rows = aired_page(None)[..7].to_vec();
    rows.push(Row::bare(8));
    kitsu_rows(&kitsu, "77", 1, &rows).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 770, &[]);
    let play = Ask {
        episode: Some(5),
        ..ask("77")
    };
    let show = read(&s, &play, &[], &anilist).await;
    assert_eq!(show.query.episodes.len(), 7);
    assert_eq!(show.ceiling, Ceiling::Unknown);
}

#[tokio::test]
async fn a_page_another_reader_kept_has_no_count_and_ends_nothing() {
    // The same seven rows, kept before the play by a reader of the
    // released path: the page read that keeps Kitsu's rows under the
    // key the show's own page keeps them under. It stands for the
    // show's page, which fills in stills besides, and for every
    // other reader that keeps a page. The catalogue's read finds the
    // page kept and asks Kitsu nothing, so nothing says how many
    // rows Kitsu served: seven kept may be twenty served.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    on_air(&kitsu).await;
    kitsu_rows(&kitsu, "77", 1, &aired_page(None)[..7]).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 770, &[]);
    crate::commands::kitsu::kitsu_episode_page(&s, "77", 1)
        .await
        .expect("a reader of the released path keeps the page");
    let play = Ask {
        episode: Some(5),
        ..ask("77")
    };
    let show = read(&s, &play, &[], &anilist).await;
    assert_eq!(show.query.episodes.len(), 7);
    assert_eq!(show.ceiling, Ceiling::Unknown);
    assert_eq!(counts(&s), [] as [String; 0]);
}

#[tokio::test]
async fn a_count_stops_counting_once_the_page_is_written_again_with_other_rows() {
    // The catalogue's read fetched the short page and recorded its
    // count. Then the show's own page asked Kitsu again and kept
    // what it got: seven rows again, and not the same seven, since
    // Kitsu has given them titles. The count was of the page as it
    // was, and nothing says how many rows Kitsu served this time.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    on_air(&kitsu).await;
    kitsu_rows(&kitsu, "77", 1, &aired_page(None)[..7]).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 770, &[]);
    let play = Ask {
        episode: Some(5),
        ..ask("77")
    };
    assert_eq!(
        read(&s, &play, &[], &anilist).await.ceiling,
        Ceiling::Hint(7)
    );
    let again: Vec<_> = aired_page(None)[..7]
        .iter()
        .map(|row| (row.number.expect("numbered"), row.minutes, row.airdate))
        .collect();
    kept_page(&s, "77", 1, &again);
    let show = read(&s, &play, &[], &anilist).await;
    assert_eq!(show.query.episodes.len(), 7);
    assert_eq!(show.ceiling, Ceiling::Unknown);
}

#[test]
fn a_denial_inferred_from_names_settles_nothing_about_an_entrys_total() {
    // A witness is asked by tracker number and has no list to infer
    // from. Were one to say it all the same, an inference is not an
    // answer to keep a filing on for a month.
    assert_eq!(
        witness::Heard::of(&Err(SourceError::NothingNamed)),
        witness::Heard::Silent
    );
    assert_eq!(
        witness::Heard::of(&Err(SourceError::NotCarried)),
        witness::Heard::Lacks
    );
}

/// What Kitsu was asked for, by path.
async fn paths(server: &MockServer) -> Vec<String> {
    server
        .received_requests()
        .await
        .unwrap_or_default()
        .iter()
        .map(|request| request.url.path().to_string())
        .collect()
}

#[tokio::test]
async fn a_shared_entry_with_no_witness_to_ask_is_not_read_of_kitsu_on_every_ask() {
    // Every source asked by number switched off or down: the filing
    // cannot be settled, and is not kept. Who is filed on the entry is
    // Kitsu's to say, and is kept, so asking again does not read
    // Kitsu's mappings again.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    let first = read(&s, &ask("47132"), &[], &anilist).await;
    assert_eq!(first.query.filing, Filing::Unread);
    let asked = paths(&kitsu).await;
    let second = read(&s, &ask("47132"), &[], &anilist).await;
    assert_eq!(second.query.filing, Filing::Unread);
    assert_eq!(paths(&kitsu).await, asked);
    // Nor for the other part filed on the same entry.
    let other = read(&s, &ask("46038"), &[], &anilist).await;
    assert_eq!(other.query.filing, Filing::Unread);
    let mappings = |paths: &[String]| paths.iter().filter(|p| *p == "/mappings").count();
    assert_eq!(mappings(&paths(&kitsu).await), mappings(&asked));
    assert_eq!(filing_rows(&s), []);
}

#[tokio::test]
async fn a_shared_entry_is_filed_once_a_source_asked_by_number_answers_and_kept() {
    use crate::sources::by_number::testing::StoodIn;
    use crate::sources::by_number::ByNumber;
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    // Unwitnessed first: nothing kept.
    let unread = read(&s, &ask("47132"), &[], &anilist).await;
    assert_eq!(unread.query.filing, Filing::Unread);
    let site = Arc::new(StoodIn::holding(51535, [1, 2]));
    let witness = ByNumber::new(ORDER[0].descriptor(), site.clone(), s.cache_pool.clone());
    let show = read(&s, &ask("47132"), &[&witness], &anilist).await;
    assert_eq!(show.query.filing, Filing::Shared { lead: 1, count: 1 });
    assert_eq!(site.asked(), vec![(51535, 2), (51535, 3)]);
    let rows = filing_rows(&s);
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert!(rows[0].1.contains(ORDER[0].label()), "{rows:?}");
    // Kept: the next read asks no witness.
    let again = read(&s, &ask("47132"), &[&witness], &anilist).await;
    assert_eq!(again.query.filing, Filing::Shared { lead: 1, count: 1 });
    assert_eq!(site.asked().len(), 2);
}

#[tokio::test]
async fn with_anilist_down_a_source_asked_by_number_settles_nothing_and_keeps_nothing() {
    use crate::sources::by_number::testing::StoodIn;
    use crate::sources::by_number::ByNumber;
    use crate::sources::{Audio, Source};
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(500))
        .mount(&anilist)
        .await;
    bebop(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    let show = read(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(show.query.filing, Filing::Unread);
    let site = Arc::new(StoodIn::holding(1, 1..=26));
    let source = ByNumber::new(ORDER[0].descriptor(), site.clone(), s.cache_pool.clone());
    for audio in [Audio::Sub, Audio::Dub] {
        let answer = source.survey(&CX, &show.query, audio, show.ceiling).await;
        assert!(
            matches!(answer, Err(SourceError::Inconclusive)),
            "{answer:?}"
        );
        let answer = source.carries(&CX, &show.query, audio).await;
        assert!(
            matches!(answer, Err(SourceError::Inconclusive)),
            "{answer:?}"
        );
    }
    assert!(site.asked().is_empty());
    let kept = crate::cache::meta_cache_entries_prefix(&s.cache_pool, "source-").expect("rows");
    assert!(kept.is_empty(), "{kept:?}");
    assert_eq!(
        crate::sources::health::kept(&s.cache_pool, ORDER[0]),
        crate::sources::health::Health::default()
    );
}

#[path = "placing_test.rs"]
mod card_placing;

#[path = "entry_gone_test.rs"]
mod entry_gone;

#[path = "filing_owners_test.rs"]
mod filing_owners;
