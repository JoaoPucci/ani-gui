//! The route a walk runs for one show, in each flag state, against
//! Kitsu and the hosts as stubs. Cases from `.handoff/dr/cases.md`:
//! F0-1, F0-2, F1M1-1, F1M1-14/15, F1M0-1/3/4/5, S-1, S-2, S-3, S-6, S-7.

use std::sync::Arc;

use serde_json::json;
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::*;
use crate::flags::store::Origin;
use crate::flags::FlagStore;
use crate::scraper::direct::unpack;

/// A store settled with the direct route on, or at the defaults.
fn flags(on: bool) -> FlagStore {
    if !on {
        return FlagStore::fixed(crate::flags::DECLARED);
    }
    let store = FlagStore::pending(crate::flags::DECLARED);
    let doc = crate::flags::resolve::parse_document(br#"{"flags":{"direct_route_first":true}}"#);
    store.settle(doc.as_ref(), Origin::File);
    store
}

/// State asking Kitsu at `kitsu`, walking the shipped order, the
/// direct route's hosts at `hosts` (`<hosts>/megaplay`,
/// `<hosts>/zokoanime`).
fn state(kitsu: &str, hosts: &str, on: bool) -> crate::scratch::Scratch<Arc<AppState>> {
    let dirs = crate::scratch::dir();
    let state = Arc::new(AppState {
        secret: crate::proxy::AppSecret::random(),
        sessions: crate::proxy::SessionTable::new(),
        proxy_http: reqwest::Client::new(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: reqwest::Client::new(),
        proxy_origin: crate::proxy::ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: dirs.history(),
        providers: crate::provider_set::ProviderSet::shipped()
            .with_origin(ProviderId::Megaplay, hosts),
        image_cache_dir: dirs.images(),
        cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
        kitsu: crate::meta::kitsu::KitsuClient::with_base(reqwest::Client::new(), kitsu),
        config_path: dirs.config(),
        state_dir: dirs.state(),
        internal_secret: crate::account::InternalSecret::random(),
        mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        flags: flags(on),
    });
    dirs.hold(state)
}

/// Kitsu's entry `id`, as its detail and its mappings read it.
fn anime(id: &str, title: &str, count: Option<u32>, start: &str, mal: Option<u32>) -> String {
    let included: Vec<_> = mal
        .map(|m| {
            json!({ "id": format!("m{id}"), "type": "mappings",
                    "attributes": { "externalSite": "myanimelist/anime", "externalId": m.to_string() } })
        })
        .into_iter()
        .collect();
    json!({
        "data": { "id": id, "type": "anime", "attributes": {
            "canonicalTitle": title, "titles": { "en_jp": title }, "abbreviatedTitles": [],
            "slug": format!("show-{id}"), "synopsis": "", "startDate": start, "endDate": start,
            "episodeCount": count, "subtype": "TV", "status": "finished",
            "posterImage": { "large": "https://media.kitsu.app/p.jpg" },
            "coverImage": { "large": "https://media.kitsu.app/c.jpg" }
        }},
        "included": included
    })
    .to_string()
}

async fn kitsu_entry(server: &MockServer, id: &str, body: String) {
    Mock::given(method("GET"))
        .and(path(format!("/anime/{id}")))
        .respond_with(ResponseTemplate::new(200).set_body_string(body))
        .mount(server)
        .await;
}

/// Kitsu's mappings page for MyAnimeList entry `mal`: `body`.
async fn kitsu_mapped(server: &MockServer, mal: u32, body: String) {
    Mock::given(method("GET"))
        .and(path("/mappings"))
        .and(query_param("filter[externalId]", mal.to_string()))
        .respond_with(ResponseTemplate::new(200).set_body_string(body))
        .mount(server)
        .await;
}

/// The mappings page listing `entries` — `(kitsu id, count, start)`.
fn mapped(entries: &[(&str, u32, &str)]) -> String {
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
    json!({ "data": data, "included": included, "meta": { "count": entries.len() } }).to_string()
}

/// AniList's aired count for `kitsu_id`, as the airing row keeps it.
fn aired(state: &AppState, kitsu_id: &str, aired: u32) {
    airing_row(state, kitsu_id, aired, false);
}

/// AniList's aired count for `kitsu_id`, with its next episode
/// scheduled when `on_air`.
fn airing_row(state: &AppState, kitsu_id: &str, aired: u32, on_air: bool) {
    let body = json!({ "aired": aired, "next_episode": on_air.then_some(aired + 1),
                       "next_airing_at": on_air.then_some(4_102_444_800u64), "upcoming": [] });
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("{}{kitsu_id}", crate::cache::families::AIRING),
        &body.to_string(),
        3600,
    )
    .expect("seed airing");
}

const PLAYER: &str = include_str!("../../../tests/fixtures/direct/megaplay-player.html");
const CARD: &str = include_str!("../../../tests/fixtures/direct/megaplay-error-card.html");
const ZOKO_CARD: &str =
    include_str!("../../../tests/fixtures/hianime/embed/zokoanime-not-found.html");

/// The hosts' pages for MyAnimeList entry `mal`'s episode `ep` in sub:
/// megaplay's player when `has`, both hosts' cards otherwise.
async fn hosts_page(server: &MockServer, mal: u32, ep: u32, has: bool) {
    Mock::given(method("GET"))
        .and(path(format!("/megaplay/stream/mal/{mal}/{ep}/sub")))
        .respond_with(ResponseTemplate::new(200).set_body_string(if has { PLAYER } else { CARD }))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(format!("/zokoanime/stream/mal/{mal}/{ep}/sub")))
        .respond_with(ResponseTemplate::new(200).set_body_string(ZOKO_CARD))
        .mount(server)
        .await;
}

fn ids(route: &Route) -> Vec<(u32, u32)> {
    route
        .direct
        .as_ref()
        .map(|s| s.listing.iter().map(|r| unpack(r.id)).collect())
        .unwrap_or_default()
}

async fn asked(server: &MockServer) -> usize {
    server.received_requests().await.unwrap_or_default().len()
}

#[tokio::test]
async fn off_a_show_walks_hianime_alone_and_nothing_is_read() {
    // F0-1
    let kitsu = MockServer::start().await;
    let s = state(&kitsu.uri(), "http://127.0.0.1:9", false);
    let route = route_for(&s, Some("1"), ScrapePriority::Interactive, None).await;
    assert_eq!(route.order, [ProviderId::Hianime]);
    assert!(route.direct.is_none() && !route.on);
    assert_eq!(asked(&kitsu).await, 0);
    assert_eq!(walked(&s, Some("1")), [ProviderId::Hianime]);
    assert_eq!(walked(&s, None), [ProviderId::Hianime]);
}

#[tokio::test]
async fn on_a_walk_with_no_kitsu_entry_walks_hianime_alone() {
    // F1M0-3: a guessed Continue card, a direct API caller.
    let s = state("http://127.0.0.1:9", "http://127.0.0.1:9", true);
    let route = route_for(&s, None, ScrapePriority::Interactive, None).await;
    assert_eq!(route.order, [ProviderId::Hianime]);
    assert!(route.direct.is_none() && route.on);
    assert_eq!(
        walked(&s, None),
        [ProviderId::Megaplay, ProviderId::Hianime]
    );
}

#[tokio::test]
async fn on_a_show_alone_on_its_entry_walks_the_direct_route_first() {
    // F1M1-1, S-6: one host page places a show alone on its entry, and
    // the kept filing asks nothing again.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "1",
        anime("1", "Cowboy Bebop", Some(26), "1998-04-03", Some(1)),
    )
    .await;
    kitsu_mapped(&kitsu, 1, mapped(&[("1", 26, "1998-04-03")])).await;
    let s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 1, &[]);
    aired(&s, "1", 26);
    hosts_page(&hosts, 1, 26, true).await;
    let route = route_for(&s, Some("1"), ScrapePriority::Interactive, None).await;
    assert_eq!(route.order, [ProviderId::Megaplay, ProviderId::Hianime]);
    let show = route.direct.as_ref().expect("placed");
    assert_eq!(show.kitsu_id, "1");
    assert_eq!(show.title, "Cowboy Bebop");
    assert_eq!(ids(&route), (1..=26).map(|k| (1, k)).collect::<Vec<_>>());
    // One page says the entry carries the show's last episode, and the
    // filing is kept: placing the show again asks nothing.
    assert_eq!(asked(&hosts).await, 1);
    let _ = route_for(&s, Some("1"), ScrapePriority::Interactive, None).await;
    assert_eq!(asked(&hosts).await, 1);
    assert_eq!(
        walked(&s, Some("1")),
        [ProviderId::Megaplay, ProviderId::Hianime]
    );
}

#[tokio::test]
async fn an_airing_show_lists_what_has_aired() {
    // F1M1-15: twelve coming, five aired.
    let kitsu = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "7",
        anime("7", "Airing", Some(12), "2026-10-01", Some(70)),
    )
    .await;
    kitsu_mapped(&kitsu, 70, mapped(&[("7", 12, "2026-10-01")])).await;
    let s = state(&kitsu.uri(), "http://127.0.0.1:9", true);
    airing_row(&s, "7", 5, true);
    super::shared::keep_alone(&s, "7", 70);
    let route = route_for(&s, Some("7"), ScrapePriority::Interactive, None).await;
    assert_eq!(ids(&route), (1..=5).map(|k| (70, k)).collect::<Vec<_>>());
}

#[tokio::test]
async fn an_open_ended_show_lists_what_anilist_says_has_aired() {
    // F1M1-14: Kitsu gives no count.
    let kitsu = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "12",
        anime("12", "One Piece", None, "1999-10-20", Some(21)),
    )
    .await;
    kitsu_mapped(&kitsu, 21, mapped(&[("12", 0, "1999-10-20")])).await;
    let s = state(&kitsu.uri(), "http://127.0.0.1:9", true);
    airing_row(&s, "12", 1180, true);
    super::shared::keep_alone(&s, "12", 21);
    let route = route_for(&s, Some("12"), ScrapePriority::Interactive, None).await;
    assert_eq!(route.order.first(), Some(&ProviderId::Megaplay));
    assert_eq!(ids(&route).len(), 1180);
}

#[tokio::test]
async fn a_show_with_no_mal_id_walks_hianime_alone() {
    // F1M0-1: Kitsu maps nothing and names no AniList entry.
    let kitsu = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "5",
        anime("5", "Unmapped", Some(1), "2001-01-01", None),
    )
    .await;
    let s = state(&kitsu.uri(), "http://127.0.0.1:9", true);
    let route = route_for(&s, Some("5"), ScrapePriority::Interactive, None).await;
    assert_eq!(route.order, [ProviderId::Hianime]);
    assert!(route.on);
    assert_eq!(walked(&s, Some("5")), [ProviderId::Hianime]);
}

#[tokio::test]
async fn kitsu_not_answering_places_nothing() {
    // F1M0-4
    let kitsu = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(500))
        .mount(&kitsu)
        .await;
    let s = state(&kitsu.uri(), "http://127.0.0.1:9", true);
    let route = route_for(&s, Some("9"), ScrapePriority::Interactive, None).await;
    assert_eq!(route.order, [ProviderId::Hianime]);
    // A read that failed keeps no placement: nothing says the show is
    // not the route's, so hianime's miss still waits on the route.
    assert_eq!(
        walked(&s, Some("9")),
        [ProviderId::Megaplay, ProviderId::Hianime]
    );
}

/// Attack on Titan's Final Chapters: Kitsu's two one-episode entries,
/// both mapped to MyAnimeList's two-episode entry 51535.
async fn final_chapters(kitsu: &MockServer) {
    kitsu_entry(
        kitsu,
        "46038",
        anime("46038", "Part 1", Some(1), "2023-03-03", Some(51535)),
    )
    .await;
    kitsu_entry(
        kitsu,
        "47132",
        anime("47132", "Part 2", Some(1), "2023-11-04", Some(51535)),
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
async fn a_later_part_sharing_its_entry_plays_the_entrys_later_episode() {
    // S-1, S-2, S-7
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    final_chapters(&kitsu).await;
    hosts_page(&hosts, 51535, 2, true).await;
    hosts_page(&hosts, 51535, 3, false).await;
    let s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 51535, &[]);
    aired(&s, "47132", 1);
    aired(&s, "46038", 1);
    let route = route_for(&s, Some("47132"), ScrapePriority::Interactive, None).await;
    assert_eq!(route.order.first(), Some(&ProviderId::Megaplay));
    assert_eq!(ids(&route), [(51535, 2)]);
    let before = asked(&hosts).await;
    assert!(before > 0, "the entry's total is the hosts' to tell");
    // The map is kept: placing the show again asks no host.
    let again = route_for(&s, Some("47132"), ScrapePriority::Interactive, None).await;
    assert_eq!(ids(&again), [(51535, 2)]);
    assert_eq!(asked(&hosts).await, before);
    // Part 1 is the entry's first episode.
    let first = route_for(&s, Some("46038"), ScrapePriority::Interactive, None).await;
    assert_eq!(ids(&first), [(51535, 1)]);
}

#[tokio::test]
async fn parts_that_do_not_sum_to_the_hosts_total_are_not_placed() {
    // S-3: the hosts carry a third episode the parts do not account for.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    final_chapters(&kitsu).await;
    hosts_page(&hosts, 51535, 2, true).await;
    hosts_page(&hosts, 51535, 3, true).await;
    let s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 51535, &[]);
    aired(&s, "47132", 1);
    let route = route_for(&s, Some("47132"), ScrapePriority::Interactive, None).await;
    assert_eq!(route.order, [ProviderId::Hianime]);
    assert_eq!(walked(&s, Some("47132")), [ProviderId::Hianime]);
}

#[tokio::test]
async fn hosts_that_do_not_answer_place_a_shared_entry_nowhere_and_keep_nothing() {
    // S-5: the next walk asks again.
    let kitsu = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state(&kitsu.uri(), "http://127.0.0.1:9", true);
    anilist_records(&s, 51535, &[]);
    aired(&s, "47132", 1);
    let route = route_for(&s, Some("47132"), ScrapePriority::Interactive, None).await;
    assert_eq!(route.order, [ProviderId::Hianime]);
    assert_eq!(
        walked(&s, Some("47132")),
        [ProviderId::Megaplay, ProviderId::Hianime],
        "a total the hosts did not answer keeps no placement"
    );
    let key = format!("{}47132:m51535", crate::cache::families::DIRECT_MAP);
    assert!(crate::cache::meta_cache_get(&s.cache_pool, &key)
        .expect("read")
        .is_none());
}

/// hianime as a table: Cowboy Bebop, twenty-six episodes, sub.
fn hianime_table() -> Arc<crate::scraper::table_provider::TableProvider> {
    Arc::new(hianime_listing())
}

/// Hianime's one listing for "Cowboy Bebop", every episode in sub.
fn hianime_listing() -> crate::scraper::table_provider::TableProvider {
    let mut table = crate::scraper::table_provider::TableProvider::new()
        .answering_as(ProviderId::Hianime)
        .search_default(vec![crate::scraper::provider::BrowseHit {
            slug: "cowboy-bebop-27".into(),
            title: "Cowboy Bebop".into(),
            kind: None,
            jname: None,
        }])
        .listing(27, crate::scraper::table_provider::listing_of(27, 26));
    for n in 1..=26u64 {
        table = table.mode(27_000 + n, "sub", true);
    }
    table
}

fn probe_args() -> crate::commands::availability::AvailabilityArgs {
    serde_json::from_value(json!({
        "title": "Cowboy Bebop",
        "mode": "sub",
        "kitsu_id": "1",
        "episode_count": 26
    }))
    .expect("args")
}

async fn bebop(kitsu: &MockServer) {
    kitsu_entry(
        kitsu,
        "1",
        anime("1", "Cowboy Bebop", Some(26), "1998-04-03", Some(1)),
    )
    .await;
    kitsu_mapped(kitsu, 1, mapped(&[("1", 26, "1998-04-03")])).await;
}

#[tokio::test]
async fn on_a_placed_shows_probe_is_answered_by_the_video_hosts_and_counted() {
    // F1M1-6: one page on megaplay says the show and the mode are there.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    bebop(&kitsu).await;
    hosts_page(&hosts, 1, 1, true).await;
    let mut s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 1, &[]);
    aired(&s, "1", 26);
    hosts_page(&hosts, 1, 26, true).await;
    let table = hianime_table();
    Arc::get_mut(&mut s)
        .expect("sole")
        .providers
        .set_stub(Arc::clone(&table));
    let got = crate::commands::availability::check_availability(&s, &probe_args())
        .await
        .expect("answered");
    assert!(got.available);
    assert_eq!(got.provider, Some(ProviderId::Megaplay));
    assert_eq!(got.episode_count, Some(26));
    assert!(table.asked().is_empty(), "hianime was not asked");
    assert_eq!(counts::read(&s).direct, 1);
}

#[tokio::test]
async fn on_hosts_that_do_not_answer_leave_the_probe_to_hianime_and_it_is_counted() {
    // F1M1-7
    let kitsu = MockServer::start().await;
    bebop(&kitsu).await;
    let mut s = state(&kitsu.uri(), "http://127.0.0.1:9", true);
    aired(&s, "1", 26);
    // Placed when the hosts last answered; they do not now.
    super::shared::keep_alone(&s, "1", 1);
    let table = hianime_table();
    Arc::get_mut(&mut s)
        .expect("sole")
        .providers
        .set_stub(Arc::clone(&table));
    let got = crate::commands::availability::check_availability(&s, &probe_args())
        .await
        .expect("answered");
    assert!(got.available);
    assert_eq!(got.provider, Some(ProviderId::Hianime));
    assert_eq!(counts::read(&s).fallback, 1);
}

#[tokio::test]
async fn off_the_probe_asks_hianime_alone_and_counts_nothing() {
    // F0-1, F0-6
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    bebop(&kitsu).await;
    hosts_page(&hosts, 1, 1, true).await;
    let mut s = state(&kitsu.uri(), &hosts.uri(), false);
    let table = hianime_table();
    Arc::get_mut(&mut s)
        .expect("sole")
        .providers
        .set_stub(Arc::clone(&table));
    let got = crate::commands::availability::check_availability(&s, &probe_args())
        .await
        .expect("answered");
    assert_eq!(got.provider, Some(ProviderId::Hianime));
    assert_eq!(asked(&hosts).await, 0);
    assert_eq!(asked(&kitsu).await, 0);
    assert_eq!(counts::read(&s), counts::Counts::default());
}

#[tokio::test]
async fn a_play_past_the_count_walks_hianime_and_keeps_the_placement() {
    // An episode past the count the route knows (one aired since the
    // schedule was read, an extra filed after the last) is no episode
    // the hosts confirmed the entry for: for a show whose later
    // episodes are another MyAnimeList entry's it is not this entry's,
    // and the hosts' absence would end the walk. That walk asks hianime,
    // which picks as it does with the flag off; the show stays placed
    // for the episodes it counts.
    let kitsu = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "7",
        anime("7", "Airing", Some(12), "2026-10-01", Some(70)),
    )
    .await;
    kitsu_mapped(&kitsu, 70, mapped(&[("7", 12, "2026-10-01")])).await;
    let s = state(&kitsu.uri(), "http://127.0.0.1:9", true);
    airing_row(&s, "7", 5, true);
    super::shared::keep_alone(&s, "7", 70);
    let past = route_for(&s, Some("7"), ScrapePriority::Interactive, Some(6)).await;
    assert_eq!(past.order, [ProviderId::Hianime]);
    assert_eq!(
        walked(&s, Some("7")),
        [ProviderId::Megaplay, ProviderId::Hianime]
    );
    // Nothing is listed for a number no show reaches.
    let far = route_for(&s, Some("7"), ScrapePriority::Interactive, Some(u32::MAX)).await;
    assert_eq!(far.order, [ProviderId::Hianime]);
    // A play within the count lists the count.
    let within = route_for(&s, Some("7"), ScrapePriority::Interactive, Some(3)).await;
    assert_eq!(ids(&within).len(), 5);
}

#[tokio::test]
async fn flags_the_launch_has_not_decided_read_as_off_and_nothing_waits() {
    let kitsu = MockServer::start().await;
    let mut s = state(&kitsu.uri(), "http://127.0.0.1:9", false);
    Arc::get_mut(&mut s).expect("sole").flags = FlagStore::pending(crate::flags::DECLARED);
    let route = tokio::time::timeout(
        std::time::Duration::from_millis(500),
        route_for(&s, Some("1"), ScrapePriority::Interactive, None),
    )
    .await
    .expect("no wait on the flags");
    assert_eq!(route.order, [ProviderId::Hianime]);
    assert!(!route.on);
    assert_eq!(asked(&kitsu).await, 0);
}

#[tokio::test]
async fn a_walk_that_started_from_hianimes_remembered_row_is_not_counted() {
    // Item: the direct route was listed and never asked.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    bebop(&kitsu).await;
    hosts_page(&hosts, 1, 1, true).await;
    let mut s = state(&kitsu.uri(), &hosts.uri(), true);
    aired(&s, "1", 26);
    super::shared::keep_alone(&s, "1", 1);
    crate::cache::meta_cache_put(
        &s.cache_pool,
        &crate::commands::availability::cache_key("1", "sub"),
        r#"{"available":true,"episode_count":26,"extra_episodes":[],"provider":"hianime"}"#,
        3600,
    )
    .expect("seed");
    let table = hianime_table();
    Arc::get_mut(&mut s)
        .expect("sole")
        .providers
        .set_stub(Arc::clone(&table));
    let mut args = probe_args();
    args.bypass_cache = true;
    let got = crate::commands::availability::check_availability(&s, &args)
        .await
        .expect("answered");
    assert_eq!(got.provider, Some(ProviderId::Hianime));
    assert_eq!(asked(&hosts).await, 0);
    assert_eq!(counts::read(&s), counts::Counts::default());
}

#[tokio::test]
async fn kitsus_entry_not_answering_keeps_no_placement() {
    // The MyAnimeList id was read; the entry's detail was not.
    let kitsu = MockServer::start().await;
    let s = state(&kitsu.uri(), "http://127.0.0.1:9", true);
    crate::cache::meta_cache_put(
        &s.cache_pool,
        &format!("{}11", crate::cache::families::KITSU_EXTERNAL_IDS),
        r#"{"mal":11,"anilist":null,"cover":true}"#,
        3600,
    )
    .expect("seed ids");
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(503))
        .mount(&kitsu)
        .await;
    let route = route_for(&s, Some("11"), ScrapePriority::Interactive, None).await;
    assert_eq!(route.order, [ProviderId::Hianime]);
    assert_eq!(
        walked(&s, Some("11")),
        [ProviderId::Megaplay, ProviderId::Hianime]
    );
}

#[tokio::test]
async fn a_show_that_runs_past_its_entrys_last_is_not_placed() {
    // A Kitsu show spanning a chain of MyAnimeList entries (T.P BON's
    // 24 episodes, its first entry's 12): alone on the entry, but the
    // hosts carry neither of its last two episodes there.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "48",
        anime("48", "Spans Two", Some(24), "2024-05-02", Some(56840)),
    )
    .await;
    kitsu_mapped(&kitsu, 56840, mapped(&[("48", 24, "2024-05-02")])).await;
    hosts_page(&hosts, 56840, 24, false).await;
    hosts_page(&hosts, 56840, 23, false).await;
    let s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 56840, &[]);
    aired(&s, "48", 24);
    let route = route_for(&s, Some("48"), ScrapePriority::Interactive, None).await;
    assert_eq!(route.order, [ProviderId::Hianime]);
    assert_eq!(walked(&s, Some("48")), [ProviderId::Hianime]);
}

#[tokio::test]
async fn a_finished_show_anilist_files_in_parts_lists_kitsus_count() {
    // Ranma ½: Kitsu and MyAnimeList count 161, AniList's entry 18.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "186",
        anime("186", "Ranma", Some(161), "1989-04-15", Some(210)),
    )
    .await;
    kitsu_mapped(&kitsu, 210, mapped(&[("186", 161, "1989-04-15")])).await;
    hosts_page(&hosts, 210, 161, true).await;
    let s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 210, &[]);
    aired(&s, "186", 18);
    let route = route_for(&s, Some("186"), ScrapePriority::Interactive, None).await;
    assert_eq!(ids(&route).len(), 161);
}

#[tokio::test]
async fn an_airing_shows_newest_episode_not_on_the_hosts_yet_still_places_it() {
    // The newest aired episode may lag on the hosts: the one before it
    // says the same of the entry.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "8",
        anime("8", "On Air", Some(12), "2026-10-01", Some(80)),
    )
    .await;
    kitsu_mapped(&kitsu, 80, mapped(&[("8", 12, "2026-10-01")])).await;
    hosts_page(&hosts, 80, 5, false).await;
    hosts_page(&hosts, 80, 4, true).await;
    let s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 80, &[]);
    airing_row(&s, "8", 5, true);
    let route = route_for(&s, Some("8"), ScrapePriority::Interactive, None).await;
    assert_eq!(ids(&route), (1..=5).map(|k| (80, k)).collect::<Vec<_>>());
}

/// The AniList media recording MyAnimeList entry `mal`: `media`, the
/// answer the sharing set reads beside Kitsu's, kept so no test asks
/// AniList itself.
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

#[tokio::test]
async fn a_part_kitsu_files_only_under_anilist_still_shares_the_entry() {
    // Part 1 carries no MyAnimeList mapping on Kitsu, only AniList's
    // media 146984, whose idMal is 51535; Part 2 maps to 51535 itself.
    // Part 2 is the entry's second episode, not its first.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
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
        anime("47132", "Part 2", Some(1), "2023-11-04", Some(51535)),
    )
    .await;
    kitsu_mapped(&kitsu, 51535, mapped(&[("47132", 1, "2023-11-04")])).await;
    kitsu_mapped(&kitsu, 146_984, mapped(&[("46038", 1, "2023-03-03")])).await;
    hosts_page(&hosts, 51535, 1, true).await;
    hosts_page(&hosts, 51535, 2, true).await;
    hosts_page(&hosts, 51535, 3, false).await;
    let s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 51535, &[146_984]);
    crate::cache::meta_cache_put(
        &s.cache_pool,
        &format!("{}146984", crate::cache::families::ANILIST_MAL_FOR_MEDIA),
        "51535",
        3600,
    )
    .expect("seed AniList's idMal");
    aired(&s, "47132", 1);
    let route = route_for(&s, Some("47132"), ScrapePriority::Interactive, None).await;
    assert_eq!(ids(&route), [(51535, 2)]);
}

#[tokio::test(start_paused = true)]
async fn a_placement_that_outlasts_its_budget_walks_hianime_and_keeps_nothing() {
    // Kitsu accepts the request and answers nothing for half a minute:
    // the walk does not wait on it past the placement's budget. The
    // runtime's clock is paused, so the budget elapses as soon as
    // nothing else is left to run; the wall clock says the walk did not
    // wait out Kitsu.
    assert!(PLACEMENT_BUDGET < crate::commands::play_native_resolve::RESOLVE_DEADLINE);
    let kitsu = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string("{}")
                .set_delay(std::time::Duration::from_secs(30)),
        )
        .mount(&kitsu)
        .await;
    let s = state(&kitsu.uri(), "http://127.0.0.1:9", true);
    let wall = std::time::Instant::now();
    let started = tokio::time::Instant::now();
    let route = route_for(&s, Some("13"), ScrapePriority::Interactive, None).await;
    assert!(
        wall.elapsed() < std::time::Duration::from_secs(20),
        "the walk waited out Kitsu: {:?}",
        wall.elapsed()
    );
    assert!(
        started.elapsed() >= PLACEMENT_BUDGET,
        "it ends at the budget"
    );
    assert_eq!(route.order, [ProviderId::Hianime]);
    assert!(route.direct.is_none() && route.on);
    assert_eq!(
        walked(&s, Some("13")),
        [ProviderId::Megaplay, ProviderId::Hianime],
        "a placement cut short keeps no verdict"
    );
}

#[tokio::test]
async fn an_airing_read_that_failed_keeps_no_placement() {
    // AniList did not answer the schedule: whether the show is on air,
    // and so which episode the hosts are asked for, is unknown. A
    // verdict reached without it — here, the hosts not carrying Kitsu's
    // planned twelfth or eleventh — is not kept.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "21",
        anime("21", "On Air Maybe", Some(12), "2026-10-01", Some(2100)),
    )
    .await;
    kitsu_mapped(&kitsu, 2100, mapped(&[("21", 12, "2026-10-01")])).await;
    hosts_page(&hosts, 2100, 12, false).await;
    hosts_page(&hosts, 2100, 11, false).await;
    let s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 2100, &[]);
    let placed = super::place::place_at(
        &s,
        "21",
        ScrapePriority::Interactive,
        None,
        Some("http://127.0.0.1:9"),
    )
    .await;
    assert_eq!(placed.show, None);
    assert_eq!(
        walked(&s, Some("21")),
        [ProviderId::Megaplay, ProviderId::Hianime],
        "a placement missing the schedule keeps no verdict"
    );
    let key = format!("{}21:m2100", crate::cache::families::DIRECT_MAP);
    assert!(crate::cache::meta_cache_get(&s.cache_pool, &key)
        .expect("read")
        .is_none());
}

#[tokio::test]
async fn an_alone_entry_confirmed_early_is_asked_again_once_the_show_airs_past_it() {
    // An airing Kitsu show whose first twelve episodes are one
    // MyAnimeList entry and the rest the next: confirmed at its fifth,
    // it is asked again once its eighth has aired — and here the hosts
    // carry neither the eighth nor the seventh on the first entry.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "31",
        anime("31", "Two Cours", Some(24), "2026-10-01", Some(3100)),
    )
    .await;
    kitsu_mapped(&kitsu, 3100, mapped(&[("31", 24, "2026-10-01")])).await;
    hosts_page(&hosts, 3100, 5, true).await;
    hosts_page(&hosts, 3100, 8, false).await;
    hosts_page(&hosts, 3100, 7, false).await;
    let s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 3100, &[]);
    airing_row(&s, "31", 5, true);
    let early = route_for(&s, Some("31"), ScrapePriority::Interactive, None).await;
    assert_eq!(ids(&early), (1..=5).map(|k| (3100, k)).collect::<Vec<_>>());
    airing_row(&s, "31", 8, true);
    let later = route_for(&s, Some("31"), ScrapePriority::Interactive, None).await;
    assert_eq!(
        later.order,
        [ProviderId::Hianime],
        "episode 8 is not the first entry's"
    );
}

#[tokio::test]
async fn a_newest_episode_the_hosts_lack_is_walked_on_hianime() {
    // On air at its thirteenth, which the hosts do not carry on the
    // entry while they carry the twelfth: the entry is confirmed as far
    // as the twelfth. The thirteenth may be the next entry's first, so
    // its play walks hianime; the twelfth plays on the route.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "41",
        anime(
            "41",
            "Into A Second Entry",
            Some(24),
            "2026-07-01",
            Some(4100),
        ),
    )
    .await;
    kitsu_mapped(&kitsu, 4100, mapped(&[("41", 24, "2026-07-01")])).await;
    hosts_page(&hosts, 4100, 13, false).await;
    hosts_page(&hosts, 4100, 12, true).await;
    let s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 4100, &[]);
    airing_row(&s, "41", 13, true);
    let newest = route_for(&s, Some("41"), ScrapePriority::Interactive, Some(13)).await;
    assert_eq!(newest.order, [ProviderId::Hianime]);
    let confirmed = route_for(&s, Some("41"), ScrapePriority::Interactive, Some(12)).await;
    assert_eq!(confirmed.order.first(), Some(&ProviderId::Megaplay));
    // The probe still lists what has aired, so no tile greys.
    let probe = route_for(&s, Some("41"), ScrapePriority::Interactive, None).await;
    assert_eq!(ids(&probe).len(), 13);
}

#[tokio::test]
async fn a_fractional_episode_walks_hianime() {
    // "3.5" is an extra hianime lists between two episodes; the
    // route's listing numbers whole episodes only, so it cannot name
    // it, and its absence there would end the walk.
    assert_eq!(upto_for("3"), Some(3));
    assert_eq!(upto_for(" 12 "), Some(12));
    assert_eq!(upto_for(""), None);
    // A prologue numbered 0 is no row of a listing that starts at 1.
    assert_eq!(upto_for("0"), Some(u32::MAX));
    let kitsu = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "7",
        anime("7", "Airing", Some(12), "2026-10-01", Some(70)),
    )
    .await;
    let s = state(&kitsu.uri(), "http://127.0.0.1:9", true);
    airing_row(&s, "7", 5, true);
    super::shared::keep_alone(&s, "7", 70);
    let extra = route_for(&s, Some("7"), ScrapePriority::Interactive, upto_for("3.5")).await;
    assert_eq!(extra.order, [ProviderId::Hianime]);
    let whole = route_for(&s, Some("7"), ScrapePriority::Interactive, upto_for("3")).await;
    assert_eq!(whole.order.first(), Some(&ProviderId::Megaplay));
}

#[tokio::test]
async fn a_range_from_episode_0_walks_hianime() {
    // A range download names its last episode; one that starts at a
    // prologue numbered 0 starts on an episode the listing cannot name.
    assert_eq!(upto_for_range(1, 12), Some(12));
    assert_eq!(upto_for_range(0, 3), Some(u32::MAX));
    let kitsu = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "7",
        anime("7", "Airing", Some(12), "2026-10-01", Some(70)),
    )
    .await;
    let s = state(&kitsu.uri(), "http://127.0.0.1:9", true);
    airing_row(&s, "7", 5, true);
    super::shared::keep_alone(&s, "7", 70);
    let from_zero = route_for(
        &s,
        Some("7"),
        ScrapePriority::Interactive,
        upto_for_range(0, 3),
    )
    .await;
    assert_eq!(from_zero.order, [ProviderId::Hianime]);
    let from_one = route_for(
        &s,
        Some("7"),
        ScrapePriority::Interactive,
        upto_for_range(1, 3),
    )
    .await;
    assert_eq!(from_one.order.first(), Some(&ProviderId::Megaplay));
}

/// Hianime's table with its one listing filed under Hentai on its own
/// entry page.
fn hianime_hentai_table() -> Arc<crate::scraper::table_provider::TableProvider> {
    Arc::new(hianime_listing().genres(27, &["Hentai"]))
}

#[tokio::test]
async fn on_hianime_refuses_a_hentai_pick_in_every_walk_it_takes_as_it_does_off() {
    // F0-2, F1M0-5, and hianime behind the route: with the flag on,
    // every walk that reaches hianime picks as the flag-off walk does,
    // its genre check included, whatever the route knew of the show.
    #[derive(Debug, Clone, Copy)]
    enum Case {
        Off,
        OnPlacedHostsDown,
        OnIdKnownUnplaced,
        OnNoId,
    }
    for case in [
        Case::Off,
        Case::OnPlacedHostsDown,
        Case::OnIdKnownUnplaced,
        Case::OnNoId,
    ] {
        let kitsu = MockServer::start().await;
        let on = !matches!(case, Case::Off);
        match case {
            Case::Off | Case::OnPlacedHostsDown => bebop(&kitsu).await,
            // No count from Kitsu nor AniList: not placed (F1M1-16).
            Case::OnIdKnownUnplaced => {
                kitsu_entry(
                    &kitsu,
                    "1",
                    anime("1", "Cowboy Bebop", None, "1998-04-03", Some(1)),
                )
                .await;
                kitsu_mapped(&kitsu, 1, mapped(&[("1", 26, "1998-04-03")])).await;
            }
            Case::OnNoId => {
                kitsu_entry(
                    &kitsu,
                    "1",
                    anime("1", "Cowboy Bebop", Some(26), "1998-04-03", None),
                )
                .await;
            }
        }
        let mut s = state(&kitsu.uri(), "http://127.0.0.1:9", on);
        match case {
            Case::OnPlacedHostsDown => {
                aired(&s, "1", 26);
                super::shared::keep_alone(&s, "1", 1);
            }
            // Nothing aired by AniList's word, and no Kitsu count: no
            // cap, so placement answers "not placed" (F1M1-16) without
            // asking AniList itself.
            Case::OnIdKnownUnplaced => aired(&s, "1", 0),
            Case::Off | Case::OnNoId => {}
        }
        let table = hianime_hentai_table();
        Arc::get_mut(&mut s)
            .expect("sole")
            .providers
            .set_stub(Arc::clone(&table));
        let got = crate::commands::availability::check_availability(&s, &probe_args()).await;
        assert!(
            got.as_ref().is_ok_and(|r| !r.available),
            "{case:?}: {got:?}"
        );
        assert!(
            table
                .asked()
                .contains(&crate::scraper::table_provider::Asked::Year(
                    "cowboy-bebop-27".into()
                )),
            "{case:?}: the pick read the listing's page: {:?}",
            table.asked()
        );
        // Each case took the walk it names.
        let walked_now = walked(&s, Some("1"));
        let ended = counts::read(&s);
        match case {
            Case::Off => {
                assert_eq!(walked_now, [ProviderId::Hianime], "{case:?}");
                assert_eq!(ended, counts::Counts::default(), "{case:?}");
            }
            Case::OnPlacedHostsDown => {
                assert_eq!(
                    walked_now,
                    [ProviderId::Megaplay, ProviderId::Hianime],
                    "{case:?}"
                );
                assert_eq!(
                    ended.fallback, 0,
                    "{case:?}: a refused pick is a miss, nothing counted"
                );
                assert!(
                    route_for(&s, Some("1"), ScrapePriority::Interactive, None)
                        .await
                        .direct
                        .is_some(),
                    "{case:?}: placed"
                );
            }
            Case::OnIdKnownUnplaced | Case::OnNoId => {
                assert_eq!(walked_now, [ProviderId::Hianime], "{case:?}");
            }
        }
    }
}

/// megaplay.buzz's master for a dub episode: Japanese is the default.
const JAPANESE_DEFAULT: &str =
    include_str!("../../../tests/fixtures/hls/dual_audio_japanese_default.m3u8");

/// Cowboy Bebop placed on the direct route, whose episode 1 in dub
/// megaplay serves from its player page, its sources naming the
/// dual-audio master on `hosts`; hianime a table that is never asked.
async fn bebop_dub_on_the_hosts(
    kitsu: &MockServer,
    hosts: &MockServer,
) -> crate::scratch::Scratch<Arc<AppState>> {
    bebop(kitsu).await;
    let mut s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 1, &[]);
    aired(&s, "1", 26);
    hosts_page(hosts, 1, 26, true).await;
    Mock::given(method("GET"))
        .and(path("/megaplay/stream/mal/1/1/dub"))
        .respond_with(ResponseTemplate::new(200).set_body_string(PLAYER))
        .mount(hosts)
        .await;
    let master = format!("{}/ep/master.m3u8", hosts.uri());
    Mock::given(method("GET"))
        .and(path("/stream/getSourcesNew"))
        .and(query_param("id", "41019"))
        .respond_with(
            ResponseTemplate::new(200).set_body_string(
                json!({ "sources": { "file": master }, "tracks": [] }).to_string(),
            ),
        )
        .mount(hosts)
        .await;
    Mock::given(method("GET"))
        .and(path("/ep/master.m3u8"))
        .respond_with(ResponseTemplate::new(200).set_body_string(JAPANESE_DEFAULT))
        .mount(hosts)
        .await;
    Arc::get_mut(&mut s)
        .expect("sole")
        .providers
        .set_stub(hianime_table());
    s
}

fn dub_play_args() -> crate::commands::play::PlayArgs {
    serde_json::from_value(json!({
        "title": "Cowboy Bebop",
        "episode": "1",
        "mode": "dub",
        "quality": "best",
        "kitsu_id": "1",
        "episode_count": 26
    }))
    .expect("args")
}

/// The `NAME`s of the audio renditions `master` marks `DEFAULT=YES`.
fn default_audio(master: &str) -> Vec<String> {
    master
        .lines()
        .filter(|l| l.starts_with("#EXT-X-MEDIA:") && l.contains("TYPE=AUDIO"))
        .filter(|l| l.contains("DEFAULT=YES"))
        .filter_map(|l| {
            let name = l.split("NAME=\"").nth(1)?;
            Some(name.split('"').next()?.to_string())
        })
        .collect()
}

#[tokio::test]
async fn a_dub_play_the_direct_route_serves_starts_on_english() {
    // The session a direct-route play opens asks for the dub's audio,
    // and the master the proxy serves the player starts on it.
    use http_body_util::BodyExt as _;
    use tower::ServiceExt as _;
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_dub_on_the_hosts(&kitsu, &hosts).await;
    let session = crate::commands::play::play(&s, &dub_play_args())
        .await
        .expect("served");
    assert_eq!(counts::read(&s).direct, 1, "the direct route answered");
    let proxy = crate::proxy::build_router(s.proxy_state());
    let served = proxy
        .oneshot(
            axum::http::Request::builder()
                .uri(format!("/s/{}/master.m3u8", session.session_id))
                .body(axum::body::Body::empty())
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert_eq!(served.status(), axum::http::StatusCode::OK);
    let bytes = served.into_body().collect().await.expect("body").to_bytes();
    let master = String::from_utf8(bytes.to_vec()).expect("utf8");
    assert_eq!(default_audio(&master), ["English"], "{master}");
}

#[tokio::test]
async fn a_dub_hand_off_the_direct_route_serves_tells_the_player_english() {
    // An external player reads the upstream master itself: it is told
    // the language to start on, read from the master the route served.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_dub_on_the_hosts(&kitsu, &hosts).await;
    let args = dub_play_args();
    let asked = crate::history::guard::Asked::now(&s.history_path, args.kitsu_id.as_deref());
    let (launch, _) = crate::commands::play_handoff::resolve_launch_args(&s, &args, asked)
        .await
        .expect("served");
    assert_eq!(launch.stream_url, format!("{}/ep/master.m3u8", hosts.uri()));
    assert_eq!(launch.audio_language.as_deref(), Some("en"));
}

#[tokio::test]
async fn a_play_of_the_newest_episode_asks_the_hosts_again_once_they_lacked_it() {
    // Placed while the hosts carried the one before the newest, the
    // show is held as far as that one. A play of the newest asks the
    // hosts again rather than trusting the held bound for the map's
    // whole lifetime: once they carry it, it plays from them.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "8",
        anime("8", "On Air", Some(12), "2026-10-01", Some(80)),
    )
    .await;
    kitsu_mapped(&kitsu, 80, mapped(&[("8", 12, "2026-10-01")])).await;
    hosts_page(&hosts, 80, 5, false).await;
    hosts_page(&hosts, 80, 4, true).await;
    let s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 80, &[]);
    airing_row(&s, "8", 5, true);
    let route = route_for(&s, Some("8"), ScrapePriority::Interactive, Some(5)).await;
    assert_eq!(route.order, [ProviderId::Hianime], "the hosts lack 5");
    // The hosts now carry episode 5.
    hosts.reset().await;
    hosts_page(&hosts, 80, 5, true).await;
    let route = route_for(&s, Some("8"), ScrapePriority::Interactive, Some(5)).await;
    assert_eq!(
        route.order,
        [ProviderId::Megaplay, ProviderId::Hianime],
        "a play of 5 asked the hosts again"
    );
    assert_eq!(ids(&route).last(), Some(&(80, 5)));
    // An earlier episode plays from the held bound, asking nothing.
    let before = asked(&hosts).await;
    let route = route_for(&s, Some("8"), ScrapePriority::Interactive, Some(3)).await;
    assert_eq!(route.order.first(), Some(&ProviderId::Megaplay));
    assert_eq!(asked(&hosts).await, before);
}

#[tokio::test]
async fn a_play_of_the_newest_that_finds_neither_keeps_the_held_bound() {
    // Asking again for the newest only ever widens the held bound: an
    // answer that the hosts carry neither it nor the one before (a
    // host dropping an episode, a not-found card for a moment) leaves
    // the earlier episodes on the route.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "8",
        anime("8", "On Air", Some(12), "2026-10-01", Some(80)),
    )
    .await;
    kitsu_mapped(&kitsu, 80, mapped(&[("8", 12, "2026-10-01")])).await;
    hosts_page(&hosts, 80, 5, false).await;
    hosts_page(&hosts, 80, 4, true).await;
    let s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 80, &[]);
    airing_row(&s, "8", 5, true);
    let _ = route_for(&s, Some("8"), ScrapePriority::Interactive, Some(5)).await;
    hosts.reset().await;
    hosts_page(&hosts, 80, 5, false).await;
    hosts_page(&hosts, 80, 4, false).await;
    let route = route_for(&s, Some("8"), ScrapePriority::Interactive, Some(5)).await;
    assert_eq!(route.order, [ProviderId::Hianime]);
    let route = route_for(&s, Some("8"), ScrapePriority::Interactive, Some(3)).await;
    assert_eq!(
        route.order,
        [ProviderId::Megaplay, ProviderId::Hianime],
        "the earlier episodes stay on the route"
    );
    assert_eq!(
        walked(&s, Some("8")),
        [ProviderId::Megaplay, ProviderId::Hianime]
    );
}

#[path = "extras_test.rs"]
mod extras;
