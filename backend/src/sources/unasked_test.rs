//! Why a show was not asked by number, as Diagnostics lists it.

use super::*;
use crate::sources::Filing;

fn show(mal_id: Option<u32>, filing: Filing) -> ShowQuery {
    ShowQuery {
        kitsu_id: "7".to_string(),
        title: "A Show".to_string(),
        aliases: Vec::new(),
        mal_id,
        episode_count: Some(12),
        year: None,
        subtype: None,
        status: None,
        filing,
        episodes: Vec::new(),
    }
}

fn pool() -> SqlitePool {
    crate::cache::open_in_memory().expect("in-memory cache")
}

fn unasked(kitsu_id: &str, why: Why, at: u64) -> Unasked {
    Unasked {
        kitsu_id: kitsu_id.into(),
        title: format!("Show {kitsu_id}"),
        why,
        episode: None,
        at,
    }
}

#[test]
fn a_show_with_no_number_or_an_unexplained_share_is_never_asked_by_number() {
    assert_eq!(
        why(&show(None, Filing::NoEntry), Some(1)),
        Some(Why::NoNumber)
    );
    assert_eq!(why(&show(None, Filing::NoEntry), None), Some(Why::NoNumber));
    assert_eq!(
        why(&show(Some(9), Filing::Unexplained), Some(3)),
        Some(Why::Unexplained)
    );
}

#[test]
fn an_episode_past_the_shows_part_of_a_shared_entry_is_that_episodes_reason() {
    let shared = show(
        Some(9),
        Filing::Shared {
            lead: 12,
            count: 13,
        },
    );
    assert_eq!(why(&shared, Some(14)), Some(Why::OutsideShare));
    assert_eq!(why(&shared, Some(13)), None);
    assert_eq!(
        why(&shared, None),
        None,
        "no episode, nothing to say of one"
    );
}

#[test]
fn a_show_asked_by_number_or_not_read_has_no_reason() {
    assert_eq!(why(&show(Some(9), Filing::Alone), Some(1)), None);
    assert_eq!(why(&show(Some(9), Filing::Unread), Some(1)), None);
    assert_eq!(why(&show(None, Filing::Unread), Some(1)), None);
}

#[test]
fn shows_are_listed_newest_first_one_row_each() {
    let pool = pool();
    note(&pool, &unasked("1", Why::NoNumber, 10));
    note(&pool, &unasked("2", Why::Unexplained, 30));
    note(&pool, &unasked("1", Why::OutsideShare, 20));
    let kept = kept(&pool);
    assert_eq!(
        kept.iter()
            .map(|u| (u.kitsu_id.as_str(), u.why))
            .collect::<Vec<_>>(),
        [("2", Why::Unexplained), ("1", Why::OutsideShare)]
    );
}

#[test]
fn at_most_the_newest_shown_are_listed() {
    let pool = pool();
    for at in 0..(SHOWN as u64 + 5) {
        note(&pool, &unasked(&at.to_string(), Why::NoNumber, at));
    }
    let kept = kept(&pool);
    assert_eq!(kept.len(), SHOWN);
    assert_eq!(kept[0].at, SHOWN as u64 + 4);
}

#[test]
fn a_row_that_cannot_be_read_is_left_out() {
    let pool = pool();
    note(&pool, &unasked("1", Why::NoNumber, 10));
    crate::cache::meta_cache_put(
        &pool,
        &format!("{}2", crate::cache::families::SOURCE_UNASKED),
        "not json",
        60,
    )
    .expect("put");
    assert_eq!(kept(&pool).len(), 1);
}

#[test]
fn a_show_asked_by_number_later_is_no_longer_listed() {
    let pool = pool();
    noted(&pool, &show(None, Filing::NoEntry), Some(1));
    assert_eq!(kept(&pool).len(), 1);
    noted(&pool, &show(Some(9), Filing::Alone), Some(1));
    assert!(kept(&pool).is_empty(), "the show was asked by number");
}

#[test]
fn a_show_whose_filing_was_not_read_keeps_its_row() {
    let pool = pool();
    noted(&pool, &show(None, Filing::NoEntry), Some(1));
    noted(&pool, &show(None, Filing::Unread), Some(1));
    assert_eq!(kept(&pool).len(), 1, "nothing is known either way");
}
