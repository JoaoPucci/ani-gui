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
