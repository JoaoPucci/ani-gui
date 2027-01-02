//! The plan of one play held to a written table: for every shape of
//! ask, the steps it takes of the registered sources in order, and for
//! every state a source can be in, what that does to its step. Every
//! combination of the two is put to [`plan`], each of the three
//! sources in each state on its own.
//!
//! The first table is written out source by source, so a change to
//! the order the sources are asked in, or to which ask a source can be
//! put, changes a row someone reads. The second says what a source's
//! state does to a step that can be put to it: a note reads only on a
//! step asking the numbered copy, and a source that is switched off is
//! never handed to the plan, so it takes no step at all.
//!
//! The plan runs only in the video sources' mode; with the switch off
//! a play never reaches it, so there is no off state to hold it to.

use super::*;
use crate::sources::notes::{Notes, BAD_SECS, NOT_THERE_SECS};
use crate::sources::registry::ORDER;
use crate::sources::{Audio, Budget, Captions, Filing};

const NOW: u64 = 50_000_000;

/// The shows a plan is asked of.
#[derive(Debug, Clone, Copy)]
enum Show {
    /// On MyAnimeList entry 99 alone, twelve episodes.
    Numbered,
    /// On entry 99, its episode count not known.
    NumberedUncounted,
    /// Read, and on no MyAnimeList entry.
    NoNumber,
    /// Its MyAnimeList entry not read.
    NotRead,
    /// On entry 99 beside other Kitsu entries, after the first three
    /// of its episodes.
    Shared,
    /// On entry 99 beside other Kitsu entries, with nothing to say how
    /// they share it. The plan puts it to the sources asked by number,
    /// which decline it without a request and say why
    /// ([`crate::sources::unasked`]).
    Unexplained,
}

fn show_of(show: Show) -> ShowQuery {
    let (mal_id, episode_count, filing) = match show {
        Show::Numbered => (Some(99), Some(12), Filing::Alone),
        Show::NumberedUncounted => (Some(99), None, Filing::Alone),
        Show::NoNumber => (None, Some(12), Filing::NoEntry),
        Show::NotRead => (None, Some(12), Filing::Unread),
        Show::Shared => (Some(99), Some(12), Filing::Shared { lead: 3, count: 12 }),
        Show::Unexplained => (Some(99), Some(12), Filing::Unexplained),
    };
    ShowQuery {
        kitsu_id: "7".into(),
        title: "A Show".into(),
        aliases: Vec::new(),
        mal_id,
        episode_count,
        year: None,
        subtype: None,
        status: Some("finished".into()),
        filing,
        episodes: Vec::new(),
    }
}

/// The copies an ask can name, and what a range keeps.
#[derive(Debug, Clone, Copy)]
enum Version {
    /// No copy named.
    None,
    /// A copy named, in a play: it falls back to the numbered one.
    Named(Copies),
}

fn ask_of(episode: &str, copy: Version) -> (EpisodeAsk, Copies) {
    let (version, copies) = match copy {
        Version::None => (None, Copies::FallBack),
        Version::Named(copies) => (Some("Uncensored".to_string()), copies),
    };
    let ask = EpisodeAsk {
        episode: episode.into(),
        audio: Audio::Sub,
        quality: "best".into(),
        version,
        captions: Captions::default(),
        budget: Budget::default(),
    };
    (ask, copies)
}

/// The steps of a row, every source usable and nothing noted: each a
/// source's place in the registry's order (`1` and `2`, the sources
/// asked by tracker number; `3`, the one with a list of its own), the copy it
/// is asked for (`a` as asked, `d` the default), and `x` when the
/// source cannot be put the ask.
type Row = (Show, &'static str, Version, &'static str);

const FALL: Version = Version::Named(Copies::FallBack);
const KEEP: Version = Version::Named(Copies::KeepNamed);
const NUMBERED: Version = Version::Named(Copies::KeepNumbered);

/// The first table: every ask shape, written out.
const ROWS: &[Row] = &[
    // A whole episode within the count.
    (Show::Numbered, "3", Version::None, "1a 2a 3a"),
    (Show::Numbered, "3", FALL, "1ax 2ax 3a 1d 2d 3d"),
    (Show::Numbered, "3", NUMBERED, "1ax 2ax 3a 1d 2d 3d"),
    (Show::Numbered, "3", KEEP, "1ax 2ax 3a"),
    // The last episode the catalogue counts.
    (Show::Numbered, "12", Version::None, "1a 2a 3a"),
    (Show::Numbered, "12", FALL, "1ax 2ax 3a 1d 2d 3d"),
    (Show::Numbered, "12", KEEP, "1ax 2ax 3a"),
    // Past the catalogue's count.
    (Show::Numbered, "13", Version::None, "1ax 2ax 3a"),
    (Show::Numbered, "13", FALL, "1ax 2ax 3a 1dx 2dx 3d"),
    (Show::Numbered, "13", NUMBERED, "1ax 2ax 3a 1dx 2dx 3d"),
    (Show::Numbered, "13", KEEP, "1ax 2ax 3a"),
    // An extra, and an episode numbered 0, which is no whole episode.
    (Show::Numbered, "12.5", Version::None, "1ax 2ax 3a"),
    (Show::Numbered, "12.5", FALL, "1ax 2ax 3a 1dx 2dx 3d"),
    (Show::Numbered, "12.5", KEEP, "1ax 2ax 3a"),
    (Show::Numbered, "0", Version::None, "1ax 2ax 3a"),
    (Show::Numbered, "0", FALL, "1ax 2ax 3a 1dx 2dx 3d"),
    // A count not known bounds nothing.
    (Show::NumberedUncounted, "3", Version::None, "1a 2a 3a"),
    (Show::NumberedUncounted, "13", Version::None, "1a 2a 3a"),
    (Show::NumberedUncounted, "13", FALL, "1ax 2ax 3a 1d 2d 3d"),
    (Show::NumberedUncounted, "13", KEEP, "1ax 2ax 3a"),
    (Show::NumberedUncounted, "12.5", Version::None, "1ax 2ax 3a"),
    // A show known to have no number: the list alone, whatever is asked.
    (Show::NoNumber, "3", Version::None, "1ax 2ax 3a"),
    (Show::NoNumber, "3", FALL, "1ax 2ax 3a 1dx 2dx 3d"),
    (Show::NoNumber, "3", KEEP, "1ax 2ax 3a"),
    (Show::NoNumber, "13", Version::None, "1ax 2ax 3a"),
    (Show::NoNumber, "12.5", FALL, "1ax 2ax 3a 1dx 2dx 3d"),
    // A show whose number was not read is still put to every source.
    (Show::NotRead, "3", Version::None, "1a 2a 3a"),
    (Show::NotRead, "3", FALL, "1ax 2ax 3a 1d 2d 3d"),
    (Show::NotRead, "3", KEEP, "1ax 2ax 3a"),
    (Show::NotRead, "13", Version::None, "1ax 2ax 3a"),
    (Show::NotRead, "12.5", FALL, "1ax 2ax 3a 1dx 2dx 3d"),
    // A shared entry, explained or not, is still addressed by number.
    (Show::Shared, "3", Version::None, "1a 2a 3a"),
    (Show::Shared, "3", FALL, "1ax 2ax 3a 1d 2d 3d"),
    (Show::Shared, "13", Version::None, "1ax 2ax 3a"),
    (Show::Unexplained, "3", Version::None, "1a 2a 3a"),
    (Show::Unexplained, "3", KEEP, "1ax 2ax 3a"),
    (Show::Unexplained, "12.5", Version::None, "1ax 2ax 3a"),
];

/// A row's steps as written: the source, the copy, and whether the
/// source can be put the ask.
fn written(steps: &str) -> Vec<(SourceId, Which, bool)> {
    steps
        .split_whitespace()
        .map(|token| {
            let mut chars = token.chars();
            let source = match chars.next().and_then(|place| place.to_digit(10)) {
                Some(place @ 1..=3) => ORDER[place as usize - 1],
                other => panic!("no source {other:?} in {token}"),
            };
            let which = match chars.next() {
                Some('a') => Which::AsAsked,
                Some('d') => Which::Default,
                other => panic!("no copy {other:?} in {token}"),
            };
            let addressable = match chars.next() {
                None => true,
                Some('x') => false,
                other => panic!("no mark {other:?} in {token}"),
            };
            (source, which, addressable)
        })
        .collect()
}

/// The states a source can be in when a play starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    /// Usable, nothing noted.
    Fine,
    /// Switched off: never handed to the plan.
    Off,
    /// Down, and not due a trial.
    Down,
    /// It noted it has nothing there a moment ago.
    NotThereNow,
    /// It noted it has nothing there a second short of the hour.
    NotThereLastSecond,
    /// It noted it has nothing there an hour ago, to the second.
    NotThereHourAgo,
    /// A note dated past the present moment, as a clock set back leaves.
    NotThereAhead,
    /// Its file is known to be the wrong one.
    Bad,
    /// Its file was known to be the wrong one, long enough ago to lapse.
    BadLapsed,
    /// Down, with a fresh "not there" noted.
    DownNotThere,
    /// Down, its file known to be the wrong one.
    DownBad,
    /// A fresh "not there" and a wrong file both noted.
    NotThereBad,
}

const STATES: [State; 12] = [
    State::Fine,
    State::Off,
    State::Down,
    State::NotThereNow,
    State::NotThereLastSecond,
    State::NotThereHourAgo,
    State::NotThereAhead,
    State::Bad,
    State::BadLapsed,
    State::DownNotThere,
    State::DownBad,
    State::NotThereBad,
];

/// The second table: what a state does to a step the source can be
/// put, on a step asking the numbered copy and on one asking a copy
/// named. `None` asks the source.
fn skip_for(state: State, numbered: bool) -> Option<Skip> {
    let (on_numbered, on_named) = match state {
        State::Fine | State::NotThereHourAgo | State::NotThereAhead | State::BadLapsed => {
            (None, None)
        }
        State::Off => unreachable!("a switched-off source takes no step"),
        State::Down => (Some(Skip::Unusable), Some(Skip::Unusable)),
        State::NotThereNow | State::NotThereLastSecond | State::NotThereBad => {
            (Some(Skip::NotThere), None)
        }
        State::Bad => (Some(Skip::KnownBad), None),
        State::DownNotThere => (Some(Skip::NotThere), Some(Skip::Unusable)),
        State::DownBad => (Some(Skip::KnownBad), Some(Skip::Unusable)),
    };
    if numbered {
        on_numbered
    } else {
        on_named
    }
}

fn view_of(id: SourceId, state: State) -> Option<View> {
    let not_there_at = match state {
        State::NotThereNow | State::DownNotThere | State::NotThereBad => Some(NOW - 1),
        State::NotThereLastSecond => Some(NOW - (NOT_THERE_SECS - 1)),
        State::NotThereHourAgo => Some(NOW - NOT_THERE_SECS),
        State::NotThereAhead => Some(NOW + 1),
        _ => None,
    };
    let bad_at = match state {
        State::Bad | State::DownBad | State::NotThereBad => Some(NOW - 1),
        State::BadLapsed => Some(NOW - BAD_SECS),
        _ => None,
    };
    (state != State::Off).then(|| View {
        id,
        addressing: id.descriptor().addressing,
        usable: !matches!(state, State::Down | State::DownNotThere | State::DownBad),
        notes: Notes {
            not_there_at,
            bad_at,
            ..Notes::default()
        },
    })
}

/// The plan the two tables say for `row`, each source in `states`.
fn expected(row: &Row, states: &[State; 3]) -> Vec<Step> {
    let (_, _, copy, steps) = *row;
    let named = matches!(copy, Version::Named(_));
    written(steps)
        .into_iter()
        .filter_map(|(source, which, addressable)| {
            let state = states[ORDER.iter().position(|id| *id == source)?];
            if state == State::Off {
                return None;
            }
            let numbered = which == Which::Default || !named;
            let skip = if addressable {
                skip_for(state, numbered)
            } else {
                Some(Skip::CannotAddress)
            };
            Some(Step {
                source,
                which,
                skip,
            })
        })
        .collect()
}

/// Every combination of three sources' states.
fn every_state() -> impl Iterator<Item = [State; 3]> {
    STATES.into_iter().flat_map(|a| {
        STATES
            .into_iter()
            .flat_map(move |b| STATES.into_iter().map(move |c| [a, b, c]))
    })
}

#[test]
fn the_registry_is_the_three_places_the_table_names() {
    // Two sources asked by tracker number, then one with a list of its
    // own: the places the rows are written in.
    assert_eq!(
        ORDER
            .iter()
            .map(|id| id.descriptor().addressing)
            .collect::<Vec<_>>(),
        [
            Addressing::ByTrackerNumber,
            Addressing::ByTrackerNumber,
            Addressing::ByOwnListing
        ]
    );
}

#[test]
fn every_ask_shape_and_every_sources_state_plans_as_the_tables_say() {
    let mut differing = Vec::new();
    let mut cases = 0;
    for row in ROWS {
        let (show, episode, copy, _) = *row;
        let (ask, copies) = ask_of(episode, copy);
        let query = show_of(show);
        for states in every_state() {
            let views: Vec<View> = ORDER
                .iter()
                .zip(states)
                .filter_map(|(id, state)| view_of(*id, state))
                .collect();
            let planned = plan(&ask, &query, &views, NOW, copies);
            let want = expected(row, &states);
            cases += 1;
            if planned.steps != want {
                differing.push(format!(
                    "{show:?} {episode:?} {copy:?} {states:?}:\n  planned {:?}\n  table   {want:?}",
                    planned.steps
                ));
            }
            assert_eq!(
                planned.skipped_unusable(),
                want.iter().any(|s| s.skip == Some(Skip::Unusable)),
                "{show:?} {episode:?} {copy:?} {states:?}"
            );
        }
    }
    assert_eq!(cases, ROWS.len() * STATES.len().pow(3));
    assert!(
        differing.is_empty(),
        "{} of {cases} cases differ from the tables, the first:\n{}",
        differing.len(),
        differing
            .iter()
            .take(10)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n")
    );
}

#[test]
fn in_no_row_is_a_source_with_a_list_asked_before_one_asked_by_number() {
    for row in ROWS {
        let (show, episode, copy, _) = *row;
        let (ask, copies) = ask_of(episode, copy);
        let views: Vec<View> = ORDER
            .iter()
            .filter_map(|id| view_of(*id, State::Fine))
            .collect();
        let planned = plan(&ask, &show_of(show), &views, NOW, copies);
        let asked: Vec<_> = planned.asked().map(|s| (s.source, s.which)).collect();
        // Within each copy, a source asked by number never follows one
        // with a list of its own.
        for which in [Which::AsAsked, Which::Default] {
            let kinds: Vec<_> = asked
                .iter()
                .filter(|(_, w)| *w == which)
                .map(|(id, _)| id.descriptor().addressing)
                .collect();
            let first_listing = kinds
                .iter()
                .position(|a| *a == Addressing::ByOwnListing)
                .unwrap_or(kinds.len());
            assert!(
                kinds[first_listing..]
                    .iter()
                    .all(|a| *a == Addressing::ByOwnListing),
                "{show:?} {episode:?} {copy:?}: {asked:?}"
            );
        }
    }
}
