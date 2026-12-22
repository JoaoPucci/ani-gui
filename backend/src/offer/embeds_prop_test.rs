//! Properties of what a source asked by number is read to lack, and of
//! the lack its pages are read against.

use proptest::prelude::*;

use super::*;
use crate::offer::merge::Holdings;
use crate::sources::Filing;

fn standing() -> impl Strategy<Value = Standing> {
    prop_oneof![
        Just(Standing::Usable),
        Just(Standing::Unusable),
        Just(Standing::Silent)
    ]
}

fn facts() -> impl Strategy<Value = Facts> {
    prop_oneof![
        Just(Facts::Unknown),
        Just(Facts::NotCarried),
        Just(Facts::NothingNamed),
        (
            proptest::option::of(0u32..20),
            proptest::collection::vec(0u32..20, 0..4)
        )
            .prop_map(|(reach, absent)| Facts::Carried(Holdings {
                reach,
                absent,
                extras: Vec::new(),
                versions: Vec::new(),
            })),
    ]
}

fn filing() -> impl Strategy<Value = Filing> {
    prop_oneof![
        Just(Filing::Unread),
        Just(Filing::NoEntry),
        Just(Filing::Alone),
        Just(Filing::Unexplained),
        (0u32..30, 0u32..30).prop_map(|(lead, count)| Filing::Shared { lead, count }),
    ]
}

fn show(mal_id: Option<u32>, filing: Filing, episode_count: Option<u32>) -> ShowQuery {
    ShowQuery {
        kitsu_id: "7".to_string(),
        title: String::new(),
        aliases: Vec::new(),
        mal_id,
        episode_count,
        year: None,
        subtype: None,
        status: None,
        filing,
        episodes: Vec::new(),
    }
}

proptest! {
    /// A silent source lacks nothing, whatever it kept; any other lacks
    /// the whole show exactly when it said it does not carry it, and
    /// the first episode alone exactly when it read how far it goes
    /// and does not hold that episode.
    #[test]
    fn a_source_lacks_what_it_said_and_a_silent_one_nothing(
        standing in standing(),
        facts in facts(),
    ) {
        let view = SourceView { standing, facts: facts.clone(), pending: false };
        let expected = match (&facts, standing) {
            (_, Standing::Silent) => None,
            (Facts::NotCarried, _) => Some(true),
            (Facts::Carried(held), _) if held.reach.is_some() && !held.holds(FIRST) => {
                Some(false)
            }
            _ => None,
        };
        prop_assert_eq!(lack_of(&view), expected);
    }

    /// A lack is of the first episode, at the number the entry gives
    /// it, and only for a show asked by an entry whose first episode is
    /// the show's.
    #[test]
    fn a_lack_is_of_the_first_episode_as_its_entry_numbers_it(
        mal_id in proptest::option::of(1u32..90_000),
        filing in filing(),
    ) {
        let show = show(mal_id, filing, None);
        let got = lacking(&show, SourceId::Zokoanime);
        let expected = match (filing, mal_id) {
            (Filing::Alone, Some(entry)) => Some((entry, 1)),
            (Filing::Shared { lead, count }, Some(entry)) if count >= 1 => {
                Some((entry, lead + 1))
            }
            _ => None,
        };
        prop_assert_eq!(
            got.map(|lack| (lack.source, lack.entry, lack.episode)),
            expected.map(|(entry, at)| (SourceId::Zokoanime, entry, Some(at)))
        );
    }

    /// Only a show of one episode is read as a whole from its first.
    #[test]
    fn only_a_show_of_one_episode_is_one(count in proptest::option::of(0u32..30)) {
        let show = show(Some(1), Filing::Alone, count);
        prop_assert_eq!(one_episode(&show), count == Some(1));
    }
}
