//! Property coverage for how far a survey is asked to look.

use super::*;
use proptest::prelude::*;

const TODAY: i64 = 20_794;

/// Episodes at hand: each number once, in order, some dated around
/// today and some not.
fn episodes() -> impl Strategy<Value = Vec<EpisodeFacts>> {
    proptest::collection::btree_map(1u32..60, proptest::option::of(-40i64..40), 0..24).prop_map(
        |records| {
            records
                .into_iter()
                .map(|(number, days)| EpisodeFacts {
                    number,
                    length_minutes: None,
                    aired_on: days.map(|d| TODAY + d),
                })
                .collect()
        },
    )
}

fn count() -> impl Strategy<Value = Option<u32>> {
    proptest::option::of(prop_oneof![0u32..70, any::<u32>()])
}

/// The newest episode at hand dated today or earlier.
fn newest_aired(episodes: &[EpisodeFacts]) -> Option<u32> {
    episodes
        .iter()
        .filter(|e| e.aired_on.is_some_and(|d| d <= TODAY))
        .map(|e| e.number)
        .max()
}

proptest! {
    /// A finished show with a count is asked up to exactly that
    /// count, whatever the hints say.
    #[test]
    fn a_finished_show_with_a_count_is_asked_up_to_it(
        count in 1u32..,
        episodes in episodes(),
        list_end in proptest::option::of(1u32..70),
        anilist_aired in count(),
    ) {
        let evidence = Evidence {
            finished: true, count: Some(count), episodes: &episodes, list_end, anilist_aired,
            today: TODAY,
        };
        prop_assert_eq!(ceiling(&evidence), Ceiling::Count(count));
    }

    /// A ceiling never names zero episodes, and only a finished show
    /// gets a count.
    #[test]
    fn a_ceiling_names_an_episode_or_nothing(
        finished in any::<bool>(),
        count in count(),
        episodes in episodes(),
        list_end in proptest::option::of(1u32..70),
        anilist_aired in count(),
    ) {
        let evidence = Evidence {
            finished, count, episodes: &episodes, list_end, anilist_aired, today: TODAY,
        };
        match ceiling(&evidence) {
            Ceiling::Count(n) => {
                prop_assert!(finished);
                prop_assert_eq!(Some(n), count);
                prop_assert!(n >= 1);
            }
            Ceiling::Hint(n) => prop_assert!(n >= 1),
            Ceiling::Unknown => {}
        }
    }

    /// A hint from Kitsu's dates is the newest episode at hand that
    /// has aired, and AniList's count cannot change it.
    #[test]
    fn kitsus_dates_decide_before_anilist_is_read(
        count in count(),
        episodes in episodes(),
        list_end in proptest::option::of(1u32..70),
        one in count(),
        other in count(),
    ) {
        let evidence = Evidence {
            finished: false, count, episodes: &episodes, list_end, anilist_aired: None,
            today: TODAY,
        };
        if let Ceiling::Hint(hint) = ceiling(&evidence) {
            prop_assert_eq!(Some(hint), newest_aired(&episodes));
            for anilist_aired in [one, other] {
                let with = Evidence { anilist_aired, ..evidence };
                prop_assert_eq!(ceiling(&with), Ceiling::Hint(hint));
            }
        }
    }

    /// Where Kitsu's dates give no hint, AniList's count is the hint
    /// when it names an episode, and there is none when it does not.
    #[test]
    fn anilists_count_is_the_hint_only_where_kitsus_dates_give_none(
        count in count(),
        episodes in episodes(),
        list_end in proptest::option::of(1u32..70),
        anilist_aired in count(),
    ) {
        let without = Evidence {
            finished: false, count, episodes: &episodes, list_end, anilist_aired: None,
            today: TODAY,
        };
        prop_assume!(ceiling(&without) == Ceiling::Unknown);
        let with = Evidence { anilist_aired, ..without };
        let expected = match anilist_aired {
            Some(n) if n >= 1 => Ceiling::Hint(n),
            _ => Ceiling::Unknown,
        };
        prop_assert_eq!(ceiling(&with), expected);
    }

    /// Kitsu's dates give a hint exactly when what is at hand shows
    /// where the aired run ends: the next episode is at hand and
    /// dated later than today, or the newest aired is where Kitsu's
    /// list was seen to end, or it is Kitsu's count.
    #[test]
    fn kitsus_dates_hint_only_where_the_aired_run_is_seen_to_end(
        count in count(),
        episodes in episodes(),
        list_end in proptest::option::of(1u32..70),
    ) {
        let evidence = Evidence {
            finished: false, count, episodes: &episodes, list_end, anilist_aired: None,
            today: TODAY,
        };
        let seen_to_end = newest_aired(&episodes).filter(|newest| {
            episodes
                .iter()
                .any(|e| e.number == newest + 1 && e.aired_on.is_some_and(|d| d > TODAY))
                || list_end == Some(*newest)
                || count == Some(*newest)
        });
        let expected = seen_to_end.map_or(Ceiling::Unknown, Ceiling::Hint);
        prop_assert_eq!(ceiling(&evidence), expected);
    }

    /// Every instant of one day in Japan reads as that day, and the
    /// day after starts exactly a day later.
    #[test]
    fn a_day_in_japan_is_a_whole_day(day in 1i64..40_000, within in 0u64..86_400) {
        // The day starts nine hours before the same date starts in UTC.
        let start = u64::try_from(day).expect("positive") * 86_400 - 9 * 3600;
        prop_assert_eq!(today_in_japan(start + within), day);
        prop_assert_eq!(today_in_japan(start - 1), day - 1);
        prop_assert_eq!(today_in_japan(start + 86_400), day + 1);
    }
}
