//! Tests for `crate::commands::airing`. Extracted via `#[path]` per
//! `project_crap_inline_test_gotcha`.

use super::*;

/// AppState whose Kitsu client points at a wiremock server. Same
/// shape as `account_test::state_with_kitsu` (that helper is private
/// to its module).
fn state_with_kitsu(kitsu_uri: &str) -> crate::scratch::Scratch<std::sync::Arc<AppState>> {
    use std::sync::Arc;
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
        providers: crate::provider_set::ProviderSet::for_tests(),
        image_cache_dir: dirs.images(),
        cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
        kitsu: crate::meta::kitsu::KitsuClient::with_base(reqwest::Client::new(), kitsu_uri),
        config_path: dirs.config(),
        state_dir: dirs.state(),
        internal_secret: crate::account::InternalSecret::random(),
        mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        ids_reads: crate::commands::IdsReads::new(),
        detail_reads: crate::commands::DetailReads::new(),
        fill_lookups: crate::commands::FillLookups::new(),
        flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    });
    dirs.hold(state)
}

/// Yani Neko's real mapping shape: anilist/anime only.
const KITSU_ANILIST_ONLY_MAPPING_BODY: &str = r#"{
    "data": { "id": "50551", "type": "anime", "attributes": { "canonicalTitle": "Yani Neko" } },
    "included": [{
        "id": "1",
        "type": "mappings",
        "attributes": { "externalSite": "anilist/anime", "externalId": "207141" }
    }]
}"#;

const ANILIST_RELEASING_BODY: &str = r#"{"data":{"Media":{
    "status":"RELEASING","episodes":12,
    "nextAiringEpisode":{"episode":3,"airingAt":1784215800},
    "airingSchedule":null
}}}"#;

#[tokio::test]
async fn airing_get_bridges_kitsu_mappings_to_anilist() {
    use wiremock::matchers::{method, path};
    let kitsu = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/50551"))
        .respond_with(
            wiremock::ResponseTemplate::new(200).set_body_string(KITSU_ANILIST_ONLY_MAPPING_BODY),
        )
        .mount(&kitsu)
        .await;
    let anilist = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("POST"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(ANILIST_RELEASING_BODY))
        .mount(&anilist)
        .await;
    let state = state_with_kitsu(&kitsu.uri());
    let got = airing_get_with_anilist_base(&state, "50551", Some(&anilist.uri()))
        .await
        .expect("ok");
    assert_eq!(got.aired, Some(2));
    assert_eq!(got.next_episode, Some(3));
    assert_eq!(got.next_airing_at, Some(1_784_215_800));
}

#[tokio::test]
async fn airing_get_defaults_when_kitsu_has_no_mappings() {
    use wiremock::matchers::{method, path};
    let kitsu = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/777"))
        .respond_with(
            wiremock::ResponseTemplate::new(200)
                .set_body_string(r#"{"data":{"id":"777","type":"anime"},"included":[]}"#),
        )
        .mount(&kitsu)
        .await;
    let anilist = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("POST"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string("{}"))
        .expect(0)
        .mount(&anilist)
        .await;
    let state = state_with_kitsu(&kitsu.uri());
    let got = airing_get_with_anilist_base(&state, "777", Some(&anilist.uri()))
        .await
        .expect("ok");
    assert_eq!(got, AiringStatus::default());
}

// --- airing_ttl_for -----------------------------------------------
// A row cached shortly before a scheduled
// airing must not outlive the airing by the full fixed TTL, or the
// just-dropped episode stays greyed for hours. The TTL caps at the
// schedule boundary plus a short grace.

const NOW: u64 = 1_784_000_000;

#[test]
fn ttl_stays_at_the_fixed_window_without_a_schedule() {
    assert_eq!(airing_ttl_for(None, NOW), AIRING_TTL_SECS);
}

#[test]
fn ttl_caps_at_the_next_airing_plus_grace() {
    // Airing 30 minutes out: the row dies shortly after the drop, not
    // 3 hours later.
    let at = NOW + 30 * 60;
    assert_eq!(airing_ttl_for(Some(at), NOW), 30 * 60 + AIRING_GRACE_SECS);
}

#[test]
fn ttl_stretches_to_a_day_for_a_distant_airing() {
    // Next episode is 5 days away — the aired count cannot move until
    // then, so re-asking AniList every 3 hours buys nothing. A daily
    // ceiling keeps rate-limit pressure ~8x lower while still snapping
    // to the schedule boundary as it approaches.
    let at = NOW + 5 * 24 * 60 * 60;
    assert_eq!(airing_ttl_for(Some(at), NOW), AIRING_TTL_MAX_SECS);
}

#[test]
fn ttl_tracks_the_schedule_inside_the_daily_ceiling() {
    // Airing 5 hours out: the row dies just after the drop — the
    // ceiling only bites for airings further than a day away.
    let five_hours = 5 * 60 * 60;
    assert_eq!(
        airing_ttl_for(Some(NOW + five_hours), NOW),
        five_hours + AIRING_GRACE_SECS
    );
}

#[test]
fn ttl_collapses_to_grace_when_the_schedule_already_passed() {
    // Stale AniList row / clock skew: recheck soon, but not per-request.
    assert_eq!(airing_ttl_for(Some(NOW - 60), NOW), AIRING_GRACE_SECS);
    assert_eq!(airing_ttl_for(Some(NOW), NOW), AIRING_GRACE_SECS);
}

#[tokio::test]
async fn airing_get_caches_per_show() {
    use wiremock::matchers::{method, path};
    let kitsu = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/50551"))
        .respond_with(
            wiremock::ResponseTemplate::new(200).set_body_string(KITSU_ANILIST_ONLY_MAPPING_BODY),
        )
        .expect(1)
        .mount(&kitsu)
        .await;
    let anilist = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("POST"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(ANILIST_RELEASING_BODY))
        .expect(1)
        .mount(&anilist)
        .await;
    let state = state_with_kitsu(&kitsu.uri());
    let first = airing_get_with_anilist_base(&state, "50551", Some(&anilist.uri()))
        .await
        .expect("ok");
    let second = airing_get_with_anilist_base(&state, "50551", Some(&anilist.uri()))
        .await
        .expect("ok");
    assert_eq!(first, second);
    assert_eq!(second.aired, Some(2));
    // Both MockServers verify their .expect(1) on drop — the second
    // call must be served from the cache.
}

// --- batch seeding ---------------------------------------------------
// The home-rail warm used to seed airing rows one AniList request per
// pre-premiere show; seed_airing_rows_batch collapses a rail into one.

const KITSU_MAPPING_49444: &str = r#"{
    "data": { "id": "49444", "type": "anime", "attributes": { "canonicalTitle": "Kashin-tan" } },
    "included": [{
        "id": "2",
        "type": "mappings",
        "attributes": { "externalSite": "anilist/anime", "externalId": "185874" }
    }]
}"#;

const ANILIST_BATCH_BODY: &str = r#"{"data":{"Page":{"pageInfo":{"hasNextPage":false},"media":[
    {"id":207141,"status":"RELEASING","episodes":12,"airingSchedule":{"nodes":[]},
     "nextAiringEpisode":{"episode":3,"airingAt":1784215800}},
    {"id":185874,"status":"NOT_YET_RELEASED","episodes":13,"airingSchedule":{"nodes":[]},
     "nextAiringEpisode":{"episode":1,"airingAt":1784988000}}
]}}}"#;

#[tokio::test]
async fn seed_airing_rows_batch_writes_all_rows_with_one_anilist_request() {
    use wiremock::matchers::{method, path};
    let kitsu = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/50551"))
        .respond_with(
            wiremock::ResponseTemplate::new(200).set_body_string(KITSU_ANILIST_ONLY_MAPPING_BODY),
        )
        .mount(&kitsu)
        .await;
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/49444"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(KITSU_MAPPING_49444))
        .mount(&kitsu)
        .await;
    let anilist = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("POST"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(ANILIST_BATCH_BODY))
        .expect(1)
        .mount(&anilist)
        .await;
    let state = state_with_kitsu(&kitsu.uri());
    seed_airing_rows_batch(
        &state,
        &["50551".to_string(), "49444".to_string()],
        Some(&anilist.uri()),
    )
    .await;
    for (id, expected_next) in [("50551", 1_784_215_800u64), ("49444", 1_784_988_000u64)] {
        let body = crate::cache::meta_cache_get(&state.cache_pool, &format!("airing:v2:{id}"))
            .expect("cache read")
            .expect("row written");
        let status: AiringStatus = serde_json::from_str(&body).expect("parses");
        assert_eq!(status.next_airing_at, Some(expected_next));
    }
    // AniList MockServer verifies expect(1) on drop.
}

#[tokio::test]
async fn seed_airing_rows_batch_skips_shows_with_fresh_rows() {
    let kitsu = wiremock::MockServer::start().await;
    let anilist = wiremock::MockServer::start().await;
    // No mounts: a fresh row must produce zero Kitsu or AniList calls.
    let state = state_with_kitsu(&kitsu.uri());
    let row = serde_json::to_string(&AiringStatus::default()).expect("serializes");
    crate::cache::meta_cache_put(&state.cache_pool, "airing:v2:50551", &row, 3600)
        .expect("seed row");
    seed_airing_rows_batch(&state, &["50551".to_string()], Some(&anilist.uri())).await;
    assert!(kitsu
        .received_requests()
        .await
        .expect("recorded")
        .is_empty());
    assert!(anilist
        .received_requests()
        .await
        .expect("recorded")
        .is_empty());
}

#[tokio::test]
async fn a_refresh_skips_the_cached_row_and_stores_what_it_fetched() {
    // The click on an unaired tile: the cached row says one episode is
    // out, the schedule now says two. The refresh must reach AniList
    // past the row, and the next plain read must see what it stored.
    use wiremock::matchers::{method, path};
    let kitsu = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/50551"))
        .respond_with(
            wiremock::ResponseTemplate::new(200).set_body_string(KITSU_ANILIST_ONLY_MAPPING_BODY),
        )
        .mount(&kitsu)
        .await;
    let anilist = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("POST"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(ANILIST_RELEASING_BODY))
        .expect(1)
        .mount(&anilist)
        .await;
    let state = state_with_kitsu(&kitsu.uri());
    crate::cache::meta_cache_put(
        &state.cache_pool,
        "airing:v2:50551",
        r#"{"aired":1,"next_episode":null,"next_airing_at":null,"upcoming":[]}"#,
        3600,
    )
    .expect("seed");
    let fresh = airing_refresh_with_anilist_base(&state, "50551", Some(&anilist.uri()))
        .await
        .expect("ok");
    assert_eq!(fresh.aired, Some(2));
    let stored = airing_get_with_anilist_base(&state, "50551", Some("http://127.0.0.1:1"))
        .await
        .expect("served from the row the refresh wrote");
    assert_eq!(stored.aired, Some(2));
}

// --- a schedule that arrives after the availability row ---------------
// A current show's positive row written before any airing row keeps
// the ongoing day; every path that writes the airing row must cut it.

fn epoch_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn seed_positive_day(state: &AppState, kitsu_id: &str) {
    let key = crate::commands::availability::cache_key(kitsu_id, "sub");
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &key,
        r#"{"available":true,"episode_count":7}"#,
        24 * 60 * 60,
    )
    .expect("seed availability row");
}

fn row_ttl(state: &AppState, kitsu_id: &str) -> u64 {
    let conn = state.cache_pool.get().expect("conn");
    let ttl: i64 = conn
        .query_row(
            "SELECT ttl_seconds FROM meta_cache WHERE key = ?1",
            [crate::commands::availability::cache_key(kitsu_id, "sub")],
            |r| r.get(0),
        )
        .expect("row");
    u64::try_from(ttl).expect("non-negative")
}

async fn mappings_and_anilist(body: String) -> (wiremock::MockServer, wiremock::MockServer) {
    use wiremock::matchers::{method, path};
    let kitsu = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .and(path("/anime/50551"))
        .respond_with(
            wiremock::ResponseTemplate::new(200).set_body_string(KITSU_ANILIST_ONLY_MAPPING_BODY),
        )
        .mount(&kitsu)
        .await;
    let anilist = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("POST"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(body))
        .mount(&anilist)
        .await;
    (kitsu, anilist)
}

fn releasing_in_two_hours() -> String {
    let at = epoch_now() + 2 * 60 * 60;
    format!(
        r#"{{"data":{{"Media":{{"status":"RELEASING","episodes":12,
        "nextAiringEpisode":{{"episode":8,"airingAt":{at}}},"airingSchedule":null}}}}}}"#
    )
}

/// Two hours to the drop plus the provider's grace — not a day.
fn assert_cut_at_the_drop(ttl: u64) {
    assert!(ttl <= 3 * 60 * 60 + 5, "ttl {ttl}");
    assert!(ttl > 2 * 60 * 60, "ttl {ttl}");
}

#[tokio::test]
async fn a_detail_page_s_schedule_cuts_a_count_written_before_it() {
    let (kitsu, anilist) = mappings_and_anilist(releasing_in_two_hours()).await;
    let state = state_with_kitsu(&kitsu.uri());
    seed_positive_day(&state, "50551");
    airing_get_with_anilist_base(&state, "50551", Some(&anilist.uri()))
        .await
        .expect("ok");
    assert_cut_at_the_drop(row_ttl(&state, "50551"));
}

#[tokio::test]
async fn a_recheck_s_schedule_cuts_a_count_written_before_it() {
    let (kitsu, anilist) = mappings_and_anilist(releasing_in_two_hours()).await;
    let state = state_with_kitsu(&kitsu.uri());
    seed_positive_day(&state, "50551");
    airing_refresh_with_anilist_base(&state, "50551", Some(&anilist.uri()))
        .await
        .expect("ok");
    assert_cut_at_the_drop(row_ttl(&state, "50551"));
}

#[tokio::test]
async fn a_batch_seeded_schedule_cuts_a_count_written_before_it() {
    let at = epoch_now() + 2 * 60 * 60;
    let batch = format!(
        r#"{{"data":{{"Page":{{"pageInfo":{{"hasNextPage":false}},"media":[
        {{"id":207141,"status":"RELEASING","episodes":12,"airingSchedule":{{"nodes":[]}},
         "nextAiringEpisode":{{"episode":8,"airingAt":{at}}}}}]}}}}}}"#
    );
    let (kitsu, anilist) = mappings_and_anilist(batch).await;
    let state = state_with_kitsu(&kitsu.uri());
    seed_positive_day(&state, "50551");
    seed_airing_rows_batch(&state, &["50551".to_string()], Some(&anilist.uri())).await;
    assert_cut_at_the_drop(row_ttl(&state, "50551"));
}

#[tokio::test]
async fn a_batch_seeded_schedule_cuts_a_negative_written_before_it() {
    let at = epoch_now() + 2 * 60 * 60;
    let batch = format!(
        r#"{{"data":{{"Page":{{"pageInfo":{{"hasNextPage":false}},"media":[
        {{"id":207141,"status":"RELEASING","episodes":12,"airingSchedule":{{"nodes":[]}},
         "nextAiringEpisode":{{"episode":8,"airingAt":{at}}}}}]}}}}}}"#
    );
    let (kitsu, anilist) = mappings_and_anilist(batch).await;
    let state = state_with_kitsu(&kitsu.uri());
    let key = crate::commands::availability::cache_key("50551", "sub");
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &key,
        r#"{"available":false}"#,
        24 * 60 * 60,
    )
    .expect("seed negative row");
    seed_airing_rows_batch(&state, &["50551".to_string()], Some(&anilist.uri())).await;
    // Two hours to the drop plus the negative grace of three — not a day.
    let ttl = row_ttl(&state, "50551");
    assert!(ttl <= 5 * 60 * 60 + 5, "ttl {ttl}");
    assert!(ttl > 4 * 60 * 60, "ttl {ttl}");
}

#[tokio::test]
async fn a_detail_page_s_schedule_past_the_count_cuts_it_to_the_floor() {
    // AniList already points at next week's episode 9; the provider's
    // row says 7 (seed_positive_day).
    let at = epoch_now() + 6 * 24 * 60 * 60;
    let body = format!(
        r#"{{"data":{{"Media":{{"status":"RELEASING","episodes":12,
        "nextAiringEpisode":{{"episode":9,"airingAt":{at}}},"airingSchedule":null}}}}}}"#
    );
    let (kitsu, anilist) = mappings_and_anilist(body).await;
    let state = state_with_kitsu(&kitsu.uri());
    seed_positive_day(&state, "50551");
    airing_get_with_anilist_base(&state, "50551", Some(&anilist.uri()))
        .await
        .expect("ok");
    let ttl = row_ttl(&state, "50551");
    assert!(ttl <= 60 * 60 + 5, "ttl {ttl}");
}

// --- a show Kitsu maps to MAL alone -------------------------------------
// The warm's batch seed is the only schedule a current show's positive
// probe gets before it writes, so a MAL-only mapping must be seeded by
// the batch too — AniList answers `idMal_in` in the same page shape.

fn kitsu_mapping(kitsu_id: &str, mappings: &[(&str, &str)]) -> String {
    let included: Vec<serde_json::Value> = mappings
        .iter()
        .enumerate()
        .map(|(i, (site, id))| {
            serde_json::json!({
                "id": i.to_string(),
                "type": "mappings",
                "attributes": { "externalSite": site, "externalId": id }
            })
        })
        .collect();
    serde_json::json!({
        "data": { "id": kitsu_id, "type": "anime", "attributes": { "canonicalTitle": "t" } },
        "included": included,
    })
    .to_string()
}

async fn kitsu_with(shows: &[(&str, &[(&str, &str)])]) -> wiremock::MockServer {
    use wiremock::matchers::{method, path};
    let kitsu = wiremock::MockServer::start().await;
    for (kitsu_id, mappings) in shows {
        wiremock::Mock::given(method("GET"))
            .and(path(format!("/anime/{kitsu_id}")))
            .respond_with(
                wiremock::ResponseTemplate::new(200)
                    .set_body_string(kitsu_mapping(kitsu_id, mappings)),
            )
            .mount(&kitsu)
            .await;
    }
    kitsu
}

fn cached_airing_row(state: &AppState, kitsu_id: &str) -> Option<AiringStatus> {
    crate::cache::meta_cache_get(&state.cache_pool, &format!("airing:v2:{kitsu_id}"))
        .expect("cache read")
        .map(|body| serde_json::from_str(&body).expect("parses"))
}

#[tokio::test]
async fn a_batch_seeded_schedule_cuts_a_mal_only_show_s_count_written_before_it() {
    use wiremock::matchers::{body_string_contains, method};
    let kitsu = kitsu_with(&[("60001", &[("myanimelist/anime", "63403")])]).await;
    let at = epoch_now() + 2 * 60 * 60;
    let anilist = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("POST"))
        .and(body_string_contains("idMal_in"))
        .respond_with(
            wiremock::ResponseTemplate::new(200).set_body_string(format!(
                r#"{{"data":{{"Page":{{"pageInfo":{{"hasNextPage":false}},"media":[
            {{"idMal":63403,"status":"RELEASING","episodes":12,"airingSchedule":{{"nodes":[]}},
             "nextAiringEpisode":{{"episode":8,"airingAt":{at}}}}}]}}}}}}"#
            )),
        )
        .mount(&anilist)
        .await;
    let state = state_with_kitsu(&kitsu.uri());
    seed_positive_day(&state, "60001");
    seed_airing_rows_batch(&state, &["60001".to_string()], Some(&anilist.uri())).await;
    assert_eq!(
        cached_airing_row(&state, "60001").and_then(|s| s.next_airing_at),
        Some(at)
    );
    assert_cut_at_the_drop(row_ttl(&state, "60001"));
}

/// Every mapping shape at once: an AniList id, both ids, MAL alone, a
/// MAL id AniList doesn't know, and no mapping. AniList ids go in the
/// `id_in` request, MAL ids only for shows without an AniList id, and
/// the whole rail still costs two requests, not one per show.
#[tokio::test]
async fn seed_airing_rows_batch_seeds_every_mapping_shape_in_two_requests() {
    use wiremock::matchers::{body_string_contains, method};
    let kitsu = kitsu_with(&[
        ("1", &[("anilist/anime", "207141")]),
        (
            "2",
            &[("anilist/anime", "185874"), ("myanimelist/anime", "59970")],
        ),
        ("3", &[("myanimelist/anime", "63403")]),
        ("4", &[("myanimelist/anime", "11111")]),
        ("5", &[]),
    ])
    .await;
    let anilist = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("POST"))
        .and(body_string_contains("idMal_in"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(
            r#"{"data":{"Page":{"pageInfo":{"hasNextPage":false},"media":[
            {"idMal":63403,"status":"NOT_YET_RELEASED","episodes":13,"airingSchedule":{"nodes":[]},
             "nextAiringEpisode":{"episode":1,"airingAt":1784988000}}]}}}"#,
        ))
        .expect(1)
        .mount(&anilist)
        .await;
    wiremock::Mock::given(method("POST"))
        .and(body_string_contains("id_in"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(ANILIST_BATCH_BODY))
        .expect(1)
        .mount(&anilist)
        .await;
    let state = state_with_kitsu(&kitsu.uri());
    let ids: Vec<String> = ["1", "2", "3", "4", "5"].map(String::from).to_vec();
    seed_airing_rows_batch(&state, &ids, Some(&anilist.uri())).await;

    let next = |id| cached_airing_row(&state, id).and_then(|s| s.next_airing_at);
    assert_eq!(next("1"), Some(1_784_215_800));
    assert_eq!(next("2"), Some(1_784_988_000));
    assert_eq!(next("3"), Some(1_784_988_000));
    assert!(cached_airing_row(&state, "4").is_none());
    assert!(cached_airing_row(&state, "5").is_none());

    let mut variables: Vec<serde_json::Value> = anilist
        .received_requests()
        .await
        .expect("recorded")
        .iter()
        .map(|r| {
            serde_json::from_slice::<serde_json::Value>(&r.body).expect("json")["variables"].clone()
        })
        .collect();
    variables.sort_by_key(|v| v.to_string());
    assert_eq!(
        variables,
        vec![
            serde_json::json!({ "ids": [207141, 185874] }),
            serde_json::json!({ "malIds": [63403, 11111] }),
        ]
    );
}

/// Whether a show's notes hold its episodes back turns on its airing
/// row as well ([`crate::sources::notes::holds_kept`]): a schedule
/// naming a next episode lets no note hold. So writing a row that
/// changes it moves the steps route's count once the row is written:
/// here a finished show's entry kept, then a schedule naming episode 2.
#[test]
fn an_airing_row_that_changes_whether_a_note_holds_moves_the_count() {
    use std::cell::Cell;
    use std::rc::Rc;

    let state = state_with_kitsu("http://127.0.0.1:9");
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &crate::commands::kitsu::anime_detail_key("4402"),
        r#"{"status":"finished"}"#,
        3600,
    )
    .expect("the entry");
    let at_put = Rc::new(Cell::new(None));
    let seen = Rc::clone(&at_put);
    let watching = crate::cache::put_observer::observe_puts(move |key| {
        if key.starts_with(crate::cache::families::AIRING) {
            seen.set(Some(crate::sources::kept_revision::now()));
        }
    });
    let next = AiringStatus {
        aired: Some(1),
        next_episode: Some(2),
        next_airing_at: Some(4_000_000_000),
        ..AiringStatus::default()
    };
    write_airing_row(&state, "4402", &next);
    drop(watching);
    let at_put = at_put.get().expect("the row is written");
    assert!(
        crate::sources::kept_revision::now() > at_put,
        "a row that lets no note hold moves the count after it is written"
    );
}
