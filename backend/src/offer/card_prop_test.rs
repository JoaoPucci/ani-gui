//! Property coverage for a card's verdict, against what the design
//! asks of it in words.

use proptest::prelude::*;

use super::*;

fn said() -> impl Strategy<Value = Said> {
    prop_oneof![Just(Said::Yes), Just(Said::No), Just(Said::NotKnown)]
}

fn sources() -> impl Strategy<Value = Vec<Said>> {
    proptest::collection::vec(said(), 0..6)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    /// Whenever some source that can address the show has no definite
    /// answer and none said yes, the verdict is not known, however
    /// many others said no.
    #[test]
    fn a_source_without_a_definite_answer_keeps_a_no_from_being_said(said in sources()) {
        let undecided = said.contains(&Said::NotKnown);
        let none_yes = !said.contains(&Said::Yes);
        if undecided && none_yes {
            prop_assert_eq!(verdict(&said), Verdict::NotKnown);
        }
    }

    /// Yes exactly when a source said yes; no exactly when there was a
    /// source to ask and every one said no.
    #[test]
    fn the_verdict_is_what_the_sources_said_together(said in sources()) {
        let expected = if said.contains(&Said::Yes) {
            Verdict::Yes
        } else if !said.is_empty() && said.iter().all(|s| *s == Said::No) {
            Verdict::No
        } else {
            Verdict::NotKnown
        };
        prop_assert_eq!(verdict(&said), expected);
    }

    /// The order the sources were asked in decides nothing.
    #[test]
    fn the_order_the_sources_answered_in_changes_nothing(said in sources(), turn in 0usize..6) {
        let mut turned = said.clone();
        if !turned.is_empty() {
            let by = turn % turned.len();
            turned.rotate_left(by);
        }
        prop_assert_eq!(verdict(&turned), verdict(&said));
    }

    /// A source that cannot be asked never makes a show playable,
    /// whatever it kept.
    #[test]
    fn a_source_that_cannot_be_asked_never_says_yes(
        kept in proptest::option::of(any::<bool>()),
        failed in 0usize..5,
    ) {
        let answer = match kept {
            Some(carried) => Ok(carried),
            None => Err(match failed {
                0 => SourceError::NotCarried,
                1 => SourceError::NothingNamed,
                2 => SourceError::Inconclusive,
                3 => SourceError::NoSuchEpisode,
                _ => SourceError::Unreachable(crate::error::AniError::Network),
            }),
        };
        prop_assert_ne!(Said::of(&answer, false), Said::Yes);
    }
}
