//! What a card is told, from what each source said.

use super::*;
use crate::error::AniError;

#[test]
fn any_source_that_has_the_show_makes_it_playable() {
    use Said::{No, NotKnown, Yes};
    assert_eq!(verdict(&[Yes]), Verdict::Yes);
    assert_eq!(verdict(&[No, Yes]), Verdict::Yes);
    assert_eq!(verdict(&[NotKnown, No, Yes]), Verdict::Yes);
}

#[test]
fn only_every_source_saying_no_is_a_no() {
    use Said::{No, NotKnown};
    assert_eq!(verdict(&[No]), Verdict::No);
    assert_eq!(verdict(&[No, No, No]), Verdict::No);
    assert_eq!(verdict(&[No, NotKnown]), Verdict::NotKnown);
    assert_eq!(verdict(&[NotKnown, No, No]), Verdict::NotKnown);
}

#[test]
fn with_no_source_to_ask_nothing_is_known() {
    // A show no switched-on source can address was asked of nobody:
    // nobody said it is not there.
    assert_eq!(verdict(&[]), Verdict::NotKnown);
}

#[test]
fn a_source_that_can_be_asked_says_what_it_answered() {
    let usable = |answer: Result<bool, SourceError>| Said::of(&answer, true);
    assert_eq!(usable(Ok(true)), Said::Yes);
    assert_eq!(usable(Ok(false)), Said::No);
    assert_eq!(usable(Err(SourceError::NotCarried)), Said::No);
    // A list that names nothing for the show denies it, as the
    // released check's refusal by name does.
    assert_eq!(usable(Err(SourceError::NothingNamed)), Said::No);
    // Reached, and nothing it said settles it.
    for unsettled in [SourceError::Inconclusive, SourceError::NoSuchEpisode] {
        assert_eq!(usable(Err(unsettled)), Said::NotKnown);
    }
    // Asked, and not reached at all.
    for unreached in [
        SourceError::Unreachable(AniError::Timeout),
        SourceError::Unreachable(AniError::Network),
        SourceError::Unreachable(AniError::GateRefused),
    ] {
        assert_eq!(usable(Err(unreached)), Said::Unreached);
    }
}

#[test]
fn a_check_that_could_reach_no_source_says_so() {
    use Said::{No, NotKnown, Unasked, Unreached, Yes};
    assert_eq!(verdict(&[Unreached]), Verdict::Unreached);
    assert_eq!(
        verdict(&[Unreached, Unreached, Unreached]),
        Verdict::Unreached
    );
    // A source that answered at all is a site that answers.
    assert_eq!(verdict(&[Unreached, No]), Verdict::NotKnown);
    assert_eq!(verdict(&[NotKnown, Unreached]), Verdict::NotKnown);
    assert_eq!(verdict(&[Unreached, Yes]), Verdict::Yes);
    // One that could not be asked was not tried: the ones that were
    // could not be reached all the same.
    assert_eq!(verdict(&[Unasked, Unreached]), Verdict::Unreached);
    assert_eq!(
        verdict(&[Unreached, Unasked, Unreached]),
        Verdict::Unreached
    );
    // With none tried, nothing says the sites are out of reach.
    assert_eq!(verdict(&[Unasked]), Verdict::NotKnown);
    assert_eq!(verdict(&[Unasked, Unasked]), Verdict::NotKnown);
}

#[test]
fn a_card_whose_check_reached_no_source_is_told_so_on_the_wire() {
    use crate::offer::merge::Unsettled;
    let told = told(nothing_kept(), Verdict::Unreached);
    assert!(!told.available);
    assert_eq!(told.unsettled, Some(Unsettled::Unreachable));
    assert_eq!(
        serde_json::to_value(&told).expect("serializes")["unsettled"],
        "unreachable"
    );
}

#[test]
fn a_source_that_cannot_be_asked_says_only_its_kept_no() {
    let down = |answer: Result<bool, SourceError>| Said::of(&answer, false);
    // A "not here" it kept still stands for as long as it is kept.
    assert_eq!(down(Ok(false)), Said::No);
    assert_eq!(down(Err(SourceError::NotCarried)), Said::No);
    // What it holds cannot be played while it cannot be asked, and
    // it was not asked: it was neither reached nor tried.
    assert_eq!(down(Ok(true)), Said::Unasked);
    assert_eq!(down(Err(SourceError::Inconclusive)), Said::Unasked);
    assert_eq!(
        down(Err(SourceError::Unreachable(AniError::Network))),
        Said::Unasked
    );
}

/// What the kept facts of nobody come to: nothing offered, and no
/// verdict.
fn nothing_kept() -> crate::offer::merge::ShowOffer {
    use crate::offer::merge::{merge, Asked};
    merge(
        &Asked {
            ceiling: crate::sources::Ceiling::Count(12),
        },
        &[],
    )
}

#[test]
fn a_card_is_told_its_verdict_whatever_was_kept() {
    use crate::offer::merge::Unsettled;
    let kept = nothing_kept();
    assert_eq!(kept.unsettled, Some(Unsettled::Unanswered));

    let yes = told(kept.clone(), Verdict::Yes);
    assert!(yes.available);
    assert_eq!(yes.unsettled, None);

    let no = told(kept.clone(), Verdict::No);
    assert!(!no.available);
    // A verdict, which the page leaves a finished show's card out on.
    assert_eq!(no.unsettled, None);

    let unknown = told(kept.clone(), Verdict::NotKnown);
    assert!(!unknown.available);
    assert_eq!(unknown.unsettled, Some(Unsettled::Unanswered));
    assert_eq!(unknown, kept);

    // What changed is marked as changed.
    assert_ne!(yes.revision, kept.revision);
    assert_ne!(no.revision, kept.revision);
    assert_ne!(yes.revision, no.revision);
}

#[test]
fn a_card_told_what_its_kept_facts_already_say_is_told_nothing_new() {
    let kept = told(nothing_kept(), Verdict::Yes);
    assert_eq!(told(kept.clone(), Verdict::Yes), kept);
    let kept = told(nothing_kept(), Verdict::No);
    assert_eq!(told(kept.clone(), Verdict::No), kept);
}
