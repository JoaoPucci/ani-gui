//! What hianime's memory makes of a listing and of the rows read for
//! an episode.

use super::*;
use crate::commands::listing_picked::{CopyRead, Picked};
use crate::commands::play_native_numbering::numbering_offset;
use crate::commands::play_native_versions::VersionKind;
use crate::scraper::provider::ProviderId;

fn row(id: u64, number: u32, tag: Option<&str>) -> EpisodeRef {
    EpisodeRef {
        id,
        number,
        number2: tag.map(str::to_string),
        former_tag: None,
        title: None,
    }
}

/// Twelve episodes, rows 1 to 12, ids 100 + row.
fn twelve() -> Vec<EpisodeRef> {
    (1..=12).map(|n| row(100 + u64::from(n), n, None)).collect()
}

/// Twelve episodes with a recap tagged `12.5` appended at row 13.
fn twelve_and_a_recap() -> Vec<EpisodeRef> {
    let mut rows = twelve();
    rows.push(row(113, 13, Some("12.5")));
    rows
}

/// Twelve episodes with a recap tagged `6.5` at row 7: the episodes
/// after it sit one row later than their number.
fn recap_mid_season() -> Vec<EpisodeRef> {
    let mut rows: Vec<EpisodeRef> = (1..=6).map(|n| row(100 + u64::from(n), n, None)).collect();
    rows.push(row(107, 7, Some("6.5")));
    rows.extend((7..=12).map(|n| row(101 + u64::from(n), n + 1, Some(&n.to_string()))));
    rows
}

fn once<'a>(episodes: &'a [EpisodeRef], rows: Vec<(u64, Vec<ServerEmbed>)>) -> Picked<'a> {
    Picked {
        provider: ProviderId::Hianime,
        copies: vec![CopyRead {
            kind: None,
            key: "hianime:a-show-1".to_string(),
            title: "A Show",
            episodes,
            unread_past: None,
        }],
        unread_past: None,
        rows,
    }
}

fn twice<'a>(standard: &'a [EpisodeRef], uncensored: &'a [EpisodeRef]) -> Picked<'a> {
    Picked {
        provider: ProviderId::Hianime,
        copies: vec![
            CopyRead {
                kind: Some(VersionKind::Standard),
                key: "hianime:a-show-1".to_string(),
                title: "A Show",
                episodes: standard,
                unread_past: None,
            },
            CopyRead {
                kind: Some(VersionKind::Uncensored),
                key: "hianime:a-show-uncensored-2".to_string(),
                title: "A Show (Uncensored)",
                episodes: uncensored,
                unread_past: None,
            },
        ],
        unread_past: None,
        rows: Vec::new(),
    }
}

fn server(mode: &str, url: &str) -> ServerEmbed {
    ServerEmbed {
        mode: mode.to_string(),
        name: "HD-1".to_string(),
        embed_url: url.to_string(),
    }
}

fn episode(slot: u32, rows: &[ServerEmbed]) -> Episode {
    Episode {
        slot,
        rows: rows.iter().map(Row::from).collect(),
    }
}

#[test]
fn a_show_listed_once_is_one_unlabelled_copy_with_its_appended_extra() {
    let episodes = twelve_and_a_recap();
    let listing = Listing::read(&once(&episodes, Vec::new()));
    let [copy] = listing.copies.as_slice() else {
        panic!("one copy: {:?}", listing.copies);
    };
    assert_eq!(copy.label, None);
    assert_eq!(copy.key, "hianime:a-show-1");
    assert_eq!(copy.title, "A Show");
    assert_eq!(
        copy.extras,
        [Extra {
            label: "12.5".to_string(),
            slot: 13,
            appended: true,
        }]
    );
    assert_eq!(listing.alignment, Alignment::Plain);
    assert_eq!(
        listing.numbered().map(|c| c.key.as_str()),
        Some("hianime:a-show-1")
    );
    assert_eq!(listing.copy(None), listing.numbered());
}

#[test]
fn a_listing_left_unread_past_the_count_names_no_extra() {
    let episodes = twelve_and_a_recap();
    let mut picked = once(&episodes, Vec::new());
    picked.copies[0].unread_past = Some(12);
    assert!(Listing::read(&picked).copies[0].extras.is_empty());
}

#[test]
fn two_copies_are_labelled_and_the_standard_one_is_numbered() {
    let (standard, uncensored) = (twelve(), twelve());
    let listing = Listing::read(&twice(&standard, &uncensored));
    let labels: Vec<_> = listing.copies.iter().map(|c| c.label.clone()).collect();
    assert_eq!(
        labels,
        [Some("standard".to_string()), Some("uncensored".to_string())]
    );
    // Each copy keeps the title it is listed under.
    let titles: Vec<_> = listing.copies.iter().map(|c| c.title.as_str()).collect();
    assert_eq!(titles, ["A Show", "A Show (Uncensored)"]);
    assert_eq!(
        listing.numbered().map(|c| c.key.as_str()),
        Some("hianime:a-show-1")
    );
    assert_eq!(
        listing.copy(Some("uncensored")).map(|c| c.key.as_str()),
        Some("hianime:a-show-uncensored-2")
    );
    assert_eq!(listing.copy(Some("director's cut")), None);
}

#[test]
fn an_extra_before_the_last_whole_episode_leaves_the_numbering_unconfirmed() {
    let episodes = recap_mid_season();
    let listing = Listing::read(&once(&episodes, Vec::new()));
    assert_eq!(
        listing.copies[0].extras,
        [Extra {
            label: "6.5".to_string(),
            slot: 7,
            appended: false,
        }]
    );
    assert_eq!(
        listing.alignment,
        Alignment::Unconfirmed {
            recap: "6.5".to_string(),
            after: "7".to_string(),
            slot: 8,
        }
    );
}

#[test]
fn the_row_after_the_recap_naming_its_own_number_settles_it_aligned() {
    let episodes = recap_mid_season();
    let mut listing = Listing::read(&once(&episodes, Vec::new()));
    let rows = [server("sub", "https://host.invalid/stream/mal/9/7/sub")];
    listing.taught("hianime:a-show-1", "7", &episode(8, &rows));
    assert_eq!(listing.alignment, Alignment::Aligned);
}

#[test]
fn the_row_after_the_recap_naming_its_listing_row_settles_it_misaligned() {
    let episodes = recap_mid_season();
    let mut listing = Listing::read(&once(&episodes, Vec::new()));
    let rows = [server("sub", "https://host.invalid/stream/mal/9/8/sub")];
    listing.taught("hianime:a-show-1", "7", &episode(8, &rows));
    assert_eq!(
        listing.alignment,
        Alignment::Misaligned {
            by_row: vec![("host.invalid".to_string(), "sub".to_string())]
        }
    );
}

#[test]
fn rows_of_another_episode_or_of_no_numbered_address_settle_nothing() {
    let episodes = recap_mid_season();
    let unconfirmed = Listing::read(&once(&episodes, Vec::new())).alignment;
    for (label, slot, url) in [
        ("6", 6, "https://host.invalid/stream/mal/9/6/sub"),
        ("7", 8, "https://host.invalid/stream/s-2/4411"),
        ("7", 8, "https://host.invalid/stream/mal/9/3/sub"),
    ] {
        let mut listing = Listing::read(&once(&episodes, Vec::new()));
        listing.taught(
            "hianime:a-show-1",
            label,
            &episode(slot, &[server("sub", url)]),
        );
        assert_eq!(listing.alignment, unconfirmed, "{label} {url}");
    }
}

#[test]
fn a_listing_read_again_is_replaced_by_the_read() {
    let (standard, uncensored) = (twelve(), twelve());
    let mut before = Listing::read(&twice(&standard, &uncensored));
    before.taught(
        "hianime:a-show-1",
        "1",
        &episode(
            1,
            &[server("sub", "https://host.invalid/stream/mal/9/1/sub")],
        ),
    );
    before.taught(
        "hianime:a-show-uncensored-2",
        "1",
        &episode(1, &[server("sub", "https://host.invalid/stream/s-2/1")]),
    );
    // The new read lists the standard copy alone, with a recap.
    let episodes = twelve_and_a_recap();
    let read = Listing::read(&Picked {
        copies: vec![CopyRead {
            kind: None,
            key: "hianime:a-show-1".to_string(),
            title: "A Show",
            episodes: &episodes,
            unread_past: None,
        }],
        ..once(&episodes, Vec::new())
    });
    let after = read.clone().replacing(Some(&before));
    assert_eq!(after.copies, read.copies);
}

#[test]
fn a_settled_numbering_stays_settled_while_the_same_recap_is_listed() {
    let episodes = recap_mid_season();
    let mut before = Listing::read(&once(&episodes, Vec::new()));
    before.taught(
        "hianime:a-show-1",
        "7",
        &episode(
            8,
            &[server("sub", "https://host.invalid/stream/mal/9/8/sub")],
        ),
    );
    let again = Listing::read(&once(&episodes, Vec::new())).replacing(Some(&before));
    assert_eq!(
        again.alignment,
        Alignment::Misaligned {
            by_row: vec![("host.invalid".to_string(), "sub".to_string())]
        }
    );
    // A listing that no longer has the recap mid-season is plain.
    let plain = twelve();
    let moved = Listing::read(&once(&plain, Vec::new())).replacing(Some(&before));
    assert_eq!(moved.alignment, Alignment::Plain);
}

#[test]
fn rows_read_are_put_under_the_copy_and_label_of_the_episode_they_were_read_for() {
    let episodes = recap_mid_season();
    let rows = vec![
        (
            108,
            vec![server("sub", "https://host.invalid/stream/mal/9/8/sub")],
        ),
        (
            107,
            vec![server("sub", "https://host.invalid/stream/mal/9/7/sub")],
        ),
        (999, vec![server("sub", "https://host.invalid/elsewhere")]),
    ];
    let read = episodes_read(&once(&episodes, rows));
    let said: Vec<(String, String, u32)> = read
        .iter()
        .map(|(key, label, e)| (key.clone(), label.clone(), e.slot))
        .collect();
    assert_eq!(
        said,
        [
            ("hianime:a-show-1".to_string(), "7".to_string(), 8),
            ("hianime:a-show-1".to_string(), "6.5".to_string(), 7),
        ]
    );
}

#[test]
fn a_continuation_listing_is_labelled_in_the_entrys_own_numbering() {
    let episodes = [row(1, 41, None), row(2, 42, None), row(3, 43, Some("42.5"))];
    assert_eq!(label_of(&episodes[0], numbering_offset(&episodes)), "1");
    assert_eq!(label_of(&episodes[2], numbering_offset(&episodes)), "2.5");
}

#[test]
fn a_numbered_address_is_read_and_moved_to_another_row() {
    let url = "https://host.invalid/stream/mal/9/12/sub";
    assert_eq!(numbered(url), Some((9, 12)));
    assert_eq!(
        renumbered(url, 12, 13).as_deref(),
        Some("https://host.invalid/stream/mal/9/13/sub")
    );
    assert_eq!(renumbered(url, 11, 13), None);
    assert_eq!(numbered("https://host.invalid/stream/s-2/4411"), None);
    assert_eq!(numbered("not a url"), None);
}

#[test]
fn only_the_numbered_copys_rows_settle_its_numbering() {
    let (standard, uncensored) = (recap_mid_season(), recap_mid_season());
    let mut listing = Listing::read(&twice(&standard, &uncensored));
    let unconfirmed = listing.alignment.clone();
    assert!(matches!(unconfirmed, Alignment::Unconfirmed { .. }));
    listing.taught(
        "hianime:a-show-uncensored-2",
        "7",
        &episode(
            8,
            &[server("sub", "https://host.invalid/stream/mal/9/8/sub")],
        ),
    );
    assert_eq!(listing.alignment, unconfirmed);
}
