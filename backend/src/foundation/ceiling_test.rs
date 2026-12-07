//! How far a survey is asked to look: Kitsu's count for a finished
//! show, and for one on air a hint from Kitsu's air dates, then
//! AniList's aired count, then nothing.

use std::num::NonZeroU32;

use super::*;

/// 2026-12-07, as days since 1970-01-01.
const TODAY: i64 = 20_794;

/// An episode dated `days` from today, or undated.
fn episode(number: u32, days: Option<i64>) -> EpisodeFacts {
    EpisodeFacts {
        number,
        length_minutes: NonZeroU32::new(24),
        aired_on: days.map(|d| TODAY + d),
    }
}

fn on_air<'a>(episodes: &'a [EpisodeFacts]) -> Evidence<'a> {
    Evidence {
        finished: false,
        count: None,
        episodes,
        list_end: None,
        anilist_aired: None,
        today: TODAY,
    }
}

#[test]
fn a_finished_shows_ceiling_is_kitsus_count() {
    let evidence = Evidence {
        finished: true,
        count: Some(26),
        // Neither hint is consulted.
        anilist_aired: Some(12),
        ..on_air(&[])
    };
    assert_eq!(ceiling(&evidence), Ceiling::Count(26));
}

#[test]
fn a_finished_show_kitsu_gives_no_count_for_falls_to_the_hints() {
    let finished = Evidence {
        finished: true,
        ..on_air(&[])
    };
    assert_eq!(ceiling(&finished), Ceiling::Unknown);
    let zero = Evidence {
        count: Some(0),
        anilist_aired: Some(9),
        ..finished
    };
    assert_eq!(ceiling(&zero), Ceiling::Hint(9));
}

#[test]
fn a_show_on_air_is_hinted_by_kitsus_newest_aired_episode() {
    // Aired three weeks, two weeks and one week ago; the next is
    // dated a week from now.
    let episodes = [
        episode(1, Some(-21)),
        episode(2, Some(-14)),
        episode(3, Some(-7)),
        episode(4, Some(7)),
    ];
    assert_eq!(ceiling(&on_air(&episodes)), Ceiling::Hint(3));
}

#[test]
fn an_episode_dated_today_has_aired() {
    // The date has no time, so the day it names counts whole.
    let episodes = [
        episode(1, Some(-7)),
        episode(2, Some(0)),
        episode(3, Some(1)),
    ];
    assert_eq!(ceiling(&on_air(&episodes)), Ceiling::Hint(2));
}

#[test]
fn kitsus_dates_come_before_anilists_count() {
    let episodes = [episode(1, Some(-7)), episode(2, Some(7))];
    let evidence = Evidence {
        anilist_aired: Some(5),
        ..on_air(&episodes)
    };
    assert_eq!(ceiling(&evidence), Ceiling::Hint(1));
}

#[test]
fn with_no_dated_episode_anilists_count_is_the_hint() {
    // Kitsu lists the episodes and dates none: most shows on air.
    let episodes = [episode(1, None), episode(2, None)];
    let evidence = Evidence {
        anilist_aired: Some(2),
        ..on_air(&episodes)
    };
    assert_eq!(ceiling(&evidence), Ceiling::Hint(2));
    // And with no episode at hand at all.
    let bare = Evidence {
        anilist_aired: Some(2),
        ..on_air(&[])
    };
    assert_eq!(ceiling(&bare), Ceiling::Hint(2));
}

#[test]
fn with_neither_there_is_no_hint() {
    assert_eq!(ceiling(&on_air(&[])), Ceiling::Unknown);
    let undated = [episode(1, None)];
    assert_eq!(ceiling(&on_air(&undated)), Ceiling::Unknown);
}

#[test]
fn the_hint_is_not_held_down_to_kitsus_count() {
    // Kitsu counts twelve and AniList has seen thirteen air.
    let evidence = Evidence {
        count: Some(12),
        anilist_aired: Some(13),
        ..on_air(&[])
    };
    assert_eq!(ceiling(&evidence), Ceiling::Hint(13));
}

#[test]
fn a_first_page_of_a_long_show_is_no_hint() {
    // Episodes 1 to 20 of a show of a thousand, all long aired. The
    // twenty-first is not at hand, so nothing says the run ends here.
    let episodes: Vec<EpisodeFacts> = (1..=20).map(|n| episode(n, Some(-9000))).collect();
    assert_eq!(ceiling(&on_air(&episodes)), Ceiling::Unknown);
    let evidence = Evidence {
        anilist_aired: Some(1100),
        ..on_air(&episodes)
    };
    assert_eq!(ceiling(&evidence), Ceiling::Hint(1100));
}

#[test]
fn the_newest_aired_episode_counts_when_the_list_ends_with_it() {
    // Kitsu adds each episode as it airs, so the newest was the
    // last it listed when the list's last page was read, and nothing
    // came after it.
    let episodes = [episode(1, Some(-14)), episode(2, Some(-7))];
    let evidence = Evidence {
        list_end: Some(2),
        ..on_air(&episodes)
    };
    assert_eq!(ceiling(&evidence), Ceiling::Hint(2));
    // The list is known to run on past it, and what follows is not
    // at hand.
    let runs_on = Evidence {
        list_end: Some(40),
        ..on_air(&episodes)
    };
    assert_eq!(ceiling(&runs_on), Ceiling::Unknown);
}

#[test]
fn the_newest_aired_episode_counts_when_it_is_kitsus_count() {
    // Every episode has aired and Kitsu has not marked the show
    // finished yet.
    let episodes = [episode(11, Some(-14)), episode(12, Some(-7))];
    let evidence = Evidence {
        count: Some(12),
        ..on_air(&episodes)
    };
    assert_eq!(ceiling(&evidence), Ceiling::Hint(12));
}

#[test]
fn the_newest_aired_episode_counts_when_the_next_is_dated_later_than_today() {
    let episodes = [episode(1, Some(-7)), episode(2, Some(1))];
    assert_eq!(ceiling(&on_air(&episodes)), Ceiling::Hint(1));
}

#[test]
fn a_next_episode_with_no_date_is_not_known_to_be_unaired() {
    // Kitsu lists the second episode and gives it no date. That is
    // not Kitsu saying it has not aired: a date nobody entered looks
    // the same. So the first is not known to be the newest, and the
    // hint is AniList's kept count, or none.
    let episodes = [episode(1, Some(-7)), episode(2, None)];
    assert_eq!(ceiling(&on_air(&episodes)), Ceiling::Unknown);
    let evidence = Evidence {
        anilist_aired: Some(2),
        ..on_air(&episodes)
    };
    assert_eq!(ceiling(&evidence), Ceiling::Hint(2));
}

#[test]
fn a_show_with_nothing_aired_has_no_hint() {
    // Its first episode is dated next week.
    let episodes = [episode(1, Some(7)), episode(2, Some(14))];
    assert_eq!(ceiling(&on_air(&episodes)), Ceiling::Unknown);
    // AniList's zero is not a hint either: a hint is an episode.
    let evidence = Evidence {
        anilist_aired: Some(0),
        ..on_air(&episodes)
    };
    assert_eq!(ceiling(&evidence), Ceiling::Unknown);
}

#[test]
fn the_day_in_japan_turns_at_fifteen_hours_utc() {
    // 2026-12-07 00:00 UTC is 09:00 that day in Japan.
    let midnight_utc = 20_794 * 86_400;
    assert_eq!(today_in_japan(midnight_utc), 20_794);
    // 14:59:59 UTC is 23:59:59 in Japan, still the 7th.
    assert_eq!(today_in_japan(midnight_utc + 15 * 3600 - 1), 20_794);
    // 15:00 UTC is midnight in Japan: the 8th.
    assert_eq!(today_in_japan(midnight_utc + 15 * 3600), 20_795);
    assert_eq!(today_in_japan(0), 0);
}

#[test]
fn today_is_the_day_the_dates_are_counted_in() {
    // The same count of days the air dates use.
    assert_eq!(
        crate::account::episode_map_rules::days(Some("2026-12-07")),
        Some(TODAY)
    );
}
