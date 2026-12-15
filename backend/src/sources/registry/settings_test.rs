//! The Settings list's lines and the servers a source's list points
//! at.

use super::*;
use crate::sources::registry::ORDER;

#[test]
fn each_source_says_what_it_brings_by_a_key_of_its_own() {
    assert_eq!(
        line(SourceId::Megaplay),
        Line {
            key: "settings_sources_line_most",
            about: None
        }
    );
    // zokoanime's line speaks of megaplay, by its name.
    assert_eq!(
        line(SourceId::Zokoanime),
        Line {
            key: "settings_sources_line_same",
            about: Some(SourceId::Megaplay)
        }
    );
    assert_eq!(
        line(SourceId::Hianime),
        Line {
            key: "settings_sources_line_listing",
            about: None
        }
    );
    let keys: Vec<&str> = ORDER.iter().map(|id| line(*id).key).collect();
    for key in &keys {
        assert_eq!(keys.iter().filter(|k| *k == key).count(), 1, "{key}");
        // A key names no source: the page holds it in code.
        for id in ORDER {
            assert!(!key.contains(id.label()), "{key}");
        }
    }
}

#[test]
fn hianimes_list_points_at_the_servers_of_the_sources_asked_by_number() {
    assert_eq!(
        servers_listed(SourceId::Hianime),
        [SourceId::Megaplay, SourceId::Zokoanime]
    );
    assert!(servers_listed(SourceId::Megaplay).is_empty());
    assert!(servers_listed(SourceId::Zokoanime).is_empty());
}

#[test]
fn no_list_points_at_its_own_servers() {
    for id in ORDER {
        assert!(!servers_listed(*id).contains(id), "{id:?}");
    }
}
