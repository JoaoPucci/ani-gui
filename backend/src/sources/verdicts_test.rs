//! A source's dub and card-check counts, as Diagnostics reads them.

use super::*;
use crate::sources::registry::ORDER;

fn pool() -> SqlitePool {
    crate::cache::open_in_memory().expect("in-memory cache")
}

#[test]
fn nothing_counted_is_all_zeros() {
    let pool = pool();
    assert_eq!(dub_kept(&pool, ORDER[0]), DubCounts::default());
    assert_eq!(cards_kept(&pool, ORDER[0]), CardCounts::default());
}

#[test]
fn each_dub_finding_is_counted_on_its_own_line() {
    let pool = pool();
    for found in [
        Dub::TracksWithDub,
        Dub::TracksNoDub,
        Dub::TracksNoDub,
        Dub::Real,
        Dub::SameAsSub,
        Dub::Unknown,
        Dub::OnTrust,
        Dub::OnTrust,
        Dub::OnTrust,
    ] {
        count_dub(&pool, ORDER[0], found);
    }
    assert_eq!(
        dub_kept(&pool, ORDER[0]),
        DubCounts {
            tracks_with_dub: 1,
            tracks_no_dub: 2,
            real: 1,
            same_as_sub: 1,
            unknown: 1,
            on_trust: 3,
        }
    );
}

#[test]
fn each_card_answer_is_counted_on_its_own_line() {
    let pool = pool();
    for said in [Card::Yes, Card::Yes, Card::No, Card::NotKnown] {
        count_card(&pool, ORDER[1], said);
    }
    assert_eq!(
        cards_kept(&pool, ORDER[1]),
        CardCounts {
            yes: 2,
            no: 1,
            not_known: 1,
        }
    );
}

#[test]
fn each_source_and_each_kind_counts_apart() {
    let pool = pool();
    count_dub(&pool, ORDER[0], Dub::Real);
    count_card(&pool, ORDER[0], Card::Yes);
    crate::sources::counts::count(&pool, ORDER[0], crate::sources::counts::Length::Near);
    assert_eq!(dub_kept(&pool, ORDER[1]), DubCounts::default());
    assert_eq!(cards_kept(&pool, ORDER[1]), CardCounts::default());
    assert_eq!(dub_kept(&pool, ORDER[0]).real, 1);
    assert_eq!(cards_kept(&pool, ORDER[0]).yes, 1);
    assert_eq!(crate::sources::counts::kept(&pool, ORDER[0]).near, 1);
}

#[test]
fn the_counts_are_kept_under_the_counts_family_and_go_with_the_cache() {
    let pool = pool();
    count_dub(&pool, ORDER[0], Dub::Real);
    count_card(&pool, ORDER[0], Card::No);
    let rows = crate::cache::meta_cache_entries_prefix(&pool, crate::cache::families::SOURCE_COUNT)
        .expect("rows");
    assert_eq!(rows.len(), 2, "{rows:?}");
    crate::cache::meta_cache_clear(&pool).expect("cleared");
    assert_eq!(dub_kept(&pool, ORDER[0]), DubCounts::default());
    assert_eq!(cards_kept(&pool, ORDER[0]), CardCounts::default());
}

#[test]
fn a_row_that_cannot_be_read_counts_from_nothing() {
    let pool = pool();
    let key = format!(
        "{}dub:{}",
        crate::cache::families::SOURCE_COUNT,
        ORDER[0].label()
    );
    crate::cache::meta_cache_put(&pool, &key, "not json", 60).expect("put");
    assert_eq!(dub_kept(&pool, ORDER[0]), DubCounts::default());
    count_dub(&pool, ORDER[0], Dub::Real);
    assert_eq!(dub_kept(&pool, ORDER[0]).real, 1);
}

#[test]
fn a_judging_is_counted_as_what_it_found() {
    use crate::scraper::audio_track::Declared;
    use crate::sources::dub::kept::Kept;
    let never = || -> Option<Kept> { panic!("read only after a comparison") };
    for trusted in [true, false] {
        assert_eq!(dub_found(Declared::Yes, trusted, never), Dub::TracksWithDub);
        assert_eq!(dub_found(Declared::No, trusted, never), Dub::TracksNoDub);
        assert_eq!(dub_found(Declared::Unclear, trusted, never), Dub::Unknown);
    }
    assert_eq!(dub_found(Declared::Silent, true, never), Dub::OnTrust);
    for (kept, found) in [
        (Some(Kept::Real), Dub::Real),
        (Some(Kept::SameAsSub), Dub::SameAsSub),
        (Some(Kept::Unchecked), Dub::Unknown),
        (None, Dub::Unknown),
    ] {
        assert_eq!(dub_found(Declared::Silent, false, || kept), found);
    }
}
