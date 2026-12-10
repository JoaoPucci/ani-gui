//! What a pick hands a sink: every copy under its own key, title and
//! listing.

use super::*;
use crate::commands::play_native::PickedShow;
use crate::commands::play_native_versions::ShowVersion;
use crate::scraper::provider::BrowseHit;

fn hit(slug: &str, title: &str) -> BrowseHit {
    BrowseHit {
        slug: slug.to_string(),
        title: title.to_string(),
        kind: None,
        jname: None,
    }
}

fn rows(n: u32) -> Vec<EpisodeRef> {
    (1..=n)
        .map(|number| EpisodeRef {
            id: u64::from(number),
            number,
            number2: None,
            former_tag: None,
            title: None,
        })
        .collect()
}

fn version(kind: VersionKind, slug: &str, title: &str, n: u32) -> ShowVersion {
    ShowVersion {
        kind,
        hit: hit(slug, title),
        episodes: rows(n),
    }
}

/// A pick of two copies, playing the one `playing` names.
fn two_copies(playing: VersionKind) -> PickedShow {
    let versions = vec![
        version(VersionKind::Standard, "a-show-1", "A Show", 12),
        version(
            VersionKind::Uncensored,
            "a-show-2",
            "A Show (Uncensored)",
            12,
        ),
    ];
    PickedShow {
        versions,
        ..PickedShow::listed(hit("a-show-1", "A Show"), rows(12))
    }
    .choose(Some(playing))
}

#[test]
fn every_copy_is_handed_on_under_its_own_title() {
    for playing in [VersionKind::Standard, VersionKind::Uncensored] {
        let show = two_copies(playing);
        let picked = Picked::of(ProviderId::TestA, &show, Vec::new());
        let titles: Vec<(Option<VersionKind>, &str)> =
            picked.copies.iter().map(|c| (c.kind, c.title)).collect();
        assert_eq!(
            titles,
            [
                (Some(VersionKind::Standard), "A Show"),
                (Some(VersionKind::Uncensored), "A Show (Uncensored)"),
            ],
            "{playing:?}"
        );
    }
    let once = PickedShow::listed(hit("a-show-1", "A Show"), rows(12));
    let picked = Picked::of(ProviderId::TestA, &once, Vec::new());
    assert_eq!(picked.copies.len(), 1);
    assert_eq!(picked.copies[0].title, "A Show");
}

/// A pick of a standard copy listing `standard` and an uncensored one
/// listing `uncensored`, playing the standard one, its rows past
/// Kitsu's count left unread when `unread_past` says.
fn pick_of(
    standard: Vec<EpisodeRef>,
    uncensored: Vec<EpisodeRef>,
    unread_past: Option<u32>,
) -> PickedShow {
    PickedShow {
        versions: vec![
            ShowVersion {
                kind: VersionKind::Standard,
                hit: hit("a-show-1", "A Show"),
                episodes: standard.clone(),
            },
            ShowVersion {
                kind: VersionKind::Uncensored,
                hit: hit("a-show-2", "A Show (Uncensored)"),
                episodes: uncensored,
            },
        ],
        unread_past,
        ..PickedShow::listed(hit("a-show-1", "A Show"), standard)
    }
}

/// `n` rows whose tags number them as the listing does not: a listing
/// read by its own tags, not by position.
fn tagged(n: u32) -> Vec<EpisodeRef> {
    rows(n)
        .into_iter()
        .map(|row| EpisodeRef {
            number2: Some(row.number.to_string()),
            ..row
        })
        .collect()
}

fn unread(picked: &Picked<'_>) -> Vec<bool> {
    picked
        .copies
        .iter()
        .map(|c| c.unread_past.is_some())
        .collect()
}

#[test]
fn a_copy_is_unread_past_the_count_as_the_pick_says_where_the_pick_reads_for_it() {
    // The pick reads the rows past the count for every copy listed by
    // position as the copy it plays is: left unread, every such copy is.
    let show = pick_of(rows(13), rows(13), Some(12));
    let picked = Picked::of(ProviderId::TestA, &show, Vec::new());
    assert_eq!(picked.unread_past, Some(12));
    assert_eq!(unread(&picked), [true, true]);
    let show = pick_of(rows(13), rows(13), None);
    assert_eq!(
        unread(&Picked::of(ProviderId::TestA, &show, Vec::new())),
        [false, false]
    );
}

#[test]
fn a_copy_listed_otherwise_than_the_one_played_is_unread_past_the_count() {
    // The reading of the copy that plays is taken by another copy only
    // when it lists the same rows by position. One that lists more is
    // not read with it, and its rows past the count say nothing of what
    // they are. One numbered by its own tags is read by them.
    let show = pick_of(rows(12), rows(13), None);
    assert_eq!(
        unread(&Picked::of(ProviderId::TestA, &show, Vec::new())),
        [false, true]
    );
    for unread_past in [None, Some(12)] {
        let show = pick_of(rows(13), tagged(14), unread_past);
        let picked = Picked::of(ProviderId::TestA, &show, Vec::new());
        assert_eq!(
            unread(&picked),
            [unread_past.is_some(), false],
            "{unread_past:?}"
        );
    }
}

proptest::proptest! {
    /// The copy that plays is unread past the count exactly when the
    /// pick is. Another copy listed by position is too when it lists as
    /// many rows, and is whenever it lists another number of rows; one
    /// numbered by its own tags never is.
    #[test]
    fn each_copy_says_whether_its_rows_past_the_count_were_read(
        played in 1u32..30,
        other in 1u32..30,
        by_tags in proptest::bool::ANY,
        unread_past in proptest::option::of(1u32..30),
    ) {
        let listing = if by_tags { tagged(other) } else { rows(other) };
        let show = pick_of(rows(played), listing, unread_past);
        let picked = Picked::of(ProviderId::TestA, &show, Vec::new());
        proptest::prop_assert_eq!(picked.copies[0].unread_past, unread_past);
        let expected = !by_tags && (unread_past.is_some() || played != other);
        // Read past the count it was left at, or, with none left
        // unread in the copy that plays, past that copy's listing.
        proptest::prop_assert_eq!(
            picked.copies[1].unread_past,
            expected.then(|| unread_past.unwrap_or(played))
        );
    }
}
