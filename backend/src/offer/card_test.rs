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
    for unsettled in [
        SourceError::Unreachable(AniError::Timeout),
        SourceError::Unreachable(AniError::Network),
        SourceError::Inconclusive,
        SourceError::NoSuchEpisode,
    ] {
        assert_eq!(usable(Err(unsettled)), Said::NotKnown);
    }
}

#[test]
fn a_source_that_cannot_be_asked_says_only_its_kept_no() {
    let down = |answer: Result<bool, SourceError>| Said::of(&answer, false);
    // A "not here" it kept still stands for as long as it is kept.
    assert_eq!(down(Ok(false)), Said::No);
    assert_eq!(down(Err(SourceError::NotCarried)), Said::No);
    // What it holds cannot be played while it cannot be asked.
    assert_eq!(down(Ok(true)), Said::NotKnown);
    assert_eq!(down(Err(SourceError::Inconclusive)), Said::NotKnown);
    assert_eq!(
        down(Err(SourceError::Unreachable(AniError::Network))),
        Said::NotKnown
    );
}

/// What the kept facts of nobody come to: nothing offered, and no
/// verdict.
fn nothing_kept() -> crate::offer::merge::ShowOffer {
    use crate::offer::merge::{merge, Asked, Place};
    merge(
        &Asked {
            place: Place::default(),
            kitsu_count: Some(12),
            ceiling: crate::sources::Ceiling::Count(12),
            other_audio: None,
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
