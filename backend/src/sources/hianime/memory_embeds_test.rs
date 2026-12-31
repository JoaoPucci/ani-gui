//! The pages hianime's rows embed for an episode, as a check reads
//! them: from the rows hianime's memory kept, and, with its site open
//! and nothing kept, asked of its site once for that episode alone.
//! Recorded fixtures only: Pokemon Black and White 2's film, whose two
//! rows both embed the second source asked by number's page by number.

use std::sync::Arc;

use super::memory;
use crate::app::AppState;
use crate::commands::availability::{check_availability, AvailabilityArgs};
use crate::commands::listing_picked::{CopyRead, Picked};
use crate::error::AniError;
use crate::offer::mode::{decided, on_in};
use crate::offer::testing::{state_providing, NOWHERE};
use crate::provider_set::ProviderSet;
use crate::scraper::embed_hosts::servers::ServerEmbed;
use crate::scraper::provider::{BrowseHit, EpisodeRef, ProviderId};
use crate::scraper::table_provider::{Answer, Asked, TableProvider};
use crate::scratch::Scratch;
use crate::sources::registry::memory::testing::page_on;
use crate::sources::{registry, Audio, Cx, Filing, RequestClass, ShowQuery, SiteAccess, SourceId};

const KITSU: &str = "7083";
const TITLE: &str = "Pokemon Black and White 2: Introduction Movie";
const SLUG: &str = "pokemon-black-and-white-2-introduction-movie-701";
const EPISODE_ID: u64 = 7011;

/// The film's first row: the second source asked by number's page by
/// number for it.
fn hd_1() -> String {
    page_on(1, "stream/mal/14123/1/sub")
}

/// Its backup row, the same page with `?s=backup`.
fn backup() -> String {
    page_on(1, "stream/mal/14123/1/sub?s=backup")
}

fn server(mode: &str, name: &str, url: &str) -> ServerEmbed {
    ServerEmbed {
        mode: mode.to_string(),
        name: name.to_string(),
        embed_url: url.to_string(),
    }
}

/// The episode's rows as hianime lists them: the first row, a dub row
/// never read for sub, and the backup.
fn rows() -> Vec<ServerEmbed> {
    vec![
        server("sub", "HD-1", &hd_1()),
        server("dub", "HD-1", &page_on(1, "stream/mal/14123/1/dub")),
        server("sub", "HD-2", &backup()),
    ]
}

fn listing() -> Vec<EpisodeRef> {
    vec![EpisodeRef {
        id: EPISODE_ID,
        number: 1,
        number2: None,
        former_tag: None,
        title: None,
    }]
}

/// hianime listing the film once; its episode answers `mode` to the
/// mode question, and lists its rows when `with_rows`.
fn site(mode: Answer<bool>, with_rows: bool) -> Arc<TableProvider> {
    let table = TableProvider::new()
        .answering_as(ProviderId::Hianime)
        .hits(
            TITLE,
            vec![BrowseHit {
                slug: SLUG.to_string(),
                title: TITLE.to_string(),
                kind: None,
                jname: None,
            }],
        )
        .listing(701, listing())
        .mode(EPISODE_ID, "sub", mode);
    Arc::new(if with_rows {
        table.rows(EPISODE_ID, rows())
    } else {
        table
    })
}

fn state(table: &Arc<TableProvider>) -> Scratch<Arc<AppState>> {
    state_providing(
        NOWHERE,
        decided(true),
        ProviderSet::listing(vec![ProviderId::Hianime]).with_stub(Arc::clone(table)),
    )
}

fn args() -> AvailabilityArgs {
    serde_json::from_value(serde_json::json!({
        "title": TITLE,
        "mode": "sub",
        "kitsu_id": KITSU,
    }))
    .expect("args")
}

fn show() -> ShowQuery {
    ShowQuery {
        kitsu_id: KITSU.to_string(),
        title: TITLE.to_string(),
        aliases: Vec::new(),
        mal_id: Some(14123),
        episode_count: Some(1),
        year: None,
        subtype: None,
        status: Some("finished".to_string()),
        filing: Filing::Alone,
        episodes: Vec::new(),
    }
}

const fn cx(site: SiteAccess) -> Cx {
    Cx {
        class: RequestClass::CardCheck,
        site,
    }
}

async fn embeds(state: &Arc<AppState>, site: SiteAccess, episode: u32) -> Option<Vec<String>> {
    let hianime = registry::source(SourceId::Hianime, state).expect("hianime");
    hianime
        .embeds(&cx(site), &show(), Audio::Sub, episode)
        .await
}

/// Keep hianime's listing of the film as a read that read no rows
/// would, so its rows are not kept.
async fn listing_kept(state: &Arc<AppState>) {
    let episodes = listing();
    let picked = Picked {
        provider: ProviderId::Hianime,
        copies: vec![CopyRead {
            kind: None,
            key: format!("hianime:{SLUG}"),
            title: TITLE,
            episodes: &episodes,
            unread_past: None,
        }],
        unread_past: None,
        rows: Vec::new(),
    };
    memory::learn(&state.cache_pool, on_in(state).await, KITSU, &picked, None);
}

fn rows_asked(table: &TableProvider) -> usize {
    table.count(|asked| matches!(asked, Asked::Mode(EPISODE_ID, _)))
}

#[tokio::test]
async fn the_rows_the_check_sampled_are_read_with_nothing_asked() {
    let table = site(true.into(), true);
    let state = state(&table);
    check_availability(&state, &args()).await.expect("checked");
    let asked = table.asked().len();
    for site in [SiteAccess::Closed, SiteAccess::Open] {
        let pages = embeds(&state, site, 1).await;
        assert_eq!(pages, Some(vec![hd_1(), backup()]));
    }
    assert_eq!(table.asked().len(), asked);
}

#[tokio::test]
async fn an_episode_the_listing_does_not_list_names_nothing() {
    let table = site(true.into(), true);
    let state = state(&table);
    check_availability(&state, &args()).await.expect("checked");
    let asked = table.asked().len();
    assert_eq!(embeds(&state, SiteAccess::Open, 2).await, None);
    assert_eq!(table.asked().len(), asked);
}

#[tokio::test]
async fn with_no_rows_kept_the_site_is_asked_once_and_the_rows_are_kept() {
    let table = site(true.into(), true);
    let state = state(&table);
    listing_kept(&state).await;
    let pages = embeds(&state, SiteAccess::Open, 1).await;
    assert_eq!(pages, Some(vec![hd_1(), backup()]));
    assert_eq!(rows_asked(&table), 1);
    let kept = memory::episode(&state.cache_pool, KITSU, &format!("hianime:{SLUG}"), "1");
    assert!(kept.is_some(), "the rows read are kept");
    embeds(&state, SiteAccess::Open, 1).await;
    assert_eq!(rows_asked(&table), 1, "kept rows are not asked again");
}

#[tokio::test]
async fn with_the_site_closed_nothing_kept_names_nothing_and_nothing_is_asked() {
    let table = site(true.into(), true);
    let state = state(&table);
    listing_kept(&state).await;
    assert_eq!(embeds(&state, SiteAccess::Closed, 1).await, None);
    assert_eq!(table.asked(), []);
}

#[tokio::test]
async fn nothing_kept_of_the_show_names_nothing_and_asks_nothing() {
    let table = site(true.into(), true);
    let state = state(&table);
    assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
    assert_eq!(table.asked(), []);
}

/// The site answers the ask, with no rows: nothing is named, and the
/// next check within the hour does not ask again.
#[tokio::test]
async fn an_answer_with_no_rows_names_nothing_and_is_not_repeated_within_the_hour() {
    let table = site(Answer::fails(|| AniError::Upstream { status: 404 }), false);
    let state = state(&table);
    listing_kept(&state).await;
    assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
    assert_eq!(rows_asked(&table), 1);
    assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
    assert_eq!(rows_asked(&table), 1);
}

/// What keeps that ask from being repeated is one row for the episode,
/// kept for an hour.
#[tokio::test]
async fn an_answer_with_no_rows_is_remembered_for_an_hour() {
    let table = site(Answer::fails(|| AniError::Upstream { status: 404 }), false);
    let state = state(&table);
    listing_kept(&state).await;
    assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
    let kept: Vec<u64> = crate::cache::meta_cache_entries_prefix(
        &state.cache_pool,
        crate::cache::families::SOURCE_EMBEDS_ASKED,
    )
    .expect("the cache reads")
    .into_iter()
    .map(|(key, _)| {
        crate::cache::meta_cache_row(&state.cache_pool, &key)
            .expect("the cache reads")
            .expect("the row")
            .ttl_seconds
    })
    .collect();
    assert_eq!(kept, [60 * 60]);
}

/// The ask fails without an answer about the rows: the site did not
/// answer, ran out of time, or the gate sent nothing. Nothing is named
/// and nothing kept of it, so the next check asks again.
#[tokio::test]
async fn an_ask_with_no_answer_is_asked_again() {
    let cases: [fn() -> AniError; 4] = [
        || AniError::Network,
        || AniError::Timeout,
        || AniError::GateRefused,
        || AniError::Upstream { status: 503 },
    ];
    for failed in cases {
        let table = site(Answer::fails(failed), false);
        let state = state(&table);
        listing_kept(&state).await;
        assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
        assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
        assert_eq!(rows_asked(&table), 2, "{:?}", failed());
    }
}

/// A listing an earlier version kept has no episode ids: nothing can be
/// asked for, and nothing is.
#[tokio::test]
async fn a_listing_kept_with_no_ids_asks_nothing() {
    let table = site(true.into(), true);
    let state = state(&table);
    listing_kept(&state).await;
    let mut kept = memory::listing(&state.cache_pool, KITSU).expect("kept");
    for copy in &mut kept.copies {
        copy.ids.clear();
    }
    let key = format!(
        "{}{}:{KITSU}",
        crate::cache::families::SOURCE_MEMORY,
        super::DESCRIPTOR.id.label()
    );
    let body = serde_json::to_string(&kept).expect("json");
    crate::cache::meta_cache_put(&state.cache_pool, &key, &body, u64::MAX).expect("kept");
    assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
    assert_eq!(table.asked(), []);
}

/// The whole card check on recorded fixtures: hianime's check walks the
/// film's listing, the sources asked by number stood in holding another
/// entry, and the card is a no from the rows the walk's own mode
/// question read, with nothing more asked.
#[tokio::test]
async fn the_card_says_no_to_the_film_from_the_rows_its_own_check_sampled() {
    use crate::sources::by_number::testing::StoodIn;
    use crate::sources::registry::ORDER;
    let table = site(true.into(), true);
    let elsewhere = || Arc::new(StoodIn::holding(1, [1]));
    let providers = ProviderSet::listing(vec![ProviderId::Hianime])
        .with_stub(Arc::clone(&table))
        .with_site(ORDER[0], elsewhere())
        .with_site(ORDER[1], elsewhere())
        .with_card_pacing(std::time::Duration::ZERO, std::time::Duration::from_secs(5));
    let state = state_providing(NOWHERE, decided(true), providers);
    let on = on_in(&state).await;
    let seated = crate::offer::standing::seated_for_cards(&state, on);
    let got =
        crate::offer::card::traverse_in(&state.cache_pool, &show(), Audio::Sub, &seated).await;
    assert_eq!(got, crate::offer::card::Verdict::No);
    assert_eq!(
        rows_asked(&table),
        1,
        "the walk's own mode question read the rows"
    );
}

/// The ask is cut off at its time, which it may have spent waiting its
/// turn: nothing is kept of it, and the next check asks again.
#[tokio::test(start_paused = true)]
async fn a_cut_off_ask_names_nothing_and_is_asked_again() {
    let table = Arc::new(
        Arc::into_inner(site(true.into(), true))
            .expect("one")
            .stalling(),
    );
    let state = state(&table);
    listing_kept(&state).await;
    assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
    assert_eq!(rows_asked(&table), 1);
    assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
    assert_eq!(rows_asked(&table), 2);
}

/// Two checks asking for the same rows at once ask once: the second
/// names nothing at once, and the next check reads what the first kept.
#[tokio::test]
async fn two_checks_at_once_ask_once() {
    let (hold, gate) = crate::held::gate();
    let table = Arc::new(
        Arc::into_inner(site(true.into(), true))
            .expect("one")
            .holding(hold),
    );
    let state = state(&table);
    listing_kept(&state).await;
    let first = {
        let state = Arc::clone(&state);
        tokio::spawn(async move { embeds(&state, SiteAccess::Open, 1).await })
    };
    gate.asked().await;
    let second = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        embeds(&state, SiteAccess::Open, 1),
    )
    .await;
    assert_eq!(second, Ok(None), "the second check names nothing at once");
    gate.release();
    assert_eq!(first.await.expect("joined"), Some(vec![hd_1(), backup()]));
    assert_eq!(
        embeds(&state, SiteAccess::Open, 1).await,
        Some(vec![hd_1(), backup()])
    );
    assert_eq!(rows_asked(&table), 1);
}

/// What the site answers counts in hianime's health when a viewer
/// waits on the ask: a site that does not answer it is down. A card's
/// check and a play the app prepares have nobody waiting on them, and
/// rest nothing.
#[tokio::test]
async fn a_site_that_does_not_answer_the_ask_is_down_for_a_viewer_and_rests_nothing_for_a_card_or_a_prepared_play(
) {
    let table = site(Answer::fails(|| AniError::Network), false);
    let state = state(&table);
    listing_kept(&state).await;
    assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
    let health = crate::sources::health::kept(&state.cache_pool, SourceId::Hianime);
    assert_eq!(health, crate::sources::health::Health::default());
    // A play the app prepares has nobody waiting on it either.
    let prepared = Cx {
        class: RequestClass::Preparing,
        site: SiteAccess::Open,
    };
    let hianime = registry::source(SourceId::Hianime, &state).expect("hianime");
    assert_eq!(
        hianime.embeds(&prepared, &show(), Audio::Sub, 1).await,
        None
    );
    let health = crate::sources::health::kept(&state.cache_pool, SourceId::Hianime);
    assert_eq!(health, crate::sources::health::Health::default());
    let viewer = Cx {
        class: RequestClass::ShowPage,
        site: SiteAccess::Open,
    };
    let named = hianime.embeds(&viewer, &show(), Audio::Sub, 1).await;
    assert_eq!(named, None);
    let health = crate::sources::health::kept(&state.cache_pool, SourceId::Hianime);
    assert!(
        matches!(health, crate::sources::health::Health::Down { .. }),
        "{health:?}"
    );
}

/// With the rollout switch off, nothing is asked, whatever hianime's
/// memory holds.
#[tokio::test]
async fn with_the_switch_off_nothing_is_asked_or_kept() {
    let on_table = site(true.into(), true);
    let on = state(&on_table);
    listing_kept(&on).await;
    let key = format!(
        "{}{}:{KITSU}",
        crate::cache::families::SOURCE_MEMORY,
        super::DESCRIPTOR.id.label()
    );
    let body = crate::cache::meta_cache_get(&on.cache_pool, &key)
        .expect("read")
        .expect("kept");
    let table = site(Answer::fails(|| AniError::Network), false);
    let off = state_providing(
        NOWHERE,
        decided(false),
        ProviderSet::listing(vec![ProviderId::Hianime]).with_stub(Arc::clone(&table)),
    );
    crate::cache::meta_cache_put(&off.cache_pool, &key, &body, u64::MAX).expect("kept");
    assert_eq!(embeds(&off, SiteAccess::Open, 1).await, None);
    assert_eq!(table.asked(), []);
}

/// A card's ask that runs out of time may never have left the app's own
/// pacing: hianime's health is not told of it, as for any paced request.
#[tokio::test]
async fn a_paced_ask_out_of_time_leaves_hianime_up() {
    let table = site(Answer::fails(|| AniError::Timeout), false);
    let state = state(&table);
    listing_kept(&state).await;
    assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
    let health = crate::sources::health::kept(&state.cache_pool, SourceId::Hianime);
    assert!(
        matches!(health, crate::sources::health::Health::Up { .. }),
        "{health:?}"
    );
}

/// The gate refused the ask, so nothing reached the site: hianime's
/// health is not told of it.
#[tokio::test]
async fn a_refused_ask_tells_hianimes_health_nothing() {
    let table = site(Answer::fails(|| AniError::GateRefused), false);
    let state = state(&table);
    listing_kept(&state).await;
    crate::sources::health::record(
        &state.cache_pool,
        SourceId::Hianime,
        crate::sources::health::Outcome::Failed(crate::sources::health::Failure::InARow),
        crate::sources::facts::now(),
    );
    let before = crate::sources::health::kept(&state.cache_pool, SourceId::Hianime);
    assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
    assert_eq!(
        crate::sources::health::kept(&state.cache_pool, SourceId::Hianime),
        before
    );
}

/// The uncensored copy's id of the film's one episode.
const UNCENSORED_ID: u64 = 7012;

/// The uncensored copy's row: a page in a site's own numbering.
fn uncensored_row() -> String {
    page_on(0, "stream/s-2/145162/sub")
}

/// Keep hianime's listing of the film in two copies, standard then
/// uncensored, with the rows of `read`: each an episode id and its
/// rows.
async fn two_copies_kept(state: &Arc<AppState>, read: Vec<(u64, Vec<ServerEmbed>)>) {
    use crate::commands::play_native_versions::VersionKind;
    let standard = listing();
    let uncensored = vec![EpisodeRef {
        id: UNCENSORED_ID,
        ..listing()[0].clone()
    }];
    let picked = Picked {
        provider: ProviderId::Hianime,
        copies: vec![
            CopyRead {
                kind: Some(VersionKind::Standard),
                key: format!("hianime:{SLUG}"),
                title: TITLE,
                episodes: &standard,
                unread_past: None,
            },
            CopyRead {
                kind: Some(VersionKind::Uncensored),
                key: format!("hianime:{SLUG}-uncensored"),
                title: TITLE,
                episodes: &uncensored,
                unread_past: None,
            },
        ],
        unread_past: None,
        rows: read,
    };
    memory::learn(&state.cache_pool, on_in(state).await, KITSU, &picked, None);
}

/// A show in two copies names the pages every copy's rows embed for
/// the episode: the uncensored copy's own row stands beside the
/// standard copy's pages by number.
#[tokio::test]
async fn every_copy_that_lists_the_episode_names_its_pages() {
    let table = site(true.into(), true);
    let state = state(&table);
    two_copies_kept(
        &state,
        vec![
            (EPISODE_ID, rows()),
            (
                UNCENSORED_ID,
                vec![server("sub", "HD-1", &uncensored_row())],
            ),
        ],
    )
    .await;
    assert_eq!(
        embeds(&state, SiteAccess::Closed, 1).await,
        Some(vec![hd_1(), backup(), uncensored_row()])
    );
}

/// A copy whose rows are not kept, with the site closed, leaves what
/// the copies name unknown: nothing is named, and the yes stands.
#[tokio::test]
async fn a_copy_whose_rows_are_unknown_names_nothing() {
    let table = site(true.into(), true);
    let state = state(&table);
    two_copies_kept(&state, vec![(EPISODE_ID, rows())]).await;
    assert_eq!(embeds(&state, SiteAccess::Closed, 1).await, None);
    assert_eq!(table.asked(), []);
}

/// hianime answering the mode question for both copies' episodes and
/// listing each one's rows: the standard copy's, and the uncensored
/// copy's own row.
fn both_copies_site() -> Arc<TableProvider> {
    Arc::new(
        TableProvider::new()
            .answering_as(ProviderId::Hianime)
            .mode(EPISODE_ID, "sub", Answer::from(true))
            .rows(EPISODE_ID, rows())
            .mode(UNCENSORED_ID, "sub", Answer::from(true))
            .rows(
                UNCENSORED_ID,
                vec![server("sub", "HD-1", &uncensored_row())],
            ),
    )
}

fn modes_asked(table: &TableProvider) -> Vec<u64> {
    table
        .asked()
        .into_iter()
        .filter_map(|asked| match asked {
            Asked::Mode(id, _) => Some(id),
            _ => None,
        })
        .collect()
}

/// A second copy whose rows are not kept is asked for, and its rows
/// are kept under its own key.
#[tokio::test]
async fn a_second_copy_whose_rows_are_not_kept_is_asked_for() {
    let table = both_copies_site();
    let state = state(&table);
    two_copies_kept(&state, vec![(EPISODE_ID, rows())]).await;
    assert_eq!(
        embeds(&state, SiteAccess::Open, 1).await,
        Some(vec![hd_1(), backup(), uncensored_row()])
    );
    assert_eq!(modes_asked(&table), [UNCENSORED_ID]);
    let kept = memory::episode(
        &state.cache_pool,
        KITSU,
        &format!("hianime:{SLUG}-uncensored"),
        "1",
    );
    assert!(kept.is_some(), "the copy's rows are kept under its key");
}

/// With neither copy's rows kept, a check asks for one copy and names
/// nothing; the next check reads that copy's rows and asks for the
/// other.
#[tokio::test]
async fn a_check_asks_for_one_copy_at_most() {
    let table = both_copies_site();
    let state = state(&table);
    two_copies_kept(&state, Vec::new()).await;
    assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
    assert_eq!(modes_asked(&table), [EPISODE_ID]);
    assert_eq!(
        embeds(&state, SiteAccess::Open, 1).await,
        Some(vec![hd_1(), backup(), uncensored_row()])
    );
    assert_eq!(modes_asked(&table), [EPISODE_ID, UNCENSORED_ID]);
}

/// A copy whose rows are known and hold nothing in the audio asked
/// about has nothing a play could fall back to there: the other copy's
/// pages are named alone.
#[tokio::test]
async fn a_copy_with_no_row_in_the_audio_is_passed_over() {
    let table = site(true.into(), true);
    let state = state(&table);
    two_copies_kept(
        &state,
        vec![
            (EPISODE_ID, rows()),
            (
                UNCENSORED_ID,
                vec![server("sub", "HD-1", &uncensored_row())],
            ),
        ],
    )
    .await;
    let hianime = registry::source(SourceId::Hianime, &state).expect("hianime");
    let pages = hianime
        .embeds(&cx(SiteAccess::Closed), &show(), Audio::Dub, 1)
        .await;
    assert_eq!(pages, Some(vec![page_on(1, "stream/mal/14123/1/dub")]));
}
