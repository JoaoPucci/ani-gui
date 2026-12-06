//! Which shows a source can be asked about, by how it is addressed.

use super::*;

fn show(mal_id: Option<u32>) -> ShowQuery {
    ShowQuery {
        kitsu_id: "7442".to_string(),
        title: "A Show".to_string(),
        aliases: Vec::new(),
        mal_id,
        episode_count: Some(12),
        filing: Filing::Unread,
        episodes: Vec::new(),
    }
}

#[test]
fn a_source_asked_by_tracker_number_has_nothing_to_ask_with_when_the_show_has_none() {
    assert!(Addressing::ByTrackerNumber.addresses(&show(Some(16498))));
    assert!(!Addressing::ByTrackerNumber.addresses(&show(None)));
}

#[test]
fn a_source_with_a_list_of_its_own_can_be_asked_about_any_show() {
    assert!(Addressing::ByOwnListing.addresses(&show(Some(16498))));
    assert!(Addressing::ByOwnListing.addresses(&show(None)));
}
