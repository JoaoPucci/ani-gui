//! Property coverage for the reading of the released check's answer
//! as one source's word.

use proptest::prelude::*;

use super::*;
use crate::commands::availability::{AvailabilityResponse, UnsettledReason};

fn provider() -> impl Strategy<Value = Option<ProviderId>> {
    prop_oneof![
        Just(None),
        Just(Some(ProviderId::TestA)),
        Just(Some(ProviderId::TestB)),
    ]
}

fn unsettled() -> impl Strategy<Value = Option<UnsettledReason>> {
    prop_oneof![
        4 => Just(None),
        1 => Just(Some(UnsettledReason::Refused)),
        1 => Just(Some(UnsettledReason::Unanswered)),
        1 => Just(Some(UnsettledReason::PastAffinity)),
        1 => Just(Some(UnsettledReason::Superseded)),
    ]
}

fn answer() -> impl Strategy<Value = AvailabilityResponse> {
    (
        any::<bool>(),
        proptest::option::of(0u32..2000),
        proptest::collection::vec("[0-9]{1,4}\\.5", 0..3),
        any::<bool>(),
        unsettled(),
        provider(),
    )
        .prop_map(
            |(available, episode_count, extra_episodes, approximate, unsettled, provider)| {
                AvailabilityResponse {
                    available,
                    episode_count,
                    extra_episodes,
                    episode_count_approximate: approximate,
                    gate_refused: false,
                    unsettled,
                    provider,
                    versions: Vec::new(),
                }
            },
        )
}

proptest! {
    /// A survey is read only off a settled "yes" that is this
    /// provider's word, and carries that answer's own count and
    /// extras, the count unless it was never read off the listing.
    #[test]
    fn a_survey_is_only_ever_this_providers_settled_yes(answer in answer()) {
        let mine = ProviderId::TestA;
        let said = read(&answer, mine);
        let yes = answer.unsettled.is_none() && answer.provider == Some(mine) && answer.available;
        prop_assert_eq!(said.is_ok(), yes);
        if let Ok(survey) = &said {
            prop_assert_eq!(&survey.extras, &answer.extra_episodes);
            if answer.episode_count_approximate {
                prop_assert_eq!(survey.reach, None);
            } else {
                prop_assert_eq!(survey.reach, answer.episode_count);
            }
        }
    }

    /// The show is denied only by a settled answer: a "no" that is
    /// this provider's word, or a refusal by name. No other answer
    /// says anything of the show, and none speaks to the source's
    /// health, since each is an answer.
    #[test]
    fn a_denial_is_a_settled_no_or_a_refusal_by_name(answer in answer()) {
        let mine = ProviderId::TestA;
        let Err(failed) = read(&answer, mine) else { return Ok(()); };
        prop_assert!(!failed.feeds_health());
        let refused = answer.unsettled == Some(UnsettledReason::Refused);
        let no = answer.unsettled.is_none() && answer.provider == Some(mine) && !answer.available;
        prop_assert_eq!(failed.denies_the_show(), refused || no);
        prop_assert_eq!(matches!(failed, SourceError::NothingNamed), refused);
    }
}
