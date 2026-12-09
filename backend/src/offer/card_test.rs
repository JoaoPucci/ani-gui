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
