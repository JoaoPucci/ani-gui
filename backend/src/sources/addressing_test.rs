//! Which shows a source can be asked about, by how it is addressed.

use super::*;

/// A show the catalogue read: on its entry alone when it has a
/// MyAnimeList number, and known to have none otherwise.
fn show(mal_id: Option<u32>) -> ShowQuery {
    ShowQuery {
        kitsu_id: "7442".to_string(),
        title: "A Show".to_string(),
        aliases: Vec::new(),
        mal_id,
        episode_count: Some(12),
        year: None,
        subtype: None,
        status: None,
        filing: if mal_id.is_some() {
            Filing::Alone
        } else {
            Filing::NoEntry
        },
        episodes: Vec::new(),
    }
}

#[test]
fn a_source_asked_by_tracker_number_has_nothing_to_ask_with_when_the_show_has_none() {
    assert!(Addressing::ByTrackerNumber.addresses(&show(Some(16498))));
    assert!(!Addressing::ByTrackerNumber.addresses(&show(None)));
}

#[test]
fn a_show_whose_number_was_not_read_is_not_a_show_without_one() {
    // Nothing was read of it. Leaving the source out would be the
    // answer "not carried", which nobody checked. The show is put to
    // the source, and the source reads there that nothing is known.
    let unread = ShowQuery {
        filing: Filing::Unread,
        ..show(None)
    };
    assert!(Addressing::ByTrackerNumber.addresses(&unread));
    assert_eq!(unread.numbered(1), Numbered::Unread);
    // A show known to have no number says so in both places.
    assert_eq!(show(None).numbered(1), Numbered::Nowhere);
}

#[test]
fn a_source_with_a_list_of_its_own_can_be_asked_about_any_show() {
    assert!(Addressing::ByOwnListing.addresses(&show(Some(16498))));
    assert!(Addressing::ByOwnListing.addresses(&show(None)));
}
