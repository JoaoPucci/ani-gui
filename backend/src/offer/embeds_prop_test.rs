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

fn show(mal_id: Option<u32>, filing: Filing) -> ShowQuery {
    ShowQuery {
        kitsu_id: "7".to_string(),
        title: String::new(),
        aliases: Vec::new(),
        mal_id,
        episode_count: None,
        year: None,
        subtype: None,
        status: None,
        filing,
        episodes: Vec::new(),
    }
}

proptest! {
    /// A silent source never lacks anything, whatever it kept.
    #[test]
    fn a_silent_source_lacks_nothing(facts in facts()) {
        let view = SourceView { standing: Standing::Silent, facts, pending: false };
        prop_assert_eq!(lack_of(&view), None);
    }

    /// A source that answered and said nothing settling (nothing read,
    /// or nothing named) lacks nothing; one that said "not carried"
    /// lacks the whole show, wherever it stands.
    #[test]
    fn only_a_said_lack_is_a_lack(standing in standing()) {
        prop_assume!(standing != Standing::Silent);
        for facts in [Facts::Unknown, Facts::NothingNamed] {
            let view = SourceView { standing, facts, pending: false };
            prop_assert_eq!(lack_of(&view), None);
        }
        let view = SourceView { standing, facts: Facts::NotCarried, pending: false };
        prop_assert_eq!(lack_of(&view), Some(true));
    }

    /// A source that carries the show lacks the first episode alone
    /// exactly when it read how far it goes and noted that episode
    /// missing, or reaches no episode.
    #[test]
    fn a_carrying_source_lacks_only_the_first_episode(
        reach in proptest::option::of(0u32..20),
        noted in any::<bool>(),
    ) {
        let held = Holdings {
            reach,
            absent: if noted { vec![FIRST] } else { Vec::new() },
            extras: Vec::new(),
            versions: Vec::new(),
        };
        let view = SourceView {
            standing: Standing::Usable,
            facts: Facts::Carried(held),
            pending: false,
        };
        let lacks_it = reach.is_some_and(|reach| reach == 0 || noted);
        prop_assert_eq!(lack_of(&view), lacks_it.then_some(false));
    }

    /// A lack is of the first episode, at the number the entry gives
    /// it, and only for a show asked by an entry whose first episode is
    /// the show's.
    #[test]
    fn a_lack_is_of_the_first_episode_as_its_entry_numbers_it(
        mal_id in proptest::option::of(1u32..90_000),
        filing in filing(),
        id in proptest::sample::select(crate::sources::registry::ORDER.to_vec()),
    ) {
        let show = show(mal_id, filing);
        let got = lacking(&show, id);
        let expected = match (filing, mal_id) {
            (Filing::Alone, Some(entry)) => Some((entry, 1)),
            (Filing::Shared { lead, count }, Some(entry)) if count >= 1 => {
                Some((entry, lead + 1))
            }
            _ => None,
        };
        prop_assert_eq!(
            got.map(|lack| (lack.source, lack.entry, lack.episode)),
            expected.map(|(entry, at)| (id, entry, Some(at)))
        );
    }
}
