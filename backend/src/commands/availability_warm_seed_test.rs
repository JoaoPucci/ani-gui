//! A list's warm hands the backend every card it shows at once: a search's
//! results, a Home rail. With the video sources switch on, each of those
//! cards' checks reads which AniList media record its show's MyAnimeList
//! id, and the worker walks the cards one at a time, so their asks never
//! meet in a lane. The seed asks it for everything handed in together,
//! one page per fifty, and each check finds its answer kept. With the
//! switch off nothing reads it, and the seed does not ask it.

use super::*;

/// Kitsu answering show `80<n>`'s mappings with MAL id `n`.
struct Kitsu;

impl wiremock::Respond for Kitsu {
    fn respond(&self, request: &wiremock::Request) -> wiremock::ResponseTemplate {
        let id = request.url.path().trim_start_matches("/anime/").to_owned();
        let Some(mal) = id.strip_prefix("80").and_then(|m| m.parse::<u32>().ok()) else {
            return wiremock::ResponseTemplate::new(404);
        };
        wiremock::ResponseTemplate::new(200)
            .insert_header("content-type", "application/vnd.api+json")
            .set_body_json(serde_json::json!({
                "data": { "id": id, "type": "anime", "attributes": { "canonicalTitle": "x" } },
                "included": [{
                    "id": "1",
                    "type": "mappings",
                    "attributes": { "externalSite": "myanimelist/anime", "externalId": mal.to_string() },
                }],
            }))
    }
}

/// AniList answering any by-MAL page: media `100 + n` records MAL `n`.
struct AniList;

impl wiremock::Respond for AniList {
    fn respond(&self, request: &wiremock::Request) -> wiremock::ResponseTemplate {
        let ids = asked(&request.body).unwrap_or_default();
        let media: Vec<_> = ids
            .iter()
            .map(|m| serde_json::json!({ "id": 100 + m, "idMal": m }))
            .collect();
        wiremock::ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "data": { "Page": { "pageInfo": { "hasNextPage": false }, "media": media } }
        }))
    }
}

/// The MAL ids a grouping page names.
fn asked(body: &[u8]) -> Option<Vec<u32>> {
    if !String::from_utf8_lossy(body).contains("MediaIdsByMals") {
        return None;
    }
    let body: serde_json::Value = serde_json::from_slice(body).ok()?;
    let vars = body.get("variables")?;
    vars.get("malIds")
        .or_else(|| vars.get("idMals"))?
        .as_array()?
        .iter()
        .map(|v| v.as_u64().and_then(|v| u32::try_from(v).ok()))
        .collect()
}

async fn serve(respond: impl wiremock::Respond + 'static, http: &str) -> wiremock::MockServer {
    let server = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::method(http))
        .respond_with(respond)
        .mount(&server)
        .await;
    server
}

async fn grouping_pages(server: &wiremock::MockServer) -> Vec<Vec<u32>> {
    server
        .received_requests()
        .await
        .unwrap_or_default()
        .iter()
        .filter_map(|r| asked(&r.body))
        .collect()
}

/// Wait, up to five seconds, until every one of `mals` has its grouping
/// answer kept: the warm hands the read to a task of its own.
async fn until_kept(state: &AppState, mals: impl IntoIterator<Item = u32> + Clone) {
    let kept = || {
        mals.clone().into_iter().all(|mal| {
            matches!(
                crate::cache::meta_cache_get(
                    &state.cache_pool,
                    &format!(
                        "{}{mal}",
                        crate::cache::families::ANILIST_MEDIA_RECORDING_MAL
                    )
                ),
                Ok(Some(_))
            )
        })
    };
    let until = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
    while !kept() {
        assert!(
            tokio::time::Instant::now() < until,
            "the grouping was never kept"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
}

/// A search's card for Kitsu's show `id`, as its warm hands it in.
fn card(id: &str) -> AvailabilityArgs {
    serde_json::from_value(serde_json::json!({
        "title": "A Show", "mode": "sub", "kitsu_id": id, "status": "finished",
    }))
    .expect("args")
}

#[tokio::test]
async fn a_lists_cards_handed_in_together_have_their_grouping_asked_in_one_page() {
    let kitsu = serve(Kitsu, "GET").await;
    let anilist = serve(AniList, "POST").await;
    let state = crate::offer::testing::state_switched(&kitsu.uri(), true);
    let base = anilist.uri();
    let cards: Vec<AvailabilityArgs> = (1..=20).map(|n| card(&format!("80{n}"))).collect();
    seed_reads(&state, &cards, Some(&base)).await;
    until_kept(&state, 1..=20).await;
    assert_eq!(
        grouping_pages(&anilist).await,
        [(1..=20).collect::<Vec<u32>>()],
        "twenty cards, one page"
    );
    for n in 1..=20 {
        let got = crate::commands::anilist_ids::media_ids_recording_mal(&state, n, Some(&base))
            .await
            .expect("answered");
        assert_eq!(got, [100 + n], "MAL {n}");
    }
    assert_eq!(
        grouping_pages(&anilist).await.len(),
        1,
        "a check asked again"
    );
}

#[tokio::test]
async fn past_fifty_cards_the_seed_asks_a_page_per_fifty() {
    let kitsu = serve(Kitsu, "GET").await;
    let anilist = serve(AniList, "POST").await;
    let state = crate::offer::testing::state_switched(&kitsu.uri(), true);
    let base = anilist.uri();
    let cards: Vec<AvailabilityArgs> = (1..=60).map(|n| card(&format!("80{n}"))).collect();
    seed_reads(&state, &cards, Some(&base)).await;
    until_kept(&state, 1..=60).await;
    let mut pages = grouping_pages(&anilist).await;
    for page in &mut pages {
        page.sort_unstable();
    }
    assert_eq!(
        pages,
        [(1..=50).collect::<Vec<u32>>(), (51..=60).collect()],
        "sixty cards, a page of fifty and one of ten"
    );
}

#[tokio::test]
async fn with_the_switch_off_the_seed_asks_no_grouping() {
    let kitsu = serve(Kitsu, "GET").await;
    let anilist = serve(AniList, "POST").await;
    let state = crate::offer::testing::state_switched(&kitsu.uri(), false);
    let base = anilist.uri();
    let cards: Vec<AvailabilityArgs> = (1..=5).map(|n| card(&format!("80{n}"))).collect();
    seed_reads(&state, &cards, Some(&base)).await;
    assert_eq!(grouping_pages(&anilist).await, Vec::<Vec<u32>>::new());
}

#[tokio::test]
async fn the_worker_goes_on_to_its_checks_while_the_grouping_waits_for_a_turn() {
    // The grouping read takes AniList's spare turns and may wait up to a
    // minute for one. The worker checks its cards one at a time after
    // the seed, and each check shares the read still out, so the seed
    // hands the read on rather than hold the worker for it.
    let kitsu = serve(Kitsu, "GET").await;
    let anilist = serve(AniList, "POST").await;
    let state = crate::offer::testing::state_switched(&kitsu.uri(), true);
    let base = anilist.uri();
    let _gate =
        crate::meta::anilist_gate::share_for_tests(&base, crate::meta::anilist_gate::ANILIST);
    // A request waiting for its turn, which a spare one stands back for.
    let waiting = crate::meta::anilist_gate::place(&base);
    let cards: Vec<AvailabilityArgs> = (1..=5).map(|n| card(&format!("80{n}"))).collect();
    tokio::time::timeout(
        std::time::Duration::from_secs(5),
        seed_reads(&state, &cards, Some(&base)),
    )
    .await
    .expect("the seed held the worker for its grouping read");
    assert!(
        grouping_pages(&anilist).await.is_empty(),
        "not its turn yet"
    );
    drop(waiting);
    until_kept(&state, 1..=5).await;
    assert_eq!(
        grouping_pages(&anilist).await,
        [(1..=5).collect::<Vec<u32>>()]
    );
}
