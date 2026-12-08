//! The list of switched-off sources a settings file keeps, read into
//! a switch per source.

use super::*;
use crate::sources::registry::ORDER;

fn listed(labels: &[&str]) -> Vec<String> {
    labels.iter().map(|l| (*l).to_string()).collect()
}

#[test]
fn no_list_switches_nothing_off() {
    let switches = switches(&[]);
    assert_eq!(switches.on(), ORDER.to_vec());
    for id in ORDER {
        assert!(switches.is_on(*id), "{id:?}");
    }
}

#[test]
fn a_listed_source_is_off_and_the_rest_stay_on_in_their_order() {
    let switches = switches(&listed(&[ORDER[1].label()]));
    assert!(!switches.is_on(ORDER[1]));
    let on: Vec<_> = ORDER.iter().copied().filter(|id| *id != ORDER[1]).collect();
    assert_eq!(switches.on(), on);
}

#[test]
fn a_name_this_build_does_not_know_is_ignored() {
    let shouted = ORDER[0].label().to_uppercase();
    let padded = format!(" {}", ORDER[0].label());
    let switches = switches(&listed(&[
        "a-source-from-a-later-build",
        &shouted,
        &padded,
        "",
    ]));
    assert_eq!(switches.on(), ORDER.to_vec());
}

#[test]
fn a_source_listed_twice_is_switched_off_once() {
    let label = ORDER[1].label();
    assert_eq!(
        switches(&listed(&[label, label])),
        switches(&listed(&[label]))
    );
}

#[test]
fn a_list_naming_every_source_keeps_the_first_one_on() {
    let every: Vec<String> = ORDER
        .iter()
        .rev()
        .map(|id| id.label().to_string())
        .collect();
    let switches = switches(&every);
    assert_eq!(switches.on(), vec![ORDER[0]]);
    assert!(switches.is_on(ORDER[0]));
}
