//! hianime's memory as kept: what a read writes, what replaces it,
//! what drops it, and that nothing of it expires.

use std::sync::Arc;

use super::*;
use crate::app::AppState;
use crate::commands::listing_picked::CopyRead;
use crate::commands::play_native_versions::VersionKind;
use crate::offer::mode::on_in;
use crate::offer::testing::{state_switched, NOWHERE};
use crate::scraper::embed_hosts::servers::ServerEmbed;
use crate::scraper::provider::{EpisodeRef, ProviderId};
use crate::scratch::Scratch;

const KITSU: &str = "4471";
const STANDARD: &str = "hianime:a-show-1";
const UNCENSORED: &str = "hianime:a-show-uncensored-2";

fn on() -> Scratch<Arc<AppState>> {
    state_switched(NOWHERE, true)
}

fn row(id: u64, number: u32, tag: Option<&str>) -> EpisodeRef {
    EpisodeRef {
        id,
        number,
        number2: tag.map(str::to_string),
        former_tag: None,
        title: None,
    }
}

/// Twelve episodes and an appended `12.5`, ids `base` + row.
fn listing_of(base: u64) -> Vec<EpisodeRef> {
    let mut rows: Vec<EpisodeRef> = (1..=12)
        .map(|n| row(base + u64::from(n), n, None))
        .collect();
    rows.push(row(base + 13, 13, Some("12.5")));
    rows
}

fn server(mode: &str, url: &str) -> ServerEmbed {
    ServerEmbed {
        mode: mode.to_string(),
        name: "HD-1".to_string(),
        embed_url: url.to_string(),
    }
}

fn picked<'a>(
    standard: &'a [EpisodeRef],
    uncensored: &'a [EpisodeRef],
    rows: Vec<(u64, Vec<ServerEmbed>)>,
) -> Picked<'a> {
    Picked {
        provider: ProviderId::Hianime,
        copies: vec![
            CopyRead {
                kind: Some(VersionKind::Standard),
                key: STANDARD.to_string(),
                title: "A Show",
                episodes: standard,
                unread_past: None,
            },
            CopyRead {
                kind: Some(VersionKind::Uncensored),
                key: UNCENSORED.to_string(),
                title: "A Show",
                episodes: uncensored,
                unread_past: None,
            },
        ],
        unread_past: None,
        rows,
    }
}

const NUMBERED_1: &str = "https://host.invalid/stream/mal/9/1/sub";
const COPY_1: &str = "https://host.invalid/stream/s-2/5001";
const COPY_1_DUB: &str = "https://host.invalid/stream/s-2/5001/dub";

async fn learned(state: &Arc<AppState>, rows: Vec<(u64, Vec<ServerEmbed>)>) {
    let (standard, uncensored) = (listing_of(100), listing_of(200));
    learn(
        &state.cache_pool,
        on_in(state).await,
        KITSU,
        &picked(&standard, &uncensored, rows),
        None,
    );
}

#[tokio::test]
async fn a_read_keeps_the_listing_and_the_rows_of_each_episode_it_read() {
    let state = on();
    learned(
        &state,
        vec![
            (101, vec![server("sub", NUMBERED_1)]),
            (201, vec![server("sub", COPY_1), server("dub", COPY_1_DUB)]),
        ],
    )
    .await;
    let kept = listing(&state.cache_pool, KITSU).expect("kept");
    assert_eq!(kept.copies[0].title, "A Show");
    assert_eq!(kept.copies.len(), 2);
    assert_eq!(kept.copies[0].extras[0].label, "12.5");
    let copy = episode(&state.cache_pool, KITSU, UNCENSORED, "1").expect("rows");
    assert_eq!(copy.slot, 1);
    let urls: Vec<&str> = copy.rows.iter().map(|r| r.embed_url.as_str()).collect();
    assert_eq!(urls, [COPY_1, COPY_1_DUB]);
    assert_eq!(
        episodes(&state.cache_pool, KITSU, UNCENSORED)
            .into_iter()
            .map(|(label, _)| label)
            .collect::<Vec<_>>(),
        ["1"]
    );
    assert_eq!(episode(&state.cache_pool, KITSU, UNCENSORED, "2"), None);
}

#[tokio::test]
async fn nothing_kept_expires() {
    let state = on();
    learned(&state, vec![(201, vec![server("sub", COPY_1)])]).await;
    for key in [listing_key(KITSU), rows_key(KITSU, UNCENSORED, "1")] {
        let row = crate::cache::meta_cache_row(&state.cache_pool, &key)
            .expect("read")
            .expect("kept");
        assert_eq!(row.ttl_seconds, i64::MAX as u64, "{key}");
    }
}

#[tokio::test]
async fn an_episode_read_again_has_its_rows_replaced_and_one_read_empty_goes() {
    let state = on();
    learned(&state, vec![(201, vec![server("sub", COPY_1)])]).await;
    learned(&state, vec![(201, vec![server("dub", COPY_1_DUB)])]).await;
    let urls: Vec<String> = episode(&state.cache_pool, KITSU, UNCENSORED, "1")
        .expect("rows")
        .rows
        .into_iter()
        .map(|r| r.embed_url)
        .collect();
    assert_eq!(urls, [COPY_1_DUB]);
    learned(&state, vec![(201, Vec::new())]).await;
    assert_eq!(episode(&state.cache_pool, KITSU, UNCENSORED, "1"), None);
}

#[tokio::test]
async fn a_read_of_the_listing_alone_leaves_the_rows_of_episodes_it_did_not_read() {
    let state = on();
    learned(&state, vec![(201, vec![server("sub", COPY_1)])]).await;
    learned(&state, Vec::new()).await;
    assert!(episode(&state.cache_pool, KITSU, UNCENSORED, "1").is_some());
}

#[tokio::test]
async fn a_row_goes_only_when_its_own_page_answered_gone() {
    let state = on();
    learned(
        &state,
        vec![(201, vec![server("sub", COPY_1), server("dub", COPY_1_DUB)])],
    )
    .await;
    let pool = &state.cache_pool;
    forget_rows(pool, KITSU, UNCENSORED, "1", &[]);
    assert_eq!(
        episode(pool, KITSU, UNCENSORED, "1")
            .expect("kept")
            .rows
            .len(),
        2
    );
    forget_rows(pool, KITSU, UNCENSORED, "1", &[COPY_1.to_string()]);
    let left = episode(pool, KITSU, UNCENSORED, "1").expect("one left");
    assert_eq!(left.rows.len(), 1);
    assert_eq!(left.rows[0].embed_url, COPY_1_DUB);
    forget_rows(pool, KITSU, UNCENSORED, "1", &[COPY_1_DUB.to_string()]);
    assert_eq!(episode(pool, KITSU, UNCENSORED, "1"), None);
}

#[tokio::test]
async fn an_extra_whose_address_is_gone_leaves_the_listing_until_it_is_read_again() {
    let state = on();
    learned(&state, Vec::new()).await;
    let pool = &state.cache_pool;
    let recap = listing(pool, KITSU).expect("kept").copies[0].extras[0].clone();
    forget_extra(pool, KITSU, STANDARD, &recap);
    let kept = listing(pool, KITSU).expect("kept");
    assert!(kept.copies[0].extras.is_empty());
    assert_eq!(kept.copies[1].extras.len(), 1, "another copy's extra stays");
    learned(&state, Vec::new()).await;
    assert_eq!(
        listing(pool, KITSU).expect("kept").copies[0].extras.len(),
        1
    );
}

#[tokio::test]
async fn a_show_forgotten_takes_its_listing_and_rows_and_no_other_shows() {
    let state = on();
    learned(&state, vec![(201, vec![server("sub", COPY_1)])]).await;
    let (standard, uncensored) = (listing_of(100), listing_of(200));
    let other = "44710";
    learn(
        &state.cache_pool,
        on_in(&state).await,
        other,
        &picked(
            &standard,
            &uncensored,
            vec![(201, vec![server("sub", COPY_1)])],
        ),
        None,
    );
    forget(&state.cache_pool, KITSU).expect("forgotten");
    assert_eq!(listing(&state.cache_pool, KITSU), None);
    assert_eq!(episode(&state.cache_pool, KITSU, UNCENSORED, "1"), None);
    assert!(listing(&state.cache_pool, other).is_some());
    assert!(episode(&state.cache_pool, other, UNCENSORED, "1").is_some());
    forget_all(&state.cache_pool).expect("forgotten");
    assert_eq!(listing(&state.cache_pool, other), None);
    assert_eq!(episode(&state.cache_pool, other, UNCENSORED, "1"), None);
}

#[tokio::test]
async fn clearing_the_cache_forgets_it() {
    let state = on();
    learned(&state, vec![(201, vec![server("sub", COPY_1)])]).await;
    crate::cache::meta_cache_clear(&state.cache_pool).expect("cleared");
    assert_eq!(listing(&state.cache_pool, KITSU), None);
    assert_eq!(episode(&state.cache_pool, KITSU, UNCENSORED, "1"), None);
}

#[tokio::test]
async fn a_read_with_no_entry_keeps_nothing() {
    let state = on();
    let (standard, uncensored) = (listing_of(100), listing_of(200));
    learn(
        &state.cache_pool,
        on_in(&state).await,
        "",
        &picked(&standard, &uncensored, Vec::new()),
        None,
    );
    let kept = crate::cache::meta_cache_entries_prefix(
        &state.cache_pool,
        crate::cache::families::SOURCE_MEMORY,
    )
    .expect("read");
    assert!(kept.is_empty());
}

#[test]
fn what_hianime_taught_is_usable_unless_it_is_switched_off() {
    assert!(memory_usable(false));
    assert!(!memory_usable(true));
}

#[test]
fn the_memory_is_hianimes_own_family() {
    assert!(listing_key(KITSU).starts_with(crate::cache::families::SOURCE_MEMORY));
    assert!(rows_key(KITSU, STANDARD, "1").starts_with(crate::cache::families::SOURCE_MEMORY_ROWS));
    assert!(listing_key(KITSU).contains(":hianime:"));
    assert!(crate::cache::families::declared(&listing_key(KITSU)));
    assert!(crate::cache::families::declared(&rows_key(
        KITSU, STANDARD, "1"
    )));
}
