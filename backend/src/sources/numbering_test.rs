//! Where a show's episode is asked for by tracker number, and what
//! Kitsu says of an episode.

use std::num::NonZeroU32;

use super::*;

fn show(mal_id: Option<u32>, filing: Filing) -> ShowQuery {
    ShowQuery {
        kitsu_id: "47132".to_string(),
        title: "A Show".to_string(),
        aliases: Vec::new(),
        mal_id,
        episode_count: Some(1),
        year: None,
        subtype: None,
        status: None,
        filing,
        episodes: Vec::new(),
    }
}

fn facts(number: u32, minutes: Option<u32>, aired_on: Option<i64>) -> EpisodeFacts {
    EpisodeFacts {
        number,
        length_minutes: minutes.and_then(NonZeroU32::new),
        aired_on,
    }
}

#[test]
fn a_show_alone_on_its_entry_is_asked_for_number_for_number() {
    let show = show(Some(1), Filing::Alone);
    assert_eq!(
        show.numbered(7),
        Numbered::At {
            entry: 1,
            episode: 7
        }
    );
    // How far the entry goes is the source's to say, not the count's.
    assert_eq!(
        show.numbered(900),
        Numbered::At {
            entry: 1,
            episode: 900
        }
    );
    assert_eq!(show.number_of(7), Some(7));
}

#[test]
fn a_later_part_of_a_shared_entry_is_asked_for_after_the_parts_before_it() {
    // Attack on Titan's Final Chapters: the second Kitsu entry's one
    // episode is the MyAnimeList entry's second.
    let part2 = show(Some(51535), Filing::Shared { lead: 1, count: 1 });
    assert_eq!(
        part2.numbered(1),
        Numbered::At {
            entry: 51535,
            episode: 2
        }
    );
    assert_eq!(part2.number_of(2), Some(1));
    let part1 = show(Some(51535), Filing::Shared { lead: 0, count: 1 });
    assert_eq!(
        part1.numbered(1),
        Numbered::At {
            entry: 51535,
            episode: 1
        }
    );
    assert_eq!(part1.number_of(1), Some(1));
}

#[test]
fn an_episode_past_a_shared_part_is_not_the_next_parts_episode() {
    // Asking the entry for it would play the part after this one.
    // The show is on the entry all the same, so the answer is "no
    // such episode" and not "no address".
    let part1 = show(Some(51535), Filing::Shared { lead: 0, count: 1 });
    assert_eq!(part1.numbered(2), Numbered::NoSuchEpisode);
    // And the entry's second episode is not this part's.
    assert_eq!(part1.number_of(2), None);
    let part2 = show(Some(51535), Filing::Shared { lead: 1, count: 1 });
    assert_eq!(part2.number_of(1), None);
    assert_eq!(part2.number_of(3), None);
}

#[test]
fn a_show_with_no_number_has_no_address_and_that_is_an_answer() {
    let show = show(None, Filing::NoEntry);
    assert_eq!(show.numbered(1), Numbered::Nowhere);
    assert_eq!(show.number_of(1), None);
}

#[test]
fn a_filing_nothing_explains_is_not_asked_by_number() {
    let show = show(Some(51535), Filing::Unexplained);
    assert_eq!(show.numbered(1), Numbered::Nowhere);
    assert_eq!(show.number_of(1), None);
}

#[test]
fn a_read_that_did_not_answer_is_not_an_answer() {
    // Neither the number nor the filing was read.
    assert_eq!(show(None, Filing::Unread).numbered(1), Numbered::Unread);
    // The number was read and the filing was not.
    assert_eq!(show(Some(1), Filing::Unread).numbered(1), Numbered::Unread);
    assert_eq!(show(Some(1), Filing::Unread).number_of(1), None);
}

#[test]
fn a_filing_with_no_number_to_file_under_has_no_address() {
    // Not a state the catalogue's read produces. Read as it stands, it
    // asks nothing.
    assert_eq!(show(None, Filing::Alone).numbered(1), Numbered::Nowhere);
    assert_eq!(
        show(None, Filing::Shared { lead: 0, count: 3 }).numbered(1),
        Numbered::Nowhere
    );
    assert_eq!(
        show(None, Filing::Unexplained).numbered(1),
        Numbered::Nowhere
    );
    assert_eq!(
        show(Some(1), Filing::NoEntry).numbered(1),
        Numbered::Nowhere
    );
}

#[test]
fn there_is_no_episode_zero() {
    assert_eq!(
        show(Some(1), Filing::Alone).numbered(0),
        Numbered::NoSuchEpisode
    );
    assert_eq!(show(Some(1), Filing::Alone).number_of(0), None);
    assert_eq!(
        show(Some(1), Filing::Shared { lead: 4, count: 2 }).numbered(0),
        Numbered::NoSuchEpisode
    );
    // A show with no address has none for episode zero either: the
    // show's answer comes before the episode's.
    assert_eq!(show(None, Filing::NoEntry).numbered(0), Numbered::Nowhere);
    assert_eq!(
        show(Some(1), Filing::Unexplained).numbered(0),
        Numbered::Nowhere
    );
    assert_eq!(show(Some(1), Filing::Unread).numbered(0), Numbered::Unread);
}

#[test]
fn a_lead_that_runs_off_the_end_of_the_numbers_is_no_episode_of_the_entry() {
    let show = show(
        Some(1),
        Filing::Shared {
            lead: u32::MAX,
            count: 3,
        },
    );
    assert_eq!(show.numbered(1), Numbered::NoSuchEpisode);
}

#[test]
fn an_episodes_facts_are_read_by_its_number() {
    let mut show = show(Some(1), Filing::Alone);
    show.episodes = vec![
        facts(1, Some(24), Some(19_000)),
        facts(2, None, Some(19_007)),
        facts(3, Some(23), None),
    ];
    assert_eq!(show.facts(2), Some(&facts(2, None, Some(19_007))));
    assert_eq!(show.facts(4), None);
    assert_eq!(show.length_minutes(1), NonZeroU32::new(24));
    assert_eq!(show.length_minutes(3), NonZeroU32::new(23));
}

#[test]
fn an_episode_with_no_length_has_none_and_not_a_length_of_zero() {
    let mut show = show(Some(1), Filing::Alone);
    show.episodes = vec![facts(1, None, Some(19_000)), facts(2, Some(0), None)];
    // Kitsu gave none.
    assert_eq!(show.length_minutes(1), None);
    // A zero cannot be written at all.
    assert_eq!(show.length_minutes(2), None);
    // The record is not at hand.
    assert_eq!(show.length_minutes(3), None);
}
