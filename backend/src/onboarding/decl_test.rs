//! The registry's rules, and the registry this build ships.

use super::*;
use crate::flags::{FlagDecl, FlagKind};

const FLAG: FlagDecl = FlagDecl {
    name: "a_feature",
    kind: FlagKind::Rollout,
    safe_because: "a test flag",
};

fn tip(json: serde_json::Value) -> TipDecl {
    let mut base = serde_json::json!({
        "id": "a-tip",
        "kind": "single",
        "since": "0.19.0",
        "surface": "show",
        "moment": "arrive",
        "places": ["a-place"],
    });
    base.as_object_mut()
        .expect("an object")
        .extend(json.as_object().expect("an object").clone());
    serde_json::from_value(base).expect("a declaration")
}

fn refused(tips: &[TipDecl], why: &str) {
    let err = validate(tips, &[FLAG]).expect_err("refused");
    assert!(err.contains(why), "{err:?} does not say {why:?}");
}

#[test]
fn the_shipped_registry_holds_to_the_rules() {
    validate(&TIPS, crate::flags::DECLARED).expect("tips.json holds to the rules");
}

#[test]
fn the_tips_offered_in_0_19_0_are_the_strip_and_the_franchise_pages_tour() {
    let offered: Vec<(&str, &[String])> = TIPS
        .iter()
        .filter(|t| !t.on_demand && t.since == Release::new(0, 19, 0))
        .map(|t| (t.id.as_str(), t.places.as_slice()))
        .collect();
    let places = |p: &[&str]| p.iter().map(|&s| s.to_owned()).collect::<Vec<_>>();
    let strip_places = places(&["watch-order-strip"]);
    let tour_places = places(&["franchise-masthead", "franchise-order", "franchise-row"]);
    assert_eq!(
        offered,
        vec![
            ("watch-order", &strip_places[..]),
            ("franchise-page", &tour_places[..]),
        ]
    );
    let tour = find(&TIPS, "franchise-page").expect("declared");
    assert_eq!(tour.kind, Kind::Sequence);
    assert_eq!(tour.surface, Surface::Franchise);
    assert_eq!(tour.moment, Moment::Arrive);
    assert_eq!(tour.until, None, "it takes the default window");
    let strip = find(&TIPS, "watch-order").expect("declared");
    assert_eq!(strip.kind, Kind::Single);
    assert_eq!(strip.surface, Surface::Show);
    assert_eq!(strip.moment, Moment::Arrive);
    assert_eq!(strip.until, None, "it takes the default window");
    assert_eq!(strip.flag, None);
}

#[test]
fn a_well_formed_tip_of_each_tool_is_accepted() {
    let tips = [
        tip(serde_json::json!({})),
        tip(serde_json::json!({
            "id": "a-guide", "kind": "sequence", "surface": "franchise", "on_demand": true,
            "places": ["one", "two", "three"],
        })),
        tip(serde_json::json!({ "id": "an-entry", "kind": "entry", "how_to": "a-guide" })),
        tip(serde_json::json!({
            "id": "in-the-player", "surface": "play", "moment": "stream-load",
        })),
        tip(serde_json::json!({ "id": "flagged", "flag": "a_feature", "until": "0.25.0" })),
    ];
    validate(&tips, &[FLAG]).expect("accepted");
}

#[test]
fn ids_and_places_are_kebab_case() {
    for id in ["", "A-tip", "a_tip", "-a", "a-", "a--b", "a tip"] {
        refused(
            &[tip(serde_json::json!({ "id": id }))],
            "not lower-case words",
        );
    }
    refused(
        &[tip(serde_json::json!({ "places": ["Strip"] }))],
        "not kebab-case",
    );
}

#[test]
fn an_id_is_declared_once_and_a_place_named_once_per_tip() {
    refused(
        &[tip(serde_json::json!({})), tip(serde_json::json!({}))],
        "declared twice",
    );
    refused(
        &[tip(
            serde_json::json!({ "kind": "sequence", "places": ["a", "a"] }),
        )],
        "named twice",
    );
}

#[test]
fn a_single_or_entry_tip_has_one_step_and_a_sequence_up_to_three() {
    refused(
        &[tip(serde_json::json!({ "places": ["a", "b"] }))],
        "cannot have 2 steps",
    );
    refused(
        &[tip(serde_json::json!({ "places": [] }))],
        "cannot have 0 steps",
    );
    refused(
        &[tip(
            serde_json::json!({ "kind": "sequence", "places": ["a", "b", "c", "d"] }),
        )],
        "cannot have 4 steps",
    );
    refused(
        &[tip(serde_json::json!({ "kind": "sequence", "places": [] }))],
        "cannot have 0 steps",
    );
}

#[test]
fn only_an_entry_tip_names_a_walkthrough_and_it_names_an_on_demand_sequence_elsewhere() {
    let guide = || {
        tip(serde_json::json!({
            "id": "a-guide", "kind": "sequence", "surface": "franchise", "on_demand": true,
        }))
    };
    refused(
        &[tip(serde_json::json!({ "kind": "entry" }))],
        "names a walkthrough",
    );
    refused(
        &[guide(), tip(serde_json::json!({ "how_to": "a-guide" }))],
        "names a walkthrough",
    );
    refused(
        &[tip(
            serde_json::json!({ "kind": "entry", "how_to": "missing" }),
        )],
        "is not declared",
    );
    let shown =
        tip(serde_json::json!({ "id": "a-guide", "kind": "sequence", "surface": "franchise" }));
    refused(
        &[
            shown,
            tip(serde_json::json!({ "kind": "entry", "how_to": "a-guide" })),
        ],
        "not an on-demand sequence",
    );
    let single =
        tip(serde_json::json!({ "id": "a-guide", "on_demand": true, "surface": "franchise" }));
    refused(
        &[
            single,
            tip(serde_json::json!({ "kind": "entry", "how_to": "a-guide" })),
        ],
        "not an on-demand sequence",
    );
    let here = tip(serde_json::json!({ "id": "a-guide", "kind": "sequence", "on_demand": true }));
    refused(
        &[
            here,
            tip(serde_json::json!({ "kind": "entry", "how_to": "a-guide" })),
        ],
        "where the feature lives",
    );
}

#[test]
fn a_stream_load_tip_is_a_single_tip_in_the_player() {
    refused(
        &[tip(serde_json::json!({ "moment": "stream-load" }))],
        "single tip in the player",
    );
    refused(
        &[tip(serde_json::json!({
            "moment": "stream-load", "surface": "play", "kind": "sequence",
        }))],
        "single tip in the player",
    );
}

#[test]
fn a_window_opens_before_it_closes() {
    refused(
        &[tip(serde_json::json!({ "until": "0.19.0" }))],
        "before it opens",
    );
    refused(
        &[tip(serde_json::json!({ "until": "0.18.5" }))],
        "before it opens",
    );
}

#[test]
fn a_flagged_tip_names_a_declared_flag_and_its_hard_end() {
    refused(
        &[tip(serde_json::json!({ "flag": "a_feature" }))],
        "declares its hard end",
    );
    refused(
        &[tip(
            serde_json::json!({ "flag": "unknown", "until": "0.30.0" }),
        )],
        "does not declare",
    );
}

#[test]
fn a_field_the_registry_does_not_know_is_refused() {
    let raw = serde_json::json!([{
        "id": "a", "kind": "single", "since": "0.19.0", "surface": "show",
        "moment": "arrive", "places": ["a"], "colour": "red",
    }]);
    assert!(serde_json::from_value::<Vec<TipDecl>>(raw).is_err());
}

#[test]
fn the_release_registers_exactly_the_two_franchise_tips() {
    let ids: Vec<&str> = TIPS.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(ids, ["watch-order", "franchise-page"]);
}

/// The registries a test run names in place of the shipped one
/// (`super::super::TEST_REGISTRY_ENV`), to drive the tools no shipped
/// tip uses.
fn test_registry(name: &str) -> Vec<TipDecl> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/onboarding")
        .join(name);
    let raw = std::fs::read_to_string(&path).expect("the test registry");
    serde_json::from_str(&raw).expect("a registry")
}

#[test]
fn the_test_registries_hold_to_the_rules_and_drive_the_tools_no_shipped_tip_uses() {
    let tools = test_registry("tools.json");
    validate(&tools, crate::flags::DECLARED).expect("tools.json holds to the rules");
    let entry = tools
        .iter()
        .find(|t| t.kind == Kind::Entry)
        .expect("an entry");
    let how_to = entry.how_to.as_deref().expect("a walkthrough");
    let guide = find(&tools, how_to).expect("declared");
    assert!(entry.on_demand && guide.on_demand);
    assert_eq!(guide.kind, Kind::Sequence);

    let load = test_registry("load-tip.json");
    validate(&load, crate::flags::DECLARED).expect("load-tip.json holds to the rules");
    assert!(load
        .iter()
        .any(|t| t.moment == Moment::StreamLoad && t.surface == Surface::Play));
    // Their ids are the shipped tips', so the tools show words the
    // release has.
    for tip in tools.iter().chain(&load) {
        assert!(find(&TIPS, &tip.id).is_some(), "{} is a shipped id", tip.id);
    }
}
