//! The steps route held to v0.19.0's Previous, Next and Continue rules,
//! over the closed grid `tests/steps-oracle/oracle.py` writes.
//!
//! The renderer worked out where a viewer goes until those rules moved
//! here. The oracle transcribes v0.19.0's own source and writes the
//! cases of its grid with what v0.19.0 answered; this puts every ask to
//! the route a page asks (`POST /api/availability/steps`), in both
//! states of the video sources' switch, and fails on any answer that
//! differs in what the case is about: the arrows, Continue's episode,
//! and whether the answer says a step is held, when to ask again, or
//! where Continue's file opens. Where the switch on answers otherwise
//! by design (a plain hole), the case carries the approved answer for
//! that state; where the backend reads a tag otherwise than v0.19.0 by
//! decision (the oracle's spellings family), the case expects the
//! decided answer in both states and records v0.19.0's beside it.
//!
//! ```sh
//! python3 -I tests/steps-oracle/oracle.py gen /tmp/steps-cases.jsonl
//! (cd backend && STEPS_ORACLE_CASES=/tmp/steps-cases.jsonl cargo test --lib -- \
//!     --ignored --exact api::availability::steps_oracle_tests::run_the_steps_oracle_cases)
//! ```

use std::io::BufRead;
use std::sync::Arc;

use serde_json::{json, Value};

use super::tests::{answered, kitsu};
use crate::api::test_router;
use crate::app::AppState;
use crate::offer::mode::decided;
use crate::offer::testing::state_providing;
use crate::provider_set::ProviderSet;
use crate::sources::facts::ShowScope;
use crate::sources::registry::{self, ORDER};
use crate::sources::Audio;

const STEPS: &str = "/api/availability/steps";

/// How many asks one request carries.
const BATCH: usize = 2_048;

/// How many differing cases a failure names.
const NAMED: usize = 20;

/// One case of the oracle's grid.
#[derive(serde::Deserialize)]
struct Case {
    id: String,
    ask: Value,
    expect: Value,
    #[serde(default)]
    seed: Option<Seed>,
}

/// A show the case needs kept: its Kitsu entry with `status`, and a
/// plain hole at `hole`, every source noting it has nothing there.
#[derive(serde::Deserialize, Clone, PartialEq)]
struct Seed {
    kitsu_id: String,
    status: String,
    hole: u32,
}

/// A state walking the released provider, in the switch's state `on`,
/// with every show of `seeds` kept as it says. Seeded with the switch
/// off too: there, nothing of it may change an answer.
fn state(kitsu: &str, on: bool, seeds: &[Seed]) -> crate::scratch::Scratch<Arc<AppState>> {
    let walk = registry::legacy_walk();
    let state = state_providing(kitsu, decided(on), ProviderSet::listing(walk));
    for seed in seeds {
        let body = format!(r#"{{"id":"{}","status":"{}"}}"#, seed.kitsu_id, seed.status);
        let key = crate::commands::kitsu::anime_detail_key(&seed.kitsu_id);
        crate::cache::meta_cache_put(&state.cache_pool, &key, &body, 3_600).expect("kept");
        for &id in ORDER {
            crate::sources::notes::note_not_there_at(
                &state.cache_pool,
                &ShowScope::new(id, &seed.kitsu_id, Audio::Sub),
                "m1",
                seed.hole,
                crate::sources::facts::now(),
            );
        }
    }
    state
}

/// The cases in the file `path` names, one a line.
fn cases(path: &str) -> impl Iterator<Item = Case> {
    let file = std::fs::File::open(path).unwrap_or_else(|e| panic!("open {path}: {e}"));
    std::io::BufReader::new(file).lines().map(|line| {
        let line = line.expect("a line");
        serde_json::from_str(&line).unwrap_or_else(|e| panic!("a case: {e}\n{line}"))
    })
}

/// A step as a page reads it: the episode as a number, and whether it
/// is open.
fn step(value: &Value) -> Value {
    json!({ "episode": value["episode"].as_f64(), "open": value["open"].as_bool() })
}

/// What the case says the route answers in the switch's state `on`,
/// and what the route answered, each reduced to what the case is about.
fn compared(case: &Case, on: bool, got: &Value) -> (Value, Value) {
    let said = |answer: &Value| {
        let mut out = serde_json::Map::new();
        if let Some(around) = answer.get("around").filter(|a| !a.is_null()) {
            out.insert(
                "around".into(),
                json!({ "previous": step(&around["previous"]), "next": step(&around["next"]) }),
            );
        }
        if let Some(resume) = answer.get("resume") {
            // The case names Continue's episode alone; the route, inside
            // its answer's `resume`.
            let episode = resume.get("episode").unwrap_or(resume);
            out.insert("resume".into(), json!(episode.as_f64()));
        }
        for key in ["next_held", "recheck_in", "resume_at"] {
            if let Some(v) = answer.get(key) {
                out.insert(key.into(), v.clone());
            }
        }
        Value::Object(out)
    };
    let expected = match case.expect.get("on") {
        Some(differs) if on => differs.clone(),
        _ => case.expect.clone(),
    };
    let mut got = said(got);
    // A case about the arrows says nothing of Continue, which the route
    // answers beside them.
    if case.expect.get("resume").is_none() {
        if let Some(o) = got.as_object_mut() {
            o.remove("resume");
        }
    }
    (said(&expected), got)
}

/// Every case put to the route in the switch's state `on`: how many
/// were asked, and the ones answered otherwise.
async fn run(path: &str, on: bool, seeds: &[Seed]) -> (usize, Vec<String>) {
    let kitsu = kitsu().await;
    let state = state(&kitsu.uri(), on, seeds);
    let router = test_router(Arc::clone(&state));
    let mut asked = 0;
    let mut differ = Vec::new();
    let mut batch: Vec<Case> = Vec::with_capacity(BATCH);
    let mut all = cases(path).peekable();
    while all.peek().is_some() {
        batch.clear();
        batch.extend(all.by_ref().take(BATCH));
        let asks: Vec<&Value> = batch.iter().map(|case| &case.ask).collect();
        let body = json!({ "asks": asks }).to_string();
        let answer = answered(&router, STEPS, &body).await;
        let steps = answer["steps"].as_array().expect("a list of answers");
        assert_eq!(steps.len(), batch.len(), "one answer per ask");
        for (case, got) in batch.iter().zip(steps) {
            let (expected, got) = compared(case, on, got);
            if expected != got {
                differ.push(format!(
                    "{}: asked {}\n  expected {expected}\n  route    {got}",
                    case.id, case.ask
                ));
            }
        }
        asked += batch.len();
    }
    (asked, differ)
}

/// The shows the cases in `path` need kept, each once.
fn seeds_of(path: &str) -> Vec<Seed> {
    let mut seeds: Vec<Seed> = Vec::new();
    for seed in cases(path).filter_map(|case| case.seed) {
        if !seeds.contains(&seed) {
            seeds.push(seed);
        }
    }
    seeds
}

/// Every case in `path` put to the route in each switch state: the
/// state, how many were asked, and the ones answered otherwise.
async fn verdicts(path: &str) -> Vec<(bool, usize, Vec<String>)> {
    let seeds = seeds_of(path);
    let mut out = Vec::new();
    for on in [false, true] {
        let (asked, differ) = run(path, on, &seeds).await;
        out.push((on, asked, differ));
    }
    out
}

#[tokio::test]
#[ignore = "runs the oracle's grid: STEPS_ORACLE_CASES names the file oracle.py gen wrote"]
async fn run_the_steps_oracle_cases() {
    let path = std::env::var("STEPS_ORACLE_CASES").expect("STEPS_ORACLE_CASES names the cases");
    let mut failures = Vec::new();
    for (on, asked, differ) in verdicts(&path).await {
        let state = if on { "on" } else { "off" };
        assert!(asked > 0, "no case was asked: {path} is empty");
        // On a line of its own, whatever the test harness printed before.
        eprintln!("\nswitch {state}: {asked} cases, {} differ", differ.len());
        if !differ.is_empty() {
            failures.push(format!(
                "switch {state}: {} of {asked} cases differ, the first {}:\n{}",
                differ.len(),
                differ.len().min(NAMED),
                differ
                    .iter()
                    .take(NAMED)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join("\n")
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n\n"));
}

/// A finished show with a plain hole at 2, as the held family seeds one.
const HOLE: &str = r#""seed":{"kitsu_id":"101","status":"finished","hole":2}"#;

/// Cases as the oracle writes them, in a file of their own.
fn written(lines: &[String]) -> (tempfile::TempDir, String) {
    let dir = tempfile::TempDir::new().expect("a scratch directory");
    let path = dir.path().join("cases.jsonl");
    std::fs::write(&path, lines.join("\n") + "\n").expect("cases written");
    let path = path.to_str().expect("a path").to_owned();
    (dir, path)
}

/// Four cases as v0.19.0 answered them: the arrows at a finale, a
/// Continue, and the step onto a hole, closed with the switch on; and
/// beside the tag `0x10`, where the case expects the decided answer
/// (Next shut) and records v0.19.0's (Next open) beside it.
fn answered_as_before() -> Vec<String> {
    vec![
        r#"{"id":"steps/0","ask":{"kitsu_id":"1","mode":"sub","cap":12,"extras":[],"playing":12.0},"expect":{"around":{"previous":{"episode":11,"open":true},"next":{"episode":13,"open":false}}}}"#.to_owned(),
        r#"{"id":"resume/1","ask":{"kitsu_id":"1","mode":"sub","cap":12,"last_watched":12.0,"left_part_way":false},"expect":{"resume":12}}"#.to_owned(),
        format!(
            r#"{{"id":"held/2","ask":{{"kitsu_id":"101","mode":"sub","cap":12,"extras":[],"playing":1.0}},"expect":{{"around":{{"previous":{{"episode":0,"open":false}},"next":{{"episode":2,"open":true}}}},"on":{{"around":{{"previous":{{"episode":0,"open":false}},"next":{{"episode":2,"open":false}}}},"next_held":true,"recheck_in":60}}}},{HOLE}}}"#
        ),
        r#"{"id":"spellings/3","ask":{"kitsu_id":"1","mode":"sub","cap":12,"extras":["0x10"],"playing":15.0},"expect":{"around":{"previous":{"episode":14,"open":true},"next":{"episode":16,"open":false}},"v0190":{"around":{"previous":{"episode":14,"open":true},"next":{"episode":16,"open":true}}},"decision":"0x10 names no episode"}}"#.to_owned(),
    ]
}

#[tokio::test]
async fn the_driver_passes_the_answers_the_cases_expect_in_both_states() {
    let (_dir, path) = written(&answered_as_before());
    for (on, asked, differ) in verdicts(&path).await {
        assert_eq!(asked, 4, "switch on: {on}");
        assert!(differ.is_empty(), "switch on: {on}: {differ:?}");
    }
}

#[tokio::test]
async fn the_driver_names_every_case_answered_otherwise() {
    let mut lines = answered_as_before();
    // Next said open at the finale, where the route shuts it.
    lines[0] = lines[0].replace(
        r#""episode":13,"open":false"#,
        r#""episode":13,"open":true"#,
    );
    // Continue said to go on past the last episode.
    lines[1] = lines[1].replace(r#""resume":12"#, r#""resume":13"#);
    // The hole's case without the switch's answer: v0.19.0's alone.
    let mut held: Value = serde_json::from_str(&lines[2]).expect("a case");
    held["expect"]
        .as_object_mut()
        .expect("an expectation")
        .remove("on");
    lines[2] = held.to_string();
    // The tag's case expecting v0.19.0's answer, not the decided one.
    let mut tag: Value = serde_json::from_str(&lines[3]).expect("a case");
    tag["expect"]["around"] = tag["expect"]["v0190"]["around"].clone();
    lines[3] = tag.to_string();
    let (_dir, path) = written(&lines);
    for (on, asked, differ) in verdicts(&path).await {
        assert_eq!(asked, 4);
        let named: Vec<&str> = differ
            .iter()
            .map(|d| d.split(':').next().unwrap_or_default())
            .collect();
        let expected = if on {
            vec!["steps/0", "resume/1", "held/2", "spellings/3"]
        } else {
            vec!["steps/0", "resume/1", "spellings/3"]
        };
        assert_eq!(named, expected, "switch on: {on}");
    }
}
