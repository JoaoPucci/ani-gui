//! What a source asked by number reads of a kept reach, over every
//! filing and reach, and what its kept facts tell each kind of request
//! with the site closed.

use proptest::prelude::*;

use super::told::from_kept;
use super::within;
use crate::sources::by_number::reach::Reach;
use crate::sources::by_number::source::tests::show;
use crate::sources::{Filing, RequestClass, SourceError};

proptest! {
    #[test]
    fn a_kept_reach_is_read_within_the_part_and_otherwise_whole(
        through in 0u32..5_000,
        asked_to in 0u32..5_000,
        asked_at in 0u64..4_000_000_000,
        lead in 0u32..2_000,
        count in 1u32..2_000,
    ) {
        let reach = Reach { through, asked_to, asked_at };
        let shared = within(&show(Filing::Shared { lead, count }), reach);
        prop_assert_eq!(shared.through, through.min(count));
        prop_assert_eq!((shared.asked_to, shared.asked_at), (asked_to, asked_at));
        prop_assert_eq!(within(&show(Filing::Alone), reach), reach);
    }
}

fn class() -> impl Strategy<Value = RequestClass> {
    prop_oneof![
        Just(RequestClass::ShowPage),
        Just(RequestClass::CardCheck),
        Just(RequestClass::Recheck),
        Just(RequestClass::ViewerPlay),
        Just(RequestClass::Preparing),
    ]
}

proptest! {
    /// What kept facts say with the site closed: a "not carried" that
    /// stands is said to every request; a check again is told how far
    /// the kept reach goes, however old; every other request only
    /// what still vouches. A check again is never told less than any
    /// other request.
    #[test]
    fn a_closed_read_tells_a_check_again_how_far_the_source_was_seen(
        reach in proptest::option::of((0u32..50, 0u32..50, 0u64..20_000)),
        carried in proptest::option::of(any::<bool>()),
        cap in proptest::option::of(0u32..50),
        now in 0u64..20_000,
        class in class(),
    ) {
        let reach = reach.map(|(through, asked_to, asked_at)| Reach { through, asked_to, asked_at });
        let told = from_kept(reach, carried, cap, now, class);
        if carried == Some(false) {
            prop_assert!(matches!(told, Err(SourceError::NotCarried)));
            return Ok(());
        }
        let vouched = reach.filter(|r| r.vouches(cap, now)).map(|r| r.through);
        let seen = reach.map(|r| r.through).filter(|through| *through > 0);
        let expected = if class == RequestClass::Recheck { vouched.or(seen) } else { vouched };
        match told {
            Ok(survey) => {
                let said = survey.reach;
                if expected.is_some() {
                    prop_assert_eq!(said, expected);
                } else {
                    prop_assert_eq!(said, None);
                    prop_assert!(seen.is_some() || carried == Some(true));
                }
            }
            Err(error) => {
                prop_assert!(matches!(error, SourceError::Inconclusive));
                prop_assert!(expected.is_none() && seen.is_none() && carried != Some(true));
            }
        }
        let other = from_kept(reach, carried, cap, now, RequestClass::ShowPage)
            .ok()
            .and_then(|survey| survey.reach);
        let again = from_kept(reach, carried, cap, now, RequestClass::Recheck)
            .ok()
            .and_then(|survey| survey.reach);
        prop_assert!(other.is_none() || again == other);
    }
}
