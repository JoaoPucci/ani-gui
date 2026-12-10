//! hianime's memory is learned from reads hianime makes anyway: the
//! check's listing and the rows it samples, a play's listing and the
//! rows of the episode it plays. Learning asks nothing more, and with
//! the rollout switch off nothing is kept.

use std::sync::Arc;

use super::memory;
use crate::app::AppState;
use crate::commands::availability::{check_availability, AvailabilityArgs};
use crate::offer::mode::decided;
use crate::offer::testing::{state_providing, NOWHERE};
use crate::provider_set::ProviderSet;
use crate::scraper::embed_hosts::servers::ServerEmbed;
use crate::scraper::provider::{BrowseHit, EpisodeRef, ProviderId};
use crate::scraper::table_provider::{Asked, TableProvider};
use crate::scratch::Scratch;
use crate::sources::{
    registry, Audio, Budget, Captions, Cx, EpisodeAsk, Filing, RequestClass, ShowQuery, SiteAccess,
    SourceId,
};

const KITSU: &str = "558";
const KEY: &str = "hianime:recap-show-31";
const MASTER: &str = "https://cdn.invalid/recap-show/master.m3u8";

fn row(id: u64, number: u32, tag: Option<&str>) -> EpisodeRef {
    EpisodeRef {
        id,
        number,
        number2: tag.map(str::to_string),
        former_tag: None,
        title: None,
    }
}

fn server(url: &str) -> ServerEmbed {
    ServerEmbed {
        mode: "sub".to_string(),
        name: "HD-1".to_string(),
        embed_url: url.to_string(),
    }
}

/// hianime listing a show of three episodes with a recap tagged `2.5`
/// between its second and third, at rows 1 to 4. The check samples the
/// first episode's rows; the third episode's rows name the numbered
/// address by its listing row.
fn site() -> Arc<TableProvider> {
    Arc::new(
        TableProvider::new()
            .answering_as(ProviderId::Hianime)
            .hits(
                "Recap Show",
                vec![BrowseHit {
                    slug: "recap-show-31".to_string(),
                    title: "Recap Show".to_string(),
                    kind: None,
                    jname: None,
                }],
            )
            .listing(
                31,
                vec![
                    row(311, 1, None),
                    row(312, 2, None),
                    row(313, 3, Some("2.5")),
                    row(314, 4, Some("3")),
                ],
            )
            .mode(314, "sub", true)
            .stream(311, "sub", MASTER)
            .stream(314, "sub", MASTER)
            .mode(311, "sub", true)
            .rows(311, vec![server("https://host.invalid/stream/mal/9/1/sub")])
            .rows(314, vec![server("https://host.invalid/stream/mal/9/4/sub")]),
    )
}

fn state(table: &Arc<TableProvider>, on: bool) -> Scratch<Arc<AppState>> {
    state_providing(
        NOWHERE,
        decided(on),
        ProviderSet::listing(vec![ProviderId::Hianime]).with_stub(Arc::clone(table)),
    )
}

fn args() -> AvailabilityArgs {
    serde_json::from_value(serde_json::json!({
        "title": "Recap Show",
        "mode": "sub",
        "kitsu_id": KITSU,
    }))
    .expect("args")
}

fn show() -> ShowQuery {
    ShowQuery {
        kitsu_id: KITSU.to_string(),
        title: "Recap Show".to_string(),
        aliases: Vec::new(),
        mal_id: None,
        episode_count: Some(3),
        year: None,
        subtype: None,
        status: None,
        filing: Filing::Unread,
        episodes: Vec::new(),
    }
}

fn first_episode() -> EpisodeAsk {
    episode("1")
}

fn episode(number: &str) -> EpisodeAsk {
    EpisodeAsk {
        episode: number.to_string(),
        audio: Audio::Sub,
        quality: "best".to_string(),
        version: None,
        captions: Captions::default(),
        budget: Budget::default(),
    }
}

const OPEN: Cx = Cx {
    class: RequestClass::ViewerPlay,
    site: SiteAccess::Open,
};

fn kept_rows(state: &AppState) -> usize {
    [
        crate::cache::families::SOURCE_MEMORY,
        crate::cache::families::SOURCE_MEMORY_ROWS,
    ]
    .iter()
    .map(|family| {
        crate::cache::meta_cache_entries_prefix(&state.cache_pool, family)
            .expect("read")
            .len()
    })
    .sum()
}

#[tokio::test]
async fn the_check_teaches_the_listing_and_the_rows_it_sampled() {
    let table = site();
    let state = state(&table, true);
    let answer = check_availability(&state, &args()).await.expect("checked");
    assert!(answer.available);
    let kept = memory::listing(&state.cache_pool, KITSU).expect("the listing is kept");
    assert_eq!(kept.copies[0].title, "Recap Show");
    assert_eq!(kept.copies.len(), 1);
    assert_eq!(kept.copies[0].key, KEY);
    let extras: Vec<(&str, u32, bool)> = kept.copies[0]
        .extras
        .iter()
        .map(|e| (e.label.as_str(), e.slot, e.appended))
        .collect();
    assert_eq!(extras, [("2.5", 3, false)]);
    // The check sampled the first episode's rows, which say nothing of
    // how the numbered address counts past the recap.
    assert_eq!(
        kept.alignment,
        memory::Alignment::Unconfirmed {
            recap: "2.5".to_string(),
            after: "3".to_string(),
            slot: 4,
        }
    );
    let first = memory::episode(&state.cache_pool, KITSU, KEY, "1").expect("rows kept");
    assert_eq!(first.slot, 1);
}

#[tokio::test]
async fn the_rows_read_for_the_episode_after_the_recap_settle_the_numbering_for_nothing() {
    let (on_table, off_table) = (site(), site());
    let (on, off) = (state(&on_table, true), state(&off_table, false));
    for state in [&on, &off] {
        check_availability(state, &args()).await.expect("checked");
        let hianime = registry::source(SourceId::Hianime, state).expect("hianime");
        hianime
            .resolve(&OPEN, &show(), &episode("3"))
            .await
            .expect("played");
    }
    assert_eq!(on_table.asked(), off_table.asked());
    let kept = memory::listing(&on.cache_pool, KITSU).expect("kept");
    // Its rows name the numbered address by the episode's listing row:
    // the numbered address counts the recap as an episode.
    assert!(
        matches!(kept.alignment, memory::Alignment::Misaligned { .. }),
        "{:?}",
        kept.alignment
    );
    let third = memory::episode(&on.cache_pool, KITSU, KEY, "3").expect("rows kept");
    assert_eq!(third.slot, 4);
}

#[tokio::test]
async fn learning_asks_hianime_nothing_more_than_the_check_does() {
    let (on_table, off_table) = (site(), site());
    let (on, off) = (state(&on_table, true), state(&off_table, false));
    let said_on = check_availability(&on, &args()).await.expect("checked");
    let said_off = check_availability(&off, &args()).await.expect("checked");
    assert_eq!(on_table.asked(), off_table.asked());
    assert_eq!(said_on.extra_episodes, said_off.extra_episodes);
    assert!(
        kept_rows(&on) > 0,
        "the switch on keeps what the check read"
    );
}

#[tokio::test]
async fn with_the_switch_off_nothing_is_kept() {
    let table = site();
    let state = state(&table, false);
    check_availability(&state, &args()).await.expect("checked");
    assert_eq!(kept_rows(&state), 0);
}

#[tokio::test]
async fn a_play_teaches_the_rows_of_the_episode_it_played_for_nothing() {
    let (on_table, off_table) = (site(), site());
    let (on, off) = (state(&on_table, true), state(&off_table, false));
    for state in [&on, &off] {
        let hianime = registry::source(SourceId::Hianime, state).expect("hianime");
        hianime
            .resolve(&OPEN, &show(), &first_episode())
            .await
            .expect("played");
    }
    assert_eq!(on_table.asked(), off_table.asked());
    assert!(on_table
        .asked()
        .iter()
        .any(|asked| matches!(asked, Asked::Master(311, _))));
    let first = memory::episode(&on.cache_pool, KITSU, KEY, "1").expect("the played rows");
    assert_eq!(first.slot, 1);
    assert_eq!(
        first.rows[0].embed_url,
        "https://host.invalid/stream/mal/9/1/sub"
    );
    assert!(memory::listing(&on.cache_pool, KITSU).is_some());
    assert_eq!(kept_rows(&off), 0);
}

/// The recap at row 4 of [`site`]'s listing, which an earlier version
/// tagged `5.5`.
fn retagged_listing() -> Vec<EpisodeRef> {
    let mut recap = row(313, 3, Some("2.5"));
    recap.former_tag = Some("5.5".to_string());
    vec![
        row(311, 1, None),
        row(312, 2, None),
        recap,
        row(314, 4, Some("3")),
    ]
}

#[tokio::test]
async fn what_the_memory_learns_puts_right_a_stamp_an_earlier_version_wrote_by_a_former_tag() {
    // A history row from before rows recorded the app's own number
    // reads through a stamp an earlier version wrote with the recap's
    // former tag. The released play puts it right from the listing it
    // resolved; a play the memory serves resolves none, so what the
    // memory learns is stamped from as it is learned.
    let table = site();
    let state = state(&table, true);
    crate::commands::numbering_offset::put_display(&state, KEY, 0, 3, "5.5");
    let episodes = retagged_listing();
    let recorder = crate::commands::listing_tags::Recorder::new(&state).learning_for(Some(KITSU));
    use crate::commands::listing_tags::ListingSink;
    recorder.heard(
        KEY,
        &episodes,
        crate::commands::listing_tags::Begun::now().picked(),
    );
    recorder.picked(&crate::commands::listing_picked::Picked {
        provider: ProviderId::Hianime,
        copies: vec![crate::commands::listing_picked::CopyRead {
            kind: None,
            key: KEY.to_string(),
            title: "Recap Show",
            episodes: &episodes,
            unread_past: None,
        }],
        unread_past: None,
        rows: Vec::new(),
    });
    assert!(memory::listing(&state.cache_pool, KITSU).is_some());
    assert_eq!(
        crate::commands::numbering_offset::display_stamp(&state, KEY),
        Some((3, "2.5".to_string()))
    );
}

#[tokio::test]
async fn a_show_removed_from_history_while_a_read_is_out_is_not_learned() {
    // Removing the show forgets what hianime remembers of it; a read
    // still out when the removal lands keeps none of it back.
    let table = site();
    let state = state(&table, true);
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: KEY.into(),
            title: "Recap Show".into(),
            watched_at: None,
            kitsu_id: Some(KITSU.to_string()),
            own_number: false,
        },
    )
    .expect("a row");
    let episodes = retagged_listing();
    let recorder = crate::commands::listing_tags::Recorder::new(&state).learning_for(Some(KITSU));
    assert!(crate::commands::history::history_delete(&state, KEY).expect("removed"));
    use crate::commands::listing_tags::ListingSink;
    recorder.picked(&crate::commands::listing_picked::Picked {
        provider: ProviderId::Hianime,
        copies: vec![crate::commands::listing_picked::CopyRead {
            kind: None,
            key: KEY.to_string(),
            title: "Recap Show",
            episodes: &episodes,
            unread_past: None,
        }],
        unread_past: None,
        rows: vec![(311, vec![server("https://host.invalid/stream/mal/9/1/sub")])],
    });
    assert!(memory::listing(&state.cache_pool, KITSU).is_none());
    assert_eq!(kept_rows(&state), 0);
}

#[tokio::test]
async fn a_copy_removed_while_a_read_is_out_leaves_the_other_copies_stamps_put_right() {
    // Two copies of one show in history, one removed while the read is
    // out: the removed copy's numbering went with its row, but the copy
    // still in history has its stamp put right from the listing as
    // ever, not left for a later listing to repair.
    const OTHER: &str = "hianime:recap-show-tv-32";
    let table = site();
    let state = state(&table, true);
    for id in [KEY, OTHER] {
        crate::history::upsert_and_write(
            &state.history_path,
            crate::history::HistoryEntry {
                ep_no: "1".into(),
                id: id.into(),
                title: "Recap Show".into(),
                watched_at: None,
                kitsu_id: Some(KITSU.to_string()),
                own_number: false,
            },
        )
        .expect("a row");
    }
    crate::commands::numbering_offset::put_display(&state, OTHER, 0, 3, "5.5");
    let episodes = retagged_listing();
    let recorder = crate::commands::listing_tags::Recorder::new(&state).learning_for(Some(KITSU));
    use crate::commands::listing_tags::ListingSink;
    for id in [KEY, OTHER] {
        recorder.heard(
            id,
            &episodes,
            crate::commands::listing_tags::Begun::now().picked(),
        );
    }
    assert!(crate::commands::history::history_delete(&state, KEY).expect("removed"));
    let copy = |key: &str| crate::commands::listing_picked::CopyRead {
        kind: None,
        key: key.to_string(),
        title: "Recap Show",
        episodes: &episodes,
        unread_past: None,
    };
    recorder.picked(&crate::commands::listing_picked::Picked {
        provider: ProviderId::Hianime,
        copies: vec![copy(KEY), copy(OTHER)],
        unread_past: None,
        rows: Vec::new(),
    });
    assert_eq!(
        crate::commands::numbering_offset::display_stamp(&state, OTHER),
        Some((3, "2.5".to_string()))
    );
}

/// What one read of the show picked: its one copy, listed as
/// `episodes`.
fn picked_of(episodes: &[EpisodeRef]) -> crate::commands::listing_picked::Picked<'_> {
    crate::commands::listing_picked::Picked {
        provider: ProviderId::Hianime,
        copies: vec![crate::commands::listing_picked::CopyRead {
            kind: None,
            key: KEY.to_string(),
            title: "Recap Show",
            episodes,
            unread_past: None,
        }],
        unread_past: None,
        rows: Vec::new(),
    }
}

#[tokio::test]
async fn a_listing_heard_before_the_one_kept_does_not_replace_it() {
    // A play picks its listing, then waits on an embed. A check begun
    // after that pick reads the listing with a fifth episode added and
    // learns it. The play, learning last, does not put its older
    // listing back over the newer.
    use crate::commands::listing_tags::{Begun, ListingSink, Recorder};
    let table = site();
    let state = state(&table, true);
    let older = retagged_listing();
    let mut newer = retagged_listing();
    newer.push(row(315, 5, Some("4")));
    let play = Recorder::new(&state).learning_for(Some(KITSU));
    let check = Recorder::new(&state).learning_for(Some(KITSU));
    play.heard(KEY, &older, Begun::now().picked());
    check.heard(KEY, &newer, Begun::now().picked());
    check.picked(&picked_of(&newer));
    play.picked(&picked_of(&older));
    let kept = memory::listing(&state.cache_pool, KITSU).expect("kept");
    assert_eq!(kept.copies[0].listed.len(), 5, "{kept:?}");
}

#[tokio::test]
async fn a_listing_heard_while_the_kept_one_was_heard_replaces_it() {
    // Two reads that asked for the listing before either picked cannot
    // be told apart in time: the one learned last is kept.
    use crate::commands::listing_tags::{Begun, ListingSink, Recorder};
    let table = site();
    let state = state(&table, true);
    let older = retagged_listing();
    let mut newer = retagged_listing();
    newer.push(row(315, 5, Some("4")));
    let play = Recorder::new(&state).learning_for(Some(KITSU));
    let check = Recorder::new(&state).learning_for(Some(KITSU));
    let (play_begun, check_begun) = (Begun::now(), Begun::now());
    play.heard(KEY, &older, play_begun.picked());
    check.heard(KEY, &newer, check_begun.picked());
    check.picked(&picked_of(&newer));
    play.picked(&picked_of(&older));
    let kept = memory::listing(&state.cache_pool, KITSU).expect("kept");
    assert_eq!(kept.copies[0].listed.len(), 4, "{kept:?}");
}

#[tokio::test]
async fn a_listing_heard_before_the_one_kept_does_not_replace_it_past_an_overlap() {
    // Two checks overlap: the second's listing is kept. A play heard
    // wholly before that second check began, though it overlapped the
    // first, learns last and does not put its older listing back.
    use crate::commands::listing_tags::{Begun, ListingSink, Recorder};
    let table = site();
    let state = state(&table, true);
    let older = retagged_listing();
    let mut newer = retagged_listing();
    newer.push(row(315, 5, Some("4")));
    let play = Recorder::new(&state).learning_for(Some(KITSU));
    let first = Recorder::new(&state).learning_for(Some(KITSU));
    let second = Recorder::new(&state).learning_for(Some(KITSU));
    let play_begun = Begun::now();
    let first_begun = Begun::now();
    play.heard(KEY, &older, play_begun.picked());
    let second_begun = Begun::now();
    first.heard(KEY, &older, first_begun.picked());
    second.heard(KEY, &newer, second_begun.picked());
    first.picked(&picked_of(&older));
    second.picked(&picked_of(&newer));
    play.picked(&picked_of(&older));
    let kept = memory::listing(&state.cache_pool, KITSU).expect("kept");
    assert_eq!(kept.copies[0].listed.len(), 5, "{kept:?}");
}

#[tokio::test]
async fn rows_read_with_a_listing_older_than_the_one_kept_leave_the_newer_rows() {
    // A play reads a listing where episode 3 is row 3, with that row's
    // servers, and finds no servers for episode 2. A check begun after
    // the play's pick reads a recap inserted at row 3, so episode 3 is
    // row 4, and reads the servers of both. The play learns last: its
    // listing is older and is dropped, and so are its rows of an
    // episode the kept listing gives another row, and its finding no
    // servers for episode 2.
    use crate::commands::listing_tags::{Begun, ListingSink, Recorder};
    let table = site();
    let state = state(&table, true);
    let older = vec![row(301, 1, None), row(302, 2, None), row(303, 3, None)];
    let newer = vec![
        row(301, 1, None),
        row(302, 2, None),
        row(310, 3, Some("2.5")),
        row(304, 4, Some("3")),
    ];
    let picked_with = |episodes, rows| crate::commands::listing_picked::Picked {
        rows,
        ..picked_of(episodes)
    };
    let play = Recorder::new(&state).learning_for(Some(KITSU));
    let check = Recorder::new(&state).learning_for(Some(KITSU));
    play.heard(KEY, &older, Begun::now().picked());
    check.heard(KEY, &newer, Begun::now().picked());
    check.picked(&picked_with(
        &newer,
        vec![
            (304, vec![server("https://host.invalid/new/3")]),
            (302, vec![server("https://host.invalid/new/2")]),
        ],
    ));
    play.picked(&picked_with(
        &older,
        vec![
            (303, vec![server("https://host.invalid/old/3")]),
            (302, Vec::new()),
        ],
    ));
    let third = memory::episode(&state.cache_pool, KITSU, KEY, "3").expect("episode 3");
    assert_eq!(third.slot, 4, "{third:?}");
    assert_eq!(third.rows[0].embed_url, "https://host.invalid/new/3");
    let second = memory::episode(&state.cache_pool, KITSU, KEY, "2").expect("episode 2");
    assert_eq!(second.rows[0].embed_url, "https://host.invalid/new/2");
}
