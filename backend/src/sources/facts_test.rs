//! The scope a source's facts are kept under.

use super::*;
use crate::sources::registry::ORDER;
use crate::sources::Audio;

#[test]
fn each_source_show_and_audio_is_a_scope_of_its_own() {
    let scopes = [
        ShowScope::new(ORDER[0], "1", Audio::Sub),
        ShowScope::new(ORDER[1], "1", Audio::Sub),
        ShowScope::new(ORDER[0], "2", Audio::Sub),
        ShowScope::new(ORDER[0], "1", Audio::Dub),
        ShowScope::new(ORDER[0], "11", Audio::Sub),
    ];
    let mut named: Vec<String> = scopes.iter().map(ShowScope::named).collect();
    named.sort();
    named.dedup();
    assert_eq!(named.len(), scopes.len(), "{named:?}");
    // A Kitsu id cannot run into what follows it.
    assert_ne!(
        ShowScope::new(ORDER[0], "1", Audio::Sub).named(),
        ShowScope::new(ORDER[0], "1:sub", Audio::Sub).named()
    );
}

#[test]
fn the_present_moment_is_wall_clock_seconds() {
    let before = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("after 1970")
        .as_secs();
    let now = now();
    assert!(now >= before && now - before < 60, "{before} {now}");
}
