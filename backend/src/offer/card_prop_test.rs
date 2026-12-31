//! Property coverage for a card's verdict, against what the design
//! asks of it in words.

use proptest::prelude::*;

use super::*;

fn said() -> impl Strategy<Value = Said> {
    prop_oneof![
        Just(Said::Yes),
        Just(Said::No),
        Just(Said::NotKnown),
        Just(Said::Unreached),
        Just(Said::Unasked)
    ]
}

fn sources() -> impl Strategy<Value = Vec<Said>> {
    proptest::collection::vec(said(), 0..6)
}

fn verdicts() -> impl Strategy<Value = Verdict> {
    prop_oneof![
        Just(Verdict::Yes),
        Just(Verdict::No),
        Just(Verdict::NotKnown),
        Just(Verdict::Unreached)
    ]
}

/// Any of a source's answers to "do you carry the show".
fn answer() -> impl Strategy<Value = Result<bool, SourceError>> {
    prop_oneof![
        any::<bool>().prop_map(Ok),
        Just(Err(SourceError::NotCarried)),
        Just(Err(SourceError::NothingNamed)),
        Just(Err(SourceError::Inconclusive)),
        Just(Err(SourceError::NoSuchEpisode)),
        Just(Err(SourceError::Unreachable(
            crate::error::AniError::Network
        ))),
        Just(Err(SourceError::Unreachable(
            crate::error::AniError::Timeout
        ))),
        Just(Err(SourceError::Unreachable(
            crate::error::AniError::GateRefused
        ))),
    ]
}

/// The kept answer of one source, whatever it kept and however it
/// stands, as the check reads it before a card is told its verdict.
fn kept_offer() -> impl Strategy<Value = crate::offer::merge::ShowOffer> {
    use crate::offer::merge::{merge, Asked, Facts, Holdings, SourceView, Standing};
    let facts = prop_oneof![
        Just(Facts::Unknown),
        Just(Facts::NotCarried),
        (proptest::option::of(1u32..30)).prop_map(|reach| Facts::Carried(Holdings {
            reach,
            absent: Vec::new(),
            extras: Vec::new(),
            versions: Vec::new(),
        })),
    ];
    let standing = prop_oneof![
        Just(Standing::Usable),
        Just(Standing::Unusable),
        Just(Standing::Silent),
    ];
    (
        proptest::collection::vec((standing, facts), 0..3),
        proptest::option::of(1u32..30),
    )
        .prop_map(|(views, count)| {
            let views: Vec<SourceView> = views
                .into_iter()
                .map(|(standing, facts)| SourceView {
                    standing,
                    facts,
                    pending: false,
                })
                .collect();
            merge(
                &Asked {
                    ceiling: count.map_or(
                        crate::sources::Ceiling::Unknown,
                        crate::sources::Ceiling::Count,
                    ),
                },
                &views,
            )
        })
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
    /// source to ask and every one said no; unreached exactly when one
    /// was tried and every one tried could not be reached, those that
    /// could not be asked aside.
    #[test]
    fn the_verdict_is_what_the_sources_said_together(said in sources()) {
        let expected = if said.contains(&Said::Yes) {
            Verdict::Yes
        } else if !said.is_empty() && said.iter().all(|s| *s == Said::No) {
            Verdict::No
        } else if said.contains(&Said::Unreached)
            && said.iter().all(|s| matches!(s, Said::Unreached | Said::Unasked))
        {
            Verdict::Unreached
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

    /// A source that cannot be asked was not tried: it says its kept
    /// no, or that it was not asked, and never that it could not be
    /// reached.
    #[test]
    fn a_source_that_cannot_be_asked_was_not_tried(answer in answer()) {
        let said = Said::of(&answer, false);
        prop_assert!(matches!(said, Said::No | Said::Unasked), "{said:?}");
    }

    /// A source that can be asked says yes exactly when it answered
    /// that it carries the show, no exactly when it answered that it
    /// does not (or its list names nothing for it), and otherwise
    /// says nothing either way.
    #[test]
    fn a_source_that_can_be_asked_says_what_it_answered(answer in answer()) {
        let expected = match &answer {
            Ok(true) => Said::Yes,
            Ok(false) | Err(SourceError::NotCarried | SourceError::NothingNamed) => Said::No,
            Err(SourceError::Unreachable(_)) => Said::Unreached,
            Err(_) => Said::NotKnown,
        };
        prop_assert_eq!(Said::of(&answer, true), expected);
    }

    /// A card is told its verdict whatever was kept: playable only on
    /// a yes, and unsettled only when nothing is known.
    #[test]
    fn a_card_is_told_exactly_its_verdict(kept in kept_offer(), verdict in verdicts()) {
        let told = told(kept, verdict);
        prop_assert_eq!(told.available, verdict == Verdict::Yes);
        prop_assert_eq!(
            told.unsettled.is_some(),
            matches!(verdict, Verdict::NotKnown | Verdict::Unreached)
        );
        prop_assert_eq!(
            told.unsettled == Some(crate::offer::merge::Unsettled::Unreachable),
            verdict == Verdict::Unreached
        );
    }

    /// Telling a card its verdict changes nothing else of the answer,
    /// marks a change as a change, and told twice is told once.
    #[test]
    fn telling_a_card_its_verdict_touches_only_the_verdict(kept in kept_offer(), verdict in verdicts()) {
        let told_once = told(kept.clone(), verdict);
        prop_assert_eq!(told(told_once.clone(), verdict), told_once.clone());
        let changed = (kept.available, kept.unsettled) != (told_once.available, told_once.unsettled);
        prop_assert_eq!(told_once.revision != kept.revision, changed);
        let mut put_back = told_once;
        put_back.available = kept.available;
        put_back.unsettled = kept.unsettled;
        put_back.revision = kept.revision.clone();
        prop_assert_eq!(put_back, kept);
    }
}

#[path = "card_table_test.rs"]
mod table;
