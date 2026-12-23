//! Who is filed on a MyAnimeList entry, once settled (every mapping
//! listed, every part counted and ended), is kept as long as a settled
//! filing (thirty days), so a launch does not ask it again of AniList
//! and Kitsu for every show it checks; a day before then. A part Kitsu maps to the entry
//! after the row was kept is not in it, and the row cannot speak for
//! that part: its own read asks afresh.

use super::*;

/// The key of the row keeping who is filed on entry `mal`.
fn owners_key(mal: u32) -> String {
    format!("{}m{mal}", crate::cache::families::FOUNDATION_SHARING)
}

/// How long the row keeping who is filed on `mal` lives, in seconds.
fn owners_kept_for(state: &AppState, mal: u32) -> Option<u64> {
    crate::cache::meta_cache_row(&state.cache_pool, &owners_key(mal))
        .expect("row")
        .map(|row| row.ttl_seconds)
}

/// How many times Kitsu was asked for the mappings to MAL `mal`.
async fn mapping_reads(server: &MockServer, mal: u32) -> usize {
    server
        .received_requests()
        .await
        .unwrap_or_default()
        .iter()
        .filter(|r| r.url.path() == "/mappings")
        .filter(|r| {
            r.url
                .query_pairs()
                .any(|(k, v)| k == "filter[externalId]" && v == mal.to_string())
        })
        .count()
}

#[tokio::test]
async fn who_is_filed_on_an_entry_is_kept_thirty_days() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    bebop(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    let show = read(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(show.query.filing, Filing::Alone);
    assert_eq!(owners_kept_for(&s, 1), Some(30 * DAY));
}

/// A day, in seconds: how long a row is kept that may change soon.
const DAY: u64 = 24 * 60 * 60;

#[tokio::test]
async fn who_is_filed_is_kept_thirty_days_once_every_part_has_finished() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    read(&s, &ask("46038"), &[&Site::holding(0, &[1, 2])], &anilist).await;
    assert_eq!(owners_kept_for(&s, 51535), Some(30 * DAY));
}

#[tokio::test]
async fn who_is_filed_is_kept_a_day_while_another_part_has_no_count_or_end() {
    // The row keeps the other parts' counts and dates, which the
    // filing sums: a part still airing changes them within days.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "46038",
        anime("46038", Some(1), "2023-03-03", Some(51535), "finished"),
    )
    .await;
    let airing = serde_json::json!({
        "data": [
            { "id": "m46038", "type": "mappings",
              "relationships": { "item": { "data": { "type": "anime", "id": "46038" } } } },
            { "id": "m47132", "type": "mappings",
              "relationships": { "item": { "data": { "type": "anime", "id": "47132" } } } },
        ],
        "included": [
            { "id": "46038", "type": "anime", "attributes": {
                "canonicalTitle": "Show 46038", "titles": {}, "abbreviatedTitles": [],
                "episodeCount": 1, "startDate": "2023-03-03", "endDate": "2023-03-03",
                "subtype": "special" } },
            { "id": "47132", "type": "anime", "attributes": {
                "canonicalTitle": "Show 47132", "titles": {}, "abbreviatedTitles": [],
                "episodeCount": null, "startDate": "2023-11-04", "endDate": null,
                "subtype": "special" } },
        ],
        "meta": { "count": 2 },
    });
    kitsu_entry(
        &kitsu,
        "47132",
        anime("47132", None, "2023-11-04", Some(51535), "current"),
    )
    .await;
    kitsu_mapped(&kitsu, 51535, airing.to_string()).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    read(&s, &ask("46038"), &[&Site::holding(0, &[1, 2])], &anilist).await;
    assert_eq!(owners_kept_for(&s, 51535), Some(DAY));
}

#[tokio::test]
async fn who_is_filed_is_kept_a_day_when_kitsu_did_not_list_every_mapping() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "46038",
        anime("46038", Some(1), "2023-03-03", Some(51535), "finished"),
    )
    .await;
    kitsu_mapped(&kitsu, 51535, mapped_of(&[("46038", 1, "2023-03-03")], 3)).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    read(&s, &ask("46038"), &[&Site::holding(0, &[1, 2])], &anilist).await;
    assert_eq!(owners_kept_for(&s, 51535), Some(DAY));
}

#[tokio::test]
async fn a_part_mapped_to_the_entry_after_its_owners_were_kept_reads_them_afresh() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "46038",
        anime("46038", Some(1), "2023-03-03", Some(51535), "finished"),
    )
    .await;
    kitsu_entry(
        &kitsu,
        "47132",
        anime("47132", Some(1), "2023-11-04", Some(51535), "finished"),
    )
    .await;
    // When the first part is read, Kitsu maps only it to the entry; the
    // second is mapped by the time it is read.
    Mock::given(method("GET"))
        .and(path("/mappings"))
        .and(query_param("filter[externalId]", "51535"))
        .respond_with(ResponseTemplate::new(200).set_body_string(mapped(&[(
            "46038",
            1,
            "2023-03-03",
        )])))
        .up_to_n_times(1)
        .mount(&kitsu)
        .await;
    kitsu_mapped(
        &kitsu,
        51535,
        mapped(&[("46038", 1, "2023-03-03"), ("47132", 1, "2023-11-04")]),
    )
    .await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    let site = Site::holding(0, &[1, 2]);
    let part1 = read(&s, &ask("46038"), &[&site], &anilist).await;
    assert_eq!(part1.query.filing, Filing::Alone, "alone when it was read");
    assert_eq!(mapping_reads(&kitsu, 51535).await, 1);
    let part2 = read(&s, &ask("47132"), &[&site], &anilist).await;
    assert_eq!(
        mapping_reads(&kitsu, 51535).await,
        2,
        "the kept owners did not list the part, and were read again"
    );
    assert_eq!(part2.query.filing, Filing::Shared { lead: 1, count: 1 });
}

#[tokio::test]
async fn a_part_the_kept_owners_list_reads_them_from_the_row() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    let site = Site::holding(0, &[1, 2]);
    read(&s, &ask("47132"), &[&site], &anilist).await;
    assert_eq!(mapping_reads(&kitsu, 51535).await, 1);
    let part1 = read(&s, &ask("46038"), &[&site], &anilist).await;
    assert_eq!(part1.query.filing, Filing::Shared { lead: 0, count: 1 });
    assert_eq!(
        mapping_reads(&kitsu, 51535).await,
        1,
        "the row listed the part: nothing asked again"
    );
}

/// AniList answering every request with `status`, saying to come back
/// in `retry_after` seconds when it gives one.
async fn anilist_answering(status: u16, retry_after: Option<u64>) -> MockServer {
    let server = MockServer::start().await;
    let mut answer = ResponseTemplate::new(status).set_body_string("{}");
    if let Some(secs) = retry_after {
        answer = answer.insert_header("retry-after", secs.to_string());
    }
    Mock::given(method("POST"))
        .respond_with(answer)
        .mount(&server)
        .await;
    server
}

/// `read` as a card's check makes it: background work.
async fn card_read(state: &Arc<AppState>, ask: &Ask<'_>, anilist: &MockServer) -> Show {
    crate::meta::anilist_gate::in_background(read(state, ask, &[], anilist)).await
}

#[tokio::test]
async fn a_refused_read_of_who_is_filed_is_not_asked_again_before_its_retry_after() {
    let kitsu = MockServer::start().await;
    bebop(&kitsu).await;
    let anilist = anilist_answering(429, Some(120)).await;
    let s = state_switched(&kitsu.uri(), true);
    let first = card_read(&s, &ask("1"), &anilist).await;
    assert_eq!(first.query.filing, Filing::Unread, "refused: not read");
    let asked = (requests(&anilist).await, mapping_reads(&kitsu, 1).await);
    assert!(asked.0 > 0, "AniList was asked");
    // The next card check, of this launch or the next, inside the two
    // minutes AniList asked for.
    let again = card_read(&s, &ask("1"), &anilist).await;
    assert_eq!(again.query.filing, Filing::Unread);
    assert_eq!(
        (requests(&anilist).await, mapping_reads(&kitsu, 1).await),
        asked,
        "asked again before AniList's retry-after"
    );
    assert!(filing_rows(&s).is_empty(), "a refusal files nothing");
}

#[tokio::test]
async fn a_card_checks_refusal_is_not_handed_to_a_read_the_viewer_waits_on() {
    // The gate turns a card's check away when the background share is
    // spent, saying when to come back; a show page or a play asks in
    // the viewer's share, which that refusal says nothing about.
    let kitsu = MockServer::start().await;
    bebop(&kitsu).await;
    let anilist = anilist_answering(429, Some(120)).await;
    let s = state_switched(&kitsu.uri(), true);
    card_read(&s, &ask("1"), &anilist).await;
    let asked = requests(&anilist).await;
    read(&s, &ask("1"), &[], &anilist).await;
    assert!(
        requests(&anilist).await > asked,
        "a show page's read was turned away by a card check's refusal"
    );
}

#[tokio::test]
async fn a_refusal_of_a_read_the_viewer_waits_on_is_not_remembered() {
    let kitsu = MockServer::start().await;
    bebop(&kitsu).await;
    let anilist = anilist_answering(429, Some(120)).await;
    let s = state_switched(&kitsu.uri(), true);
    read(&s, &ask("1"), &[], &anilist).await;
    let asked = requests(&anilist).await;
    card_read(&s, &ask("1"), &anilist).await;
    assert!(
        requests(&anilist).await > asked,
        "a card check was turned away by a show page's refusal"
    );
}

#[tokio::test]
async fn a_read_of_who_is_filed_that_failed_otherwise_is_asked_again() {
    let kitsu = MockServer::start().await;
    bebop(&kitsu).await;
    let anilist = anilist_answering(500, None).await;
    let s = state_switched(&kitsu.uri(), true);
    let first = read(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(first.query.filing, Filing::Unread);
    let asked = requests(&anilist).await;
    read(&s, &ask("1"), &[], &anilist).await;
    assert!(
        requests(&anilist).await > asked,
        "a failure with no time to wait keeps nothing"
    );
}

#[tokio::test]
async fn a_refusal_of_who_is_filed_is_remembered_no_more_than_five_minutes() {
    let kitsu = MockServer::start().await;
    bebop(&kitsu).await;
    let anilist = anilist_answering(429, Some(3600)).await;
    let s = state_switched(&kitsu.uri(), true);
    card_read(&s, &ask("1"), &anilist).await;
    let refused = format!("{}r1", crate::cache::families::FOUNDATION_SHARING);
    let kept = crate::cache::meta_cache_row(&s.cache_pool, &refused)
        .expect("row")
        .map(|row| row.ttl_seconds);
    assert_eq!(kept, Some(300), "AniList asked for an hour");
}

#[tokio::test]
async fn a_card_checks_anilist_reads_take_the_spare_turns() {
    // Kitsu maps the show to AniList's media 146984 alone: a card's
    // check reads its MyAnimeList number from AniList before it reads
    // who is filed on that entry. Like the grouping read, that read
    // takes the gate's spare turns, behind the stills and banners the
    // screen shows; the viewer's own check keeps the viewer's turns.
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({ "data": { "Media": { "idMal": 51535 } } })),
        )
        .mount(&anilist)
        .await;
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
    let gate = crate::meta::anilist_gate::share_for_tests(
        &anilist.uri(),
        crate::meta::anilist_gate::ANILIST,
    );
    let show = card_read(&s, &ask("46038"), &anilist).await;
    assert_eq!(show.query.mal_id, Some(51535));
    let classes = gate.let_go();
    assert!(!classes.is_empty(), "AniList was asked for the number");
    assert!(
        classes
            .iter()
            .all(|c| *c == crate::meta::anilist_gate::Class::Spare),
        "{classes:?}"
    );
}
