//! Where a show is asked for by number, as a card's check and the
//! batch read of a list of shows read it: the number and the filing,
//! with Kitsu's count, status, kind and year where its entry is kept,
//! and nothing a card does not need.

use super::*;

/// Read `ask` for a card, AniList at `anilist`.
async fn for_card(
    state: &Arc<AppState>,
    ask: &Ask<'_>,
    witnesses: &[&dyn Witness],
    anilist: &MockServer,
) -> Show {
    let on = crate::offer::mode::on_in(state).await;
    let uri = anilist.uri();
    super::super::placing::for_card_asking(state, on, ask, &CX, witnesses, Some(&uri)).await
}

async fn kept(state: &Arc<AppState>, ask: &Ask<'_>) -> Show {
    let on = crate::offer::mode::on_in(state).await;
    super::super::placing::kept(state, on, ask)
}

/// The mappings row Kitsu's answer is kept as: `mal` and `anilist`.
fn mapped_row(state: &AppState, kitsu_id: &str, mal: Option<u32>, anilist: Option<u32>) {
    let body = json!({ "mal": mal, "anilist": anilist, "cover": true });
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("{}{kitsu_id}", crate::cache::families::KITSU_EXTERNAL_IDS),
        &body.to_string(),
        3600,
    )
    .expect("seed the mappings row");
}

/// AniList's kept answer for the MyAnimeList number of its media
/// `media`: `mal`, or that it records none.
fn anilist_mal_row(state: &AppState, media: u32, mal: Option<u32>) {
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("{}{media}", crate::cache::families::ANILIST_MAL_FOR_MEDIA),
        &mal.map(|m| m.to_string()).unwrap_or_default(),
        3600,
    )
    .expect("seed AniList's number");
}

/// The filing row of `kitsu_id` on `mal`, as a full read keeps it.
fn filing_row(state: &AppState, kitsu_id: &str, mal: u32, kept: &filing::Kept) {
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &filing::key(kitsu_id, mal),
        &serde_json::to_string(kept).expect("row"),
        3600,
    )
    .expect("seed the filing");
}

#[tokio::test]
async fn a_card_reads_the_number_and_the_filing_and_nothing_else() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    bebop(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    let show = for_card(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(show.query.mal_id, Some(1));
    assert_eq!(show.query.filing, Filing::Alone);
    assert_eq!(
        show.query.numbered(1),
        Numbered::At {
            entry: 1,
            episode: 1
        }
    );
    // Kept as a full read keeps it, so the show's page reads it too.
    assert_eq!(
        kept_for(&s, "1", 1),
        Some(crate::cache::ttl::TRACKER_MAP_TTL.as_secs())
    );
    // No ceiling and no episodes: a card asks about the first
    // episode alone.
    assert_eq!(show.ceiling, Ceiling::Unknown);
    assert!(show.query.episodes.is_empty());
    assert_eq!(counts(&s), Vec::<String>::new());
}

#[tokio::test]
async fn a_card_whose_filing_is_kept_reads_no_entry_of_kitsu() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    bebop(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    filing_row(&s, "1", 1, &filing::Kept::Alone);
    let show = for_card(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(show.query.mal_id, Some(1));
    assert_eq!(show.query.filing, Filing::Alone);
    // The mappings, once: the entry is read only to work a filing out.
    assert_eq!(requests(&kitsu).await, 1);
    assert_eq!(entry_rows(&s), Vec::<String>::new());
    // And a card asked again asks nobody.
    let again = for_card(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(again, show);
    assert_eq!(requests(&kitsu).await, 1);
    assert_eq!(requests(&anilist).await, 0);
}

#[tokio::test]
async fn a_card_on_a_later_part_of_a_shared_entry_is_asked_where_its_part_begins() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 51535, &[]);
    let site = Site::holding(0, &[1, 2]);
    let part2 = for_card(&s, &ask("47132"), &[&site], &anilist).await;
    assert_eq!(part2.query.filing, Filing::Shared { lead: 1, count: 1 });
    // The part's first episode is the entry's second.
    assert_eq!(
        part2.query.numbered(1),
        Numbered::At {
            entry: 51535,
            episode: 2
        }
    );
}

#[tokio::test]
async fn a_card_for_a_show_with_no_number_is_asked_by_number_of_nobody() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "5",
        anime("5", Some(12), "2020-01-01", None, "finished"),
    )
    .await;
    let s = state_switched(&kitsu.uri(), true);
    let show = for_card(&s, &ask("5"), &[], &anilist).await;
    assert_eq!(show.query.mal_id, None);
    assert_eq!(show.query.filing, Filing::NoEntry);
}

#[tokio::test]
async fn a_card_kitsu_does_not_answer_for_is_unread() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    let show = for_card(&s, &ask("9"), &[], &anilist).await;
    assert_eq!(show, Show::unread(&ask("9")));
    assert_eq!(filing_rows(&s), []);
}

#[tokio::test]
async fn what_is_kept_is_read_asking_nobody() {
    let kitsu = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    // Nothing kept: nothing known either way.
    assert_eq!(kept(&s, &ask("1")).await, Show::unread(&ask("1")));
    // The number kept, and no filing: still unread.
    mapped_row(&s, "1", Some(1), Some(1));
    let numbered = kept(&s, &ask("1")).await;
    assert_eq!(numbered.query.filing, Filing::Unread);
    // Both kept.
    filing_row(
        &s,
        "1",
        1,
        &filing::Kept::Shared {
            lead: 2,
            count: 3,
            total: 5,
            witness: "x".to_string(),
            parts: Vec::new(),
        },
    );
    let placed = kept(&s, &ask("1")).await;
    assert_eq!(placed.query.mal_id, Some(1));
    assert_eq!(placed.query.filing, Filing::Shared { lead: 2, count: 3 });
    assert_eq!(placed.query.kitsu_id, "1");
    assert_eq!(requests(&kitsu).await, 0);
}

#[tokio::test]
async fn a_kept_number_found_through_anilist_is_read_as_kitsus_own() {
    let kitsu = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    // Kitsu maps the show to AniList's media alone, and AniList's kept
    // answer names its number.
    mapped_row(&s, "3", None, Some(30));
    assert_eq!(kept(&s, &ask("3")).await.query.filing, Filing::Unread);
    anilist_mal_row(&s, 30, Some(300));
    filing_row(&s, "3", 300, &filing::Kept::Alone);
    let placed = kept(&s, &ask("3")).await;
    assert_eq!(placed.query.mal_id, Some(300));
    assert_eq!(placed.query.filing, Filing::Alone);
    assert_eq!(requests(&kitsu).await, 0);
}

#[tokio::test]
async fn a_kept_answer_that_the_show_has_no_number_is_kept_as_no_entry() {
    let kitsu = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    mapped_row(&s, "4", None, None);
    assert_eq!(kept(&s, &ask("4")).await.query.filing, Filing::NoEntry);
    // AniList's media kept as recording no number: the same.
    mapped_row(&s, "6", None, Some(60));
    anilist_mal_row(&s, 60, None);
    assert_eq!(kept(&s, &ask("6")).await.query.filing, Filing::NoEntry);
}

/// Nobody waits on a card: the reads of where its show sits, the
/// witness asked for a shared entry's total among them, count as
/// background with AniList's gate, as the sources' answers do.
#[tokio::test]
async fn a_cards_check_reads_where_its_show_sits_in_the_background() {
    use crate::meta::anilist_gate::Class;
    use crate::sources::by_number::testing::Timed;
    let kitsu = MockServer::start().await;
    final_chapters(&kitsu).await;
    // Both parts of the entry, and not a third: the total is two.
    let site = Arc::new(Timed::upto(2));
    let mut providers = crate::provider_set::ProviderSet::for_tests().with_card_pacing(
        Duration::ZERO,
        crate::sources::by_number::pacer::CARD_BUDGET,
    );
    for id in ORDER {
        providers = providers.with_site(
            *id,
            Arc::clone(&site) as Arc<dyn crate::sources::by_number::site::Pages>,
        );
    }
    let s = crate::offer::testing::state_providing(
        &kitsu.uri(),
        crate::offer::mode::decided(true),
        providers,
    );
    anilist_records(&s, 51535, &[]);
    let on = crate::offer::mode::on_in(&s).await;
    let args = crate::commands::availability::AvailabilityArgs {
        title: "A Show".to_string(),
        mode: "sub".to_string(),
        alt_titles: Vec::new(),
        episode_count: Some(1),
        year: None,
        subtype: None,
        kitsu_id: Some("47132".to_string()),
        status: Some("finished".to_string()),
        background: true,
        bypass_cache: false,
    };
    assert_eq!(
        crate::offer::card::check(&s, on, &args).await,
        crate::offer::card::Verdict::Yes
    );
    let classes = site.classes();
    // The witnesses for the total, then the card's own ask.
    assert!(classes.len() >= 2, "{classes:?}");
    assert!(
        classes.iter().all(|c| *c == Class::Background),
        "{classes:?}"
    );
}

/// Kitsu's entry for `kitsu_id`, kept under `key` with `episodes`
/// episodes and `status`.
fn entry_row(state: &AppState, key: &str, episodes: u32, status: &str) {
    let body = json!({
        "id": "1", "episode_count": episodes, "status": status,
        "subtype": "movie", "start_date": "2012-05-16"
    });
    crate::cache::meta_cache_put(&state.cache_pool, key, &body.to_string(), 3600)
        .expect("seed the entry");
}

#[tokio::test]
async fn kitsus_kept_entry_gives_the_kept_show_its_facts() {
    let kitsu = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    let page = crate::commands::kitsu::anime_detail_key("1");
    let own = format!("{}1", crate::cache::families::FOUNDATION_ENTRY);
    // The catalogue's own copy, with no page row.
    entry_row(&s, &own, 1, "finished");
    let placed = kept(&s, &ask("1")).await;
    assert_eq!(placed.query.episode_count, Some(1));
    assert_eq!(placed.query.status.as_deref(), Some("finished"));
    assert_eq!(placed.query.subtype.as_deref(), Some("movie"));
    assert_eq!(placed.query.year, Some(2012));
    // The page's row comes first.
    entry_row(&s, &page, 12, "current");
    let placed = kept(&s, &ask("1")).await;
    assert_eq!(placed.query.episode_count, Some(12));
    assert_eq!(placed.query.status.as_deref(), Some("current"));
    assert_eq!(requests(&kitsu).await, 0);
}

#[tokio::test]
async fn a_card_read_past_nothing_kept_still_takes_the_kept_entrys_facts() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    entry_row(
        &s,
        &crate::commands::kitsu::anime_detail_key("1"),
        1,
        "finished",
    );
    // Kitsu maps nothing it answers, so the number is not read.
    let show = for_card(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(show.query.filing, Filing::Unread);
    assert_eq!(show.query.episode_count, Some(1));
    assert_eq!(show.query.status.as_deref(), Some("finished"));
}
