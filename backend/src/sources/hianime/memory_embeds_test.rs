//! The pages hianime's rows embed for an episode, as a check reads
//! them: from the rows hianime's memory kept, and, with its site open
//! and nothing kept, asked of its site once for that episode alone.
//! Recorded fixtures only: Pokemon Black and White 2's film, whose two
//! rows both embed zokoanime's page by number.

use std::sync::Arc;

use super::memory;
use crate::app::AppState;
use crate::commands::availability::{check_availability, AvailabilityArgs};
use crate::commands::listing_picked::{CopyRead, Picked};
use crate::error::AniError;
use crate::offer::embeds_fixture::{
    pokemon_listing, pokemon_site, POKEMON_EPISODE_ID, POKEMON_ROWS, POKEMON_SLUG, POKEMON_TITLE,
};
use crate::offer::mode::{decided, on_in};
use crate::offer::testing::{state_providing, NOWHERE};
use crate::provider_set::ProviderSet;
use crate::scraper::provider::{EpisodeRef, ProviderId};
use crate::scraper::table_provider::{Answer, Asked, TableProvider};
use crate::scratch::Scratch;
use crate::sources::{registry, Audio, Cx, Filing, RequestClass, ShowQuery, SiteAccess, SourceId};

const KITSU: &str = "7083";
const TITLE: &str = POKEMON_TITLE;
const SLUG: &str = POKEMON_SLUG;
const EPISODE_ID: u64 = POKEMON_EPISODE_ID;
const HD_1: &str = POKEMON_ROWS[0];
const BACKUP: &str = POKEMON_ROWS[1];

fn site(mode: Answer<bool>, with_rows: bool) -> Arc<TableProvider> {
    pokemon_site(mode, with_rows)
}

fn listing() -> Vec<EpisodeRef> {
    pokemon_listing()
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
        assert_eq!(pages, Some(vec![HD_1.to_string(), BACKUP.to_string()]));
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
    assert_eq!(pages, Some(vec![HD_1.to_string(), BACKUP.to_string()]));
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

/// The ask fails: nothing is named, and the next check within the hour
/// does not ask again.
#[tokio::test]
async fn a_failed_ask_names_nothing_and_is_not_repeated_within_the_hour() {
    let table = site(Answer::fails(|| AniError::Network), false);
    let state = state(&table);
    listing_kept(&state).await;
    assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
    assert_eq!(rows_asked(&table), 1);
    assert_eq!(embeds(&state, SiteAccess::Open, 1).await, None);
    assert_eq!(rows_asked(&table), 1);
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
