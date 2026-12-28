//! What hianime remembers of a show goes with the show's history row,
//! and all of it when the history is cleared: by Clear history itself,
//! once the empty history is written, and not when that write fails.

use std::collections::HashSet;
use std::sync::Arc;

use super::memory;
use crate::app::AppState;
use crate::commands::history_forget::{forget_all, forget_show};
use crate::commands::listing_picked::{CopyRead, Picked};
use crate::offer::mode::on_in;
use crate::offer::testing::{state_switched, NOWHERE};
use crate::scraper::embed_hosts::servers::ServerEmbed;
use crate::scraper::provider::{EpisodeRef, ProviderId};

const KEY: &str = "hianime:a-show-1";

async fn taught(state: &Arc<AppState>, kitsu_id: &str) {
    let episodes = [EpisodeRef {
        id: 101,
        number: 1,
        number2: None,
        former_tag: None,
        title: None,
    }];
    memory::learn(
        &state.cache_pool,
        on_in(state).await,
        kitsu_id,
        &Picked {
            provider: ProviderId::Hianime,
            copies: vec![CopyRead {
                kind: None,
                key: KEY.to_string(),
                title: "A Show",
                episodes: &episodes,
                unread_past: None,
            }],
            unread_past: None,
            rows: vec![(
                101,
                vec![ServerEmbed {
                    mode: "sub".to_string(),
                    name: "HD-1".to_string(),
                    embed_url: "https://host.invalid/stream/mal/9/1/sub".to_string(),
                }],
            )],
        },
        None,
    );
}

fn remembers(state: &AppState, kitsu_id: &str) -> bool {
    memory::listing(&state.cache_pool, kitsu_id).is_some()
        || memory::episode(&state.cache_pool, kitsu_id, KEY, "1").is_some()
}

#[tokio::test]
async fn a_show_removed_from_history_takes_what_hianime_remembers_of_it() {
    let state = state_switched(NOWHERE, true);
    taught(&state, "4471").await;
    taught(&state, "9001").await;
    forget_show(
        &state,
        "row-1",
        "A Show",
        Some("4471"),
        &[],
        &HashSet::new(),
    )
    .expect("forgotten");
    assert!(!remembers(&state, "4471"));
    assert!(remembers(&state, "9001"), "another show's memory stays");
}

#[tokio::test]
async fn a_show_another_row_still_claims_keeps_what_hianime_remembers() {
    let state = state_switched(NOWHERE, true);
    taught(&state, "4471").await;
    let claimed: HashSet<String> = std::iter::once("4471".to_string()).collect();
    forget_show(&state, "row-1", "A Show", Some("4471"), &[], &claimed).expect("forgotten");
    assert!(remembers(&state, "4471"));
}

#[tokio::test]
async fn clearing_the_history_takes_everything_hianime_remembers() {
    let state = state_switched(NOWHERE, true);
    taught(&state, "4471").await;
    taught(&state, "9001").await;
    forget_all(&state).expect("cleared");
    assert!(!remembers(&state, "4471"));
    assert!(!remembers(&state, "9001"));
}

/// Clear history drops the rows' cache once the empty history is
/// written ([`crate::commands::history_forget::forget_all_after`]): what
/// hianime remembers goes with it.
#[tokio::test]
async fn clear_history_takes_everything_hianime_remembers() {
    let state = state_switched(NOWHERE, true);
    crate::history::write_atomic(&state.history_path, &[]).expect("a history");
    taught(&state, "4471").await;
    taught(&state, "9001").await;
    crate::commands::history_clear(&state).expect("cleared");
    assert!(!remembers(&state, "4471"));
    assert!(!remembers(&state, "9001"));
}

/// A Clear history whose write fails keeps the rows, so it keeps what
/// hianime remembers of them too. The write is refused by a folder at
/// the sidecar's name, on every platform.
#[tokio::test]
async fn a_clear_history_whose_write_fails_keeps_what_hianime_remembers() {
    let state = state_switched(NOWHERE, true);
    crate::history::write_atomic(&state.history_path, &[]).expect("a history");
    let sidecar = state.history_path.with_file_name("history.new");
    std::fs::create_dir_all(sidecar.join("inside")).expect("the folder");
    taught(&state, "4471").await;
    assert!(crate::commands::history_clear(&state).is_err());
    assert!(remembers(&state, "4471"));
}

/// Where a play's caption ask kept episode 1's rows, in subtitles, as
/// holding no file in Brazilian Portuguese.
fn caption_miss(kitsu_id: &str) -> String {
    format!(
        "{}hianime:{kitsu_id}|{KEY}|1|sub||pt-BR",
        crate::cache::families::SOURCE_CAPTIONS_NONE
    )
}

fn missed(state: &AppState, kitsu_id: &str) {
    crate::cache::meta_cache_put(&state.cache_pool, &caption_miss(kitsu_id), "1", 3_600)
        .expect("kept");
}

fn still_missed(state: &AppState, kitsu_id: &str) -> bool {
    crate::cache::meta_cache_get(&state.cache_pool, &caption_miss(kitsu_id))
        .expect("read")
        .is_some()
}

#[tokio::test]
async fn a_show_removed_from_history_takes_its_rows_kept_without_a_language() {
    let state = state_switched(NOWHERE, true);
    missed(&state, "4471");
    missed(&state, "9001");
    forget_show(
        &state,
        "row-1",
        "A Show",
        Some("4471"),
        &[],
        &HashSet::new(),
    )
    .expect("forgotten");
    assert!(!still_missed(&state, "4471"));
    assert!(still_missed(&state, "9001"), "another show's stays");
}

#[tokio::test]
async fn clearing_the_history_takes_every_show_s_rows_kept_without_a_language() {
    let state = state_switched(NOWHERE, true);
    missed(&state, "4471");
    missed(&state, "9001");
    forget_all(&state).expect("cleared");
    assert!(!still_missed(&state, "4471"));
    assert!(!still_missed(&state, "9001"));
}
