//! Next and auto-play at a plain hole, held to a written rule through
//! the route a page asks (`POST /api/availability/steps`), in both
//! states of the video sources' switch: over every combination of the
//! show's status, its schedule, each source's note, every set of
//! switched-off sources, the copy the page plays and the file playing,
//! in the subtitled audio; and, for a finished show whose file plays
//! alone, over each source's note, every set of switched-off sources,
//! the audio the page plays in and the audio the notes were taken in.
//!
//! The rule: with the switch on, the step on from the episode playing
//! is closed, said to be held, and asked again within the minute, when
//! the show is known to have finished (Kitsu calls it finished and no
//! schedule at hand names a next episode), the page plays the numbered
//! copy (naming none, or the standard one), and every switched-on
//! source noted it has nothing at that episode within the hour. A
//! source never asked, or one whose note is an hour old, leaves it
//! open; a switched-off source's note, or its silence, counts for
//! nothing. A file the play said holds the next episode too moves the
//! step past it, and the rule reads the episode after the file. A page
//! playing the dub reads the notes taken in the dub; any other audio,
//! or none said, reads those taken in the sub. With the switch off
//! nothing is read: the step on is always open.
//!
//! Each case is a show of its own in one state per set of
//! switched-off sources, so a state answers all its cases in one
//! request. Every set of switched-off sources is taken, the one that
//! would switch every source off included: the app keeps the first
//! on then ([`crate::sources::switches::switches`]). With the switch
//! off the switches are not read, so two sets are taken there: none
//! off, and every source off.

use std::sync::Arc;

use serde_json::{json, Value};

use super::by_number_tests::seated_with;
use super::tests::{answered, kitsu};
use crate::api::test_router;
use crate::app::AppState;
use crate::offer::steps_joined::HOLE_RECHECK_SECS;
use crate::scraper::table_provider::TableProvider;
use crate::sources::facts::ShowScope;
use crate::sources::joins::{self, Join};
use crate::sources::notes::NOT_THERE_SECS;
use crate::sources::registry::{SourceId, ORDER};
use crate::sources::Audio;

const STEPS: &str = "/api/availability/steps";

/// The Kitsu statuses a show can be kept with, and none kept.
const STATUSES: [Option<&str>; 6] = [
    Some("finished"),
    Some("current"),
    Some("upcoming"),
    Some("tba"),
    Some("unreleased"),
    None,
];

/// What one source noted of the episode the rule reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Note {
    /// Never asked.
    None,
    /// "Not there", a minute ago.
    Fresh,
    /// "Not there", an hour and a minute ago: lapsed, whatever second
    /// the route reads it at. The hour's own boundary is held where the
    /// moment is fixed ([`crate::offer::plan`]'s table).
    Lapsed,
}

const NOTES: [Note; 3] = [Note::None, Note::Fresh, Note::Lapsed];

/// The copy the page plays.
const COPIES: [Option<&str>; 3] = [None, Some("standard"), Some("uncensored")];

/// What the play said of the file playing, episode 1.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum File {
    /// Nothing: the step on is 2, and the notes are at 2.
    Alone,
    /// It holds 1 and 2, every source keeps it so: the step on is 3,
    /// and the notes are at 3.
    Joined,
    /// It holds 1 and 2, and the notes are at 2, inside it.
    JoinedHoleInside,
}

const FILES: [File; 3] = [File::Alone, File::Joined, File::JoinedHoleInside];

#[derive(Debug, Clone, Copy)]
struct Case {
    status: Option<&'static str>,
    /// Whether AniList's schedule names a next episode.
    scheduled: bool,
    notes: [Note; 3],
    copy: Option<&'static str>,
    file: File,
    /// The audio the page says it plays in.
    mode: Option<&'static str>,
    /// The audio the notes were taken in.
    noted_in: Audio,
}

impl Case {
    /// The episode the step on lands on.
    const fn step_on(self) -> u32 {
        match self.file {
            File::Alone => 2,
            File::Joined | File::JoinedHoleInside => 3,
        }
    }

    /// The episode the notes are at.
    const fn noted_at(self) -> u32 {
        match self.file {
            File::Alone | File::JoinedHoleInside => 2,
            File::Joined => 3,
        }
    }

    /// The written rule: the step on, and whether it is held there.
    fn decided(self, on: bool, switched_on: &[SourceId]) -> (u32, bool) {
        if !on {
            return (2, false);
        }
        let finished = self.status == Some("finished") && !self.scheduled;
        let numbered = matches!(self.copy, None | Some("standard"));
        let noted = switched_on.iter().all(|id| {
            let i = ORDER.iter().position(|o| o == id).expect("registered");
            self.notes[i] == Note::Fresh
        });
        let at_step = self.noted_at() == self.step_on();
        let read_in = if self.mode == Some("dub") {
            Audio::Dub
        } else {
            Audio::Sub
        };
        let in_audio = self.noted_in == read_in;
        let held = finished && numbered && !switched_on.is_empty() && noted && at_step && in_audio;
        (self.step_on(), held)
    }

    fn ask(self, kitsu_id: &str) -> Value {
        let mut ask = json!({ "cap": 3, "playing": 1, "kitsu_id": kitsu_id });
        if let Some(mode) = self.mode {
            ask["mode"] = json!(mode);
        }
        if self.file != File::Alone {
            ask["covers"] = json!(2);
        }
        if let Some(copy) = self.copy {
            ask["version"] = json!(copy);
        }
        ask
    }

    /// Keep what the case says of show `kitsu_id`.
    fn seed(self, state: &AppState, kitsu_id: &str, now: u64) {
        let pool = &state.cache_pool;
        if let Some(status) = self.status {
            let body = format!(r#"{{"id":"{kitsu_id}","status":"{status}"}}"#);
            let key = crate::commands::kitsu::anime_detail_key(kitsu_id);
            crate::cache::meta_cache_put(pool, &key, &body, 3_600).expect("kept");
        }
        if self.scheduled {
            let body =
                json!({ "aired": 2, "next_episode": 4, "next_airing_at": 2_000_000_000_u64 })
                    .to_string();
            let key = format!("{}{kitsu_id}", crate::cache::families::AIRING);
            crate::cache::meta_cache_put(pool, &key, &body, 3_600).expect("kept");
        }
        for (i, &id) in ORDER.iter().enumerate() {
            let scope = ShowScope::new(id, kitsu_id, self.noted_in);
            let at = match self.notes[i] {
                Note::None => None,
                Note::Fresh => Some(now - 60),
                Note::Lapsed => Some(now - NOT_THERE_SECS - 60),
            };
            if let Some(at) = at {
                crate::sources::notes::note_not_there_at(pool, &scope, "m1", self.noted_at(), at);
            }
            if self.file != File::Alone {
                joins::record(
                    pool,
                    &scope,
                    Join {
                        first: 1,
                        last: 2,
                        secs: 2_868,
                        split: 1_440,
                    },
                );
            }
        }
    }
}

fn every_case() -> Vec<Case> {
    let mut cases = Vec::new();
    for status in STATUSES {
        for scheduled in [false, true] {
            for a in NOTES {
                for b in NOTES {
                    for c in NOTES {
                        for copy in COPIES {
                            for file in FILES {
                                cases.push(Case {
                                    status,
                                    scheduled,
                                    notes: [a, b, c],
                                    copy,
                                    file,
                                    mode: Some("sub"),
                                    noted_in: Audio::Sub,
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

/// A finished show whose file plays alone, numbered copy: each
/// source's note, in each audio a page can say and each the notes can
/// be taken in.
fn every_audio_case() -> Vec<Case> {
    let mut cases = Vec::new();
    for mode in [Some("sub"), Some("dub"), Some("an audio not known"), None] {
        for noted_in in [Audio::Sub, Audio::Dub] {
            for a in NOTES {
                for b in NOTES {
                    for c in NOTES {
                        cases.push(Case {
                            status: Some("finished"),
                            scheduled: false,
                            notes: [a, b, c],
                            copy: None,
                            file: File::Alone,
                            mode,
                            noted_in,
                        });
                    }
                }
            }
        }
    }
    cases
}

/// Every set of switched-off sources.
fn every_off_set() -> Vec<Vec<SourceId>> {
    (0..1_u8 << ORDER.len())
        .map(|bits| {
            ORDER
                .iter()
                .enumerate()
                .filter(|(i, _)| bits & (1 << i) != 0)
                .map(|(_, id)| *id)
                .collect()
        })
        .collect()
}

/// The sources the app keeps on when `off` are switched off: all but
/// those, or the first when that is every source.
fn kept_on(off: &[SourceId]) -> Vec<SourceId> {
    if off.len() == ORDER.len() {
        return vec![ORDER[0]];
    }
    ORDER
        .iter()
        .copied()
        .filter(|id| !off.contains(id))
        .collect()
}

fn table() -> TableProvider {
    TableProvider::one_show(
        "Show 1",
        ("show-1-7", "Show 1"),
        &[(7001, 1), (7002, 2)],
        &[7001, 7002],
        "https://cdn.invalid/show-1/master.m3u8",
    )
}

/// Put every case to a state per set of switched-off sources in
/// `offs`, the switch `on` or off, and name each answer that differs
/// from the rule. Answers how many answers said a step on is held.
async fn answered_as_written(on: bool, offs: &[Vec<SourceId>], cases: &[Case]) -> usize {
    let kitsu = kitsu().await;
    let mut differing = Vec::new();
    let mut held = 0;
    for off in offs {
        let (state, _, _) = seated_with(&kitsu, on, off, &[1, 2, 3], table());
        let now = crate::sources::facts::now();
        let ids: Vec<String> = (0..cases.len()).map(|i| (10_000 + i).to_string()).collect();
        for (case, id) in cases.iter().zip(&ids) {
            case.seed(&state, id, now);
        }
        let body = json!({
            "asks": cases.iter().zip(&ids).map(|(c, id)| c.ask(id)).collect::<Vec<_>>()
        })
        .to_string();
        let router = test_router(Arc::clone(&state));
        let steps = answered(&router, STEPS, &body).await["steps"].clone();
        let switched_on = kept_on(off);
        for (i, case) in cases.iter().enumerate() {
            let (episode, stopped) = case.decided(on, &switched_on);
            let answer = &steps[i];
            held += usize::from(answer.get("next_held") == Some(&json!(true)));
            let next = &answer["around"]["next"];
            let got = (
                next["episode"].as_f64(),
                next["open"].as_bool(),
                answer.get("next_held").cloned(),
                stopped.then(|| answer.get("recheck_in").cloned()),
            );
            let want = (
                Some(f64::from(episode)),
                Some(!stopped),
                stopped.then_some(json!(true)),
                stopped.then_some(Some(json!(HOLE_RECHECK_SECS))),
            );
            if got != want {
                differing.push(format!(
                    "on {on}, off {off:?}, {case:?}:\n  answered {answer}\n  written  {want:?}"
                ));
            }
        }
    }
    assert!(
        differing.is_empty(),
        "{} of {} cases differ from the rule, the first:\n{}",
        differing.len(),
        cases.len() * offs.len(),
        differing
            .iter()
            .take(10)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n")
    );
    held
}

/// The sets of switched-off sources, by how many: none or one, or
/// two or three.
fn off_sets(few: bool) -> Vec<Vec<SourceId>> {
    every_off_set()
        .into_iter()
        .filter(|off| (off.len() <= 1) == few)
        .collect()
}

#[tokio::test]
async fn with_the_switch_on_and_none_or_one_source_off_the_rule_holds_as_written() {
    let cases = every_case();
    assert_eq!(cases.len(), 6 * 2 * 27 * 3 * 3);
    assert!(answered_as_written(true, &off_sets(true), &cases).await > 0);
}

#[tokio::test]
async fn with_the_switch_on_and_two_or_every_source_off_the_rule_holds_as_written() {
    assert!(answered_as_written(true, &off_sets(false), &every_case()).await > 0);
}

#[tokio::test]
async fn with_the_switch_on_the_notes_read_are_those_of_the_audio_the_page_plays() {
    let cases = every_audio_case();
    assert_eq!(cases.len(), 4 * 2 * 27);
    assert!(answered_as_written(true, &every_off_set(), &cases).await > 0);
}

#[tokio::test]
async fn with_the_switch_off_no_step_on_is_held_whatever_is_kept() {
    let offs = [Vec::new(), ORDER.to_vec()];
    assert_eq!(answered_as_written(false, &offs, &every_case()).await, 0);
    assert_eq!(
        answered_as_written(false, &offs, &every_audio_case()).await,
        0
    );
}
