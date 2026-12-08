//! The reach and the "carried or not" fact a source asked by number
//! keeps per show and audio.

use super::*;
use crate::sources::by_number::reach::Reach;
use crate::sources::facts::ShowScope;
use crate::sources::registry::ORDER;
use crate::sources::Audio;

const AT: u64 = 1_000_000;
const DAY: u64 = 24 * 60 * 60;
const ENTRY: u32 = 5;

fn pool() -> crate::cache::SqlitePool {
    crate::cache::open_in_memory().expect("in-memory cache")
}

fn scope() -> ShowScope<'static> {
    ShowScope::new(ORDER[0], "7", Audio::Sub)
}

fn counting_puts() -> (
    std::rc::Rc<std::cell::Cell<u32>>,
    crate::cache::put_observer::Observing,
) {
    let written = std::rc::Rc::new(std::cell::Cell::new(0));
    let count = written.clone();
    let observing = crate::cache::put_observer::observe_puts(move |_| count.set(count.get() + 1));
    (written, observing)
}

#[test]
fn a_show_nothing_was_kept_of_has_no_reach_and_no_fact() {
    let pool = pool();
    assert_eq!(reach(&pool, &scope(), ENTRY), None);
    assert_eq!(carried(&pool, &scope(), ENTRY, AT), None);
}

#[test]
fn a_reach_is_kept_as_it_widens_and_a_widening_that_changes_nothing_writes_nothing() {
    let pool = pool();
    let (written, _observing) = counting_puts();
    widen(&pool, &scope(), ENTRY, 0, None);
    assert_eq!(written.get(), 0, "nothing seen, nothing walked");
    widen(&pool, &scope(), ENTRY, 9, Some((12, AT)));
    assert_eq!(
        reach(&pool, &scope(), ENTRY),
        Some(Reach {
            through: 9,
            asked_to: 12,
            asked_at: AT
        })
    );
    assert_eq!(written.get(), 1);
    widen(&pool, &scope(), ENTRY, 4, None);
    assert_eq!(written.get(), 1, "seen less and not walked: nothing new");
    widen(&pool, &scope(), ENTRY, 10, None);
    assert_eq!(reach(&pool, &scope(), ENTRY).map(|r| r.through), Some(10));
}

#[test]
fn each_source_show_audio_and_entry_keeps_its_own() {
    let pool = pool();
    keep_not_carried(&pool, &scope(), ENTRY, AT);
    widen(&pool, &scope(), ENTRY, 9, None);
    for (scope, entry) in [
        (ShowScope::new(ORDER[1], "7", Audio::Sub), ENTRY),
        (ShowScope::new(ORDER[0], "8", Audio::Sub), ENTRY),
        (ShowScope::new(ORDER[0], "7", Audio::Dub), ENTRY),
        (scope(), ENTRY + 1),
    ] {
        assert_eq!(reach(&pool, &scope, entry), None, "{scope:?} {entry}");
        assert_eq!(carried(&pool, &scope, entry, AT), None, "{scope:?} {entry}");
    }
}

#[test]
fn carried_is_kept_thirty_days_for_a_finished_show_and_a_day_for_one_on_air() {
    let pool = pool();
    keep_carried(&pool, &scope(), ENTRY, true, AT);
    assert_eq!(
        carried(&pool, &scope(), ENTRY, AT + 30 * DAY - 1),
        Some(true)
    );
    assert_eq!(carried(&pool, &scope(), ENTRY, AT + 30 * DAY), None);
    keep_carried(&pool, &scope(), ENTRY, false, AT);
    assert_eq!(carried(&pool, &scope(), ENTRY, AT + DAY - 1), Some(true));
    assert_eq!(carried(&pool, &scope(), ENTRY, AT + DAY), None);
}

#[test]
fn not_carried_is_kept_a_week() {
    let pool = pool();
    keep_not_carried(&pool, &scope(), ENTRY, AT);
    assert_eq!(
        carried(&pool, &scope(), ENTRY, AT + 7 * DAY - 1),
        Some(false)
    );
    assert_eq!(carried(&pool, &scope(), ENTRY, AT + 7 * DAY), None);
}

#[test]
fn a_fact_from_a_clock_since_set_back_is_no_fact() {
    let pool = pool();
    keep_not_carried(&pool, &scope(), ENTRY, AT);
    assert_eq!(carried(&pool, &scope(), ENTRY, AT - 1), None);
}

#[test]
fn a_fact_row_lasts_as_long_as_the_fact() {
    let pool = pool();
    for (carried, finished, lasts) in [
        (true, true, 30 * DAY),
        (true, false, DAY),
        (false, true, 7 * DAY),
    ] {
        crate::cache::meta_cache_delete(&pool, &carried_key(&scope(), Place::from(ENTRY)))
            .expect("cleared");
        if carried {
            keep_carried(&pool, &scope(), ENTRY, finished, AT);
        } else {
            keep_not_carried(&pool, &scope(), ENTRY, AT);
        }
        let rows = crate::cache::meta_cache_entries_prefix(&pool, "").expect("rows");
        let (key, _) = rows
            .iter()
            .find(|(_, body)| body.contains("carried"))
            .expect("the fact's row");
        let row = crate::cache::meta_cache_row(&pool, key)
            .expect("read")
            .expect("kept");
        assert_eq!(row.ttl_seconds, lasts, "{carried} {finished}");
    }
}

#[test]
fn the_reach_and_the_fact_survive_a_restart() {
    let dir = tempfile::TempDir::new().expect("scratch");
    let path = dir.path().join("cache.db");
    let now = crate::sources::facts::now();
    {
        let pool = crate::cache::open_pool(&path).expect("cache");
        widen(&pool, &scope(), ENTRY, 9, Some((12, now)));
        keep_carried(&pool, &scope(), ENTRY, true, now);
    }
    let (pool, _) = crate::cache::open_pool_reclaiming(&path).expect("cache again");
    assert_eq!(reach(&pool, &scope(), ENTRY).map(|r| r.through), Some(9));
    assert_eq!(carried(&pool, &scope(), ENTRY, now), Some(true));
}

#[test]
fn rows_that_cannot_be_read_are_nothing_kept() {
    let pool = pool();
    widen(&pool, &scope(), ENTRY, 9, None);
    keep_carried(&pool, &scope(), ENTRY, true, AT);
    for (key, _) in crate::cache::meta_cache_entries_prefix(&pool, "").expect("rows") {
        crate::cache::meta_cache_put(&pool, &key, "spoilt", 3_600).expect("spoil");
    }
    assert_eq!(reach(&pool, &scope(), ENTRY), None);
    assert_eq!(carried(&pool, &scope(), ENTRY, AT), None);
}

proptest::proptest! {
    #[test]
    fn two_places_are_kept_apart_and_one_place_is_kept_once(
        a in (1u32..=100_000, 1u32..=5_000),
        b in (1u32..=100_000, 1u32..=5_000),
    ) {
        let place = |(entry, first): (u32, u32)| Place { entry, first };
        let (a, b) = (place(a), place(b));
        proptest::prop_assert_eq!(
            reach_key(&scope(), a) == reach_key(&scope(), b),
            a == b
        );
        proptest::prop_assert_eq!(
            carried_key(&scope(), a) == carried_key(&scope(), b),
            a == b
        );
        // A show alone on its entry keeps the key it always had.
        proptest::prop_assert_eq!(
            reach_key(&scope(), Place::from(a.entry)),
            reach_key(&scope(), Place { entry: a.entry, first: 1 })
        );
    }
}

#[test]
fn widenings_that_overlap_keep_the_widest() {
    // Checks of one show run at once on several threads, each
    // widening the kept reach to what its walk saw. Whatever order
    // their reads and writes interleave in, the widest stands. The
    // interleaving is the scheduler's, so the round is run many times
    // over: one lost widening in any of them fails the case.
    let values = |t: u32| (0..150u32).map(move |n| 1 + (n * 8 + t) % 1_200);
    let widest = (0..8u32).flat_map(values).max();
    for _ in 0..40 {
        let pool = pool();
        let threads: Vec<_> = (0..8u32)
            .map(|t| {
                let pool = pool.clone();
                std::thread::spawn(move || {
                    for seen in values(t) {
                        widen(&pool, &scope(), ENTRY, seen, None);
                    }
                })
            })
            .collect();
        for thread in threads {
            thread.join().expect("widened");
        }
        assert_eq!(reach(&pool, &scope(), ENTRY).map(|r| r.through), widest);
    }
}

#[test]
fn a_no_for_the_first_episode_never_outlasts_a_show_seen_at_the_same_moment() {
    // One check hears no for the show's first episode over and over
    // while another sees an episode once, so the sighting lands in the
    // middle of a no's look and its write. However they interleave,
    // the show seen is not kept as not carried. The round is run many
    // times over.
    for _ in 0..400 {
        let pool = pool();
        let start = std::sync::Arc::new(std::sync::Barrier::new(2));
        let no = {
            let (pool, start) = (pool.clone(), start.clone());
            std::thread::spawn(move || {
                start.wait();
                for _ in 0..50 {
                    keep_not_carried(&pool, &scope(), ENTRY, AT);
                }
            })
        };
        let seen = {
            let pool = pool.clone();
            std::thread::spawn(move || {
                start.wait();
                std::thread::yield_now();
                keep_carried(&pool, &scope(), ENTRY, true, AT);
                widen(&pool, &scope(), ENTRY, 5, None);
            })
        };
        seen.join().expect("kept");
        no.join().expect("kept");
        assert_eq!(carried(&pool, &scope(), ENTRY, AT), Some(true));
    }
    // With nothing seen, the no is kept.
    let pool = pool();
    keep_not_carried(&pool, &scope(), ENTRY, AT);
    assert_eq!(carried(&pool, &scope(), ENTRY, AT), Some(false));
}

#[test]
fn a_no_is_not_kept_over_a_standing_carried() {
    let pool = pool();
    keep_carried(&pool, &scope(), ENTRY, true, AT);
    keep_not_carried(&pool, &scope(), ENTRY, AT + 1);
    assert_eq!(carried(&pool, &scope(), ENTRY, AT + 1), Some(true));
}

#[test]
fn a_no_is_not_kept_over_a_kept_reach() {
    // A reach kept with "carried" lapsed: the source was seen with
    // episodes, so the no does not say it lacks the show.
    let pool = pool();
    widen(&pool, &scope(), ENTRY, 4, None);
    keep_not_carried(&pool, &scope(), ENTRY, AT);
    assert_eq!(carried(&pool, &scope(), ENTRY, AT), None);
}
