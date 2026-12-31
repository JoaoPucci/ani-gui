//! Whether a play keeps its file as holding the next episode too,
//! held to a written predicate over every combination of what it
//! rests on: Kitsu's length of each of the two episodes, what the
//! length check found of the file, how long the file is, what the
//! source that served it says of the next episode, what another
//! switched-on source keeps, and what was kept of the file before.
//!
//! The predicate is the module docs' three pieces of evidence, all
//! required, and their two exceptions: the length check took the file
//! for a real long file (far from Kitsu's length, the same length as
//! another source's file), it is as long as Kitsu's two lengths
//! together, and the source says it has nothing at the next episode.
//! A source that cannot say holds the join another source keeps for a
//! file as long, where that file splits, with its own file's length;
//! one that did not answer holds nothing. A file the check found near
//! Kitsu's length forgets any join kept for it, and a note that it
//! holds its episode alone stays; one kept before, joined or alone,
//! asks nothing again.
//!
//! The walk runs only in the video sources' mode; with the switch off
//! no play reaches it.

use super::*;

/// Kitsu's length of each episode, when it has one, in minutes.
const MINUTES: u32 = 24;
/// The second source's file, when it confirms the first: a second
/// longer.
const CONFIRMING: f64 = 1.0;
/// Another source's file of another length than any served here.
const OTHER_SECS: u32 = 60 * 60;
/// Where another source's kept file splits: not where Kitsu's length
/// of the first episode would put it.
const OTHER_SPLIT: u32 = 1_400;

/// What the length check finds of the file served first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Check {
    /// Near Kitsu's length: it holds its episode alone.
    Near,
    /// Far, and the same length as the second source's file.
    Confirmed,
    /// Far, and nobody else's file measured.
    Unconfirmed,
}

/// How long the far file is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Length {
    /// As long as both episodes together, as Gintama's first is.
    Two,
    /// Far, and not as long as two: a long premiere, as Daima's is.
    Premiere,
}

/// What the source that served says of the next episode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Says {
    Absent,
    Has,
    CannotSay,
    Unanswered,
}

/// What the third source keeps for its file at the episode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Elsewhere {
    Nothing,
    /// A join for a file as long as the one served.
    AsLong,
    /// A join for a file of another length.
    OtherLength,
}

/// What the source that served kept of its file before the play.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Before {
    Nothing,
    Joined,
    Alone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Case {
    first_minutes: bool,
    second_minutes: bool,
    check: Check,
    length: Length,
    says: Says,
    elsewhere: Elsewhere,
    before: Before,
}

/// What the source that served keeps of its file after the play.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Kept {
    joins: Vec<Join>,
    alone: bool,
    /// The episodes it was asked whether it has.
    asked_next: Vec<u32>,
}

impl Case {
    fn file_secs(self) -> f64 {
        match (self.check, self.length) {
            (Check::Near, _) => NEAR,
            (_, Length::Two) => GINTAMA,
            (_, Length::Premiere) => DAIMA,
        }
    }

    fn files(self) -> [Answer; 3] {
        let secs = self.file_secs();
        match self.check {
            Check::Near => [serve(Some(secs)), serve(Some(secs)), serve(None)],
            Check::Confirmed => [
                serve(Some(secs)),
                serve(Some(secs + CONFIRMING)),
                serve(None),
            ],
            Check::Unconfirmed => [serve(Some(secs)), serve(None), serve(None)],
        }
    }

    fn has(self) -> Result<bool, SourceError> {
        match self.says {
            Says::Absent => Ok(false),
            Says::Has => Ok(true),
            Says::CannotSay => Err(SourceError::Inconclusive),
            Says::Unanswered => Err(SourceError::Unreachable(crate::error::AniError::Network)),
        }
    }

    fn show(self) -> ShowQuery {
        let mut show = lasting(MINUTES);
        for facts in &mut show.episodes {
            let at_hand = match facts.number {
                1 => self.first_minutes,
                2 => self.second_minutes,
                _ => true,
            };
            if !at_hand {
                facts.length_minutes = None;
            }
        }
        show
    }

    /// A join of 1 and 2, `secs` long, split at `split`.
    const fn join(secs: u32, split: u32) -> Join {
        Join {
            first: 1,
            last: 2,
            secs,
            split,
        }
    }

    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    fn served_join(self) -> Join {
        Self::join(self.file_secs().round() as u32, MINUTES * 60)
    }

    /// What was kept of the served file before the play.
    fn kept_before(self) -> Kept {
        Kept {
            joins: match self.before {
                Before::Joined => vec![self.served_join()],
                _ => Vec::new(),
            },
            alone: self.before == Before::Alone,
            asked_next: Vec::new(),
        }
    }

    /// The written predicate.
    fn decided(self) -> Kept {
        let before = self.kept_before();
        // With no length of the episode the check reads nothing.
        if !self.first_minutes {
            return before;
        }
        match self.check {
            Check::Near => {
                return Kept {
                    joins: Vec::new(),
                    ..before
                }
            }
            Check::Unconfirmed => return before,
            Check::Confirmed => {}
        }
        if self.before != Before::Nothing || !self.second_minutes || self.length == Length::Premiere
        {
            return before;
        }
        let asked = Kept {
            asked_next: vec![2],
            ..before
        };
        match (self.says, self.elsewhere) {
            (Says::Absent, _) => Kept {
                joins: vec![self.served_join()],
                ..asked
            },
            // The other source's join, where its file splits, at this
            // file's length.
            (Says::CannotSay, Elsewhere::AsLong) => Kept {
                joins: vec![Join {
                    split: OTHER_SPLIT,
                    ..self.served_join()
                }],
                ..asked
            },
            (Says::Has, _) => Kept {
                alone: true,
                ..asked
            },
            _ => asked,
        }
    }

    async fn played(self) -> Kept {
        let (pool, log) = (pool(), log());
        let own = ShowScope::new(ORDER[0], "7", Audio::Sub);
        match self.before {
            Before::Nothing => {}
            Before::Joined => joins::record(&pool, &own, self.served_join()),
            Before::Alone => joins::note_alone(&pool, &own, 1),
        }
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let elsewhere = match self.elsewhere {
            Elsewhere::Nothing => None,
            Elsewhere::AsLong => Some(Self::join(
                (self.file_secs() + 20.0).round() as u32,
                OTHER_SPLIT,
            )),
            Elsewhere::OtherLength => Some(Self::join(OTHER_SECS, OTHER_SPLIT)),
        };
        if let Some(join) = elsewhere {
            joins::record(&pool, &ShowScope::new(ORDER[2], "7", Audio::Sub), join);
        }
        let sites = sites(&log, self.files(), self.has());
        let played = play_on(&pool, &sites.seats, &self.show(), PLAY).await;
        assert_eq!(played.source, ORDER[0], "{self:?}");
        Kept {
            joins: kept(&pool, ORDER[0]),
            alone: joins::held_alone(&pool, &own, 1),
            asked_next: sites.asked_next(0),
        }
    }
}

fn every_case() -> Vec<Case> {
    let mut cases = Vec::new();
    for first_minutes in [true, false] {
        for second_minutes in [true, false] {
            for check in [Check::Near, Check::Confirmed, Check::Unconfirmed] {
                for length in [Length::Two, Length::Premiere] {
                    for says in [Says::Absent, Says::Has, Says::CannotSay, Says::Unanswered] {
                        for elsewhere in [
                            Elsewhere::Nothing,
                            Elsewhere::AsLong,
                            Elsewhere::OtherLength,
                        ] {
                            for before in [Before::Nothing, Before::Joined, Before::Alone] {
                                cases.push(Case {
                                    first_minutes,
                                    second_minutes,
                                    check,
                                    length,
                                    says,
                                    elsewhere,
                                    before,
                                });
                            }
                        }
                    }
                }
            }
        }
    }
    cases
}

#[test]
fn the_lengths_are_where_the_predicate_says() {
    use crate::offer::joined::holds_both;
    use crate::offer::length_check::{far, same};
    assert!(!far(NEAR, MINUTES));
    assert!(far(GINTAMA, MINUTES) && far(DAIMA, MINUTES));
    assert!(holds_both(GINTAMA, MINUTES, MINUTES));
    assert!(!holds_both(DAIMA, MINUTES, MINUTES));
    assert!(same(GINTAMA, GINTAMA + CONFIRMING) && same(DAIMA, DAIMA + CONFIRMING));
    assert!(same(GINTAMA, GINTAMA + 20.0));
    assert!(!same(GINTAMA, f64::from(OTHER_SECS)) && !same(DAIMA, f64::from(OTHER_SECS)));
}

#[tokio::test]
async fn every_combination_of_the_evidence_keeps_what_the_predicate_says() {
    let cases = every_case();
    let mut differing = Vec::new();
    for case in &cases {
        let got = case.played().await;
        let want = case.decided();
        if got != want {
            differing.push(format!("{case:?}:\n  kept    {got:?}\n  decided {want:?}"));
        }
    }
    assert_eq!(cases.len(), 2 * 2 * 3 * 2 * 4 * 3 * 3);
    assert!(
        differing.is_empty(),
        "{} of {} cases differ from the predicate, the first:\n{}",
        differing.len(),
        cases.len(),
        differing
            .iter()
            .take(10)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n")
    );
}
