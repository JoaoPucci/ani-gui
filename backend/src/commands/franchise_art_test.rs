//! Which artwork the franchise page's banner is picked from, out of
//! what the app holds of a show: by case, then for any holding.
//!
//! Every strategy returns a `BoxedStrategy`, for the Windows test
//! build's PDB limit (see `kitsu_relations_prop_test.rs`).

use proptest::prelude::*;

use super::{hero_art, wants_detail, Known};
use crate::meta::kitsu::{Artwork, KitsuCoverImage, KitsuPosterImage};

fn cover(tag: &str) -> KitsuCoverImage {
    KitsuCoverImage {
        tiny: Some(format!("{tag}/cover-tiny")),
        small: Some(format!("{tag}/cover-small")),
        large: Some(format!("{tag}/cover-large")),
        original: Some(format!("{tag}/cover-original")),
    }
}

fn poster(tag: &str) -> KitsuPosterImage {
    KitsuPosterImage {
        tiny: Some(format!("{tag}/poster-tiny")),
        small: Some(format!("{tag}/poster-small")),
        medium: Some(format!("{tag}/poster-medium")),
        large: Some(format!("{tag}/poster-large")),
        original: Some(format!("{tag}/poster-original")),
    }
}

fn art(tag: &str, banner: bool, has_cover: bool, has_poster: bool) -> Artwork {
    Artwork {
        anilist_banner: banner.then(|| format!("{tag}/banner")),
        cover_image: has_cover.then(|| cover(tag)),
        poster_image: has_poster.then(|| poster(tag)),
    }
}

fn banner_cover(url: &str) -> Option<KitsuCoverImage> {
    Some(KitsuCoverImage {
        tiny: None,
        small: None,
        large: Some(url.into()),
        original: Some(url.into()),
    })
}

/// The show's detail is the artwork its own page draws from, and wins
/// over what a listing or the entry holds.
#[test]
fn the_show_s_detail_wins() {
    let got = hero_art(Known {
        detail: Some(art("detail", true, true, true)),
        listed: Some(art("listed", false, true, true)),
        entry: art("entry", false, true, true),
        remembered: Some("remembered".into()),
        warmed: Some("warmed".into()),
    });
    assert_eq!(got, art("detail", true, true, true));
}

/// A detail with no banner of its own takes the one the trending feed
/// remembered, as the show's page attaches it, and keeps its cover.
#[test]
fn a_detail_takes_the_remembered_banner_and_keeps_its_cover() {
    let got = hero_art(Known {
        detail: Some(art("detail", false, true, true)),
        remembered: Some("remembered".into()),
        ..Known::default()
    });
    assert_eq!(got.anilist_banner.as_deref(), Some("remembered"));
    assert_eq!(got.cover_image, Some(cover("detail")));
}

/// A detail stored with no cover says the show's own read found no
/// banner: a warm's answer is that read's to take, not this one's, and
/// the cover stays none as the show's page has it.
#[test]
fn a_detail_with_no_cover_stays_without_one() {
    let got = hero_art(Known {
        detail: Some(art("detail", false, false, true)),
        warmed: Some("warmed".into()),
        ..Known::default()
    });
    assert_eq!(got, art("detail", false, false, true));
}

/// With no detail the listing's artwork is the show's, every size.
#[test]
fn the_listing_s_artwork_stands_where_there_is_no_detail() {
    let got = hero_art(Known {
        listed: Some(art("listed", false, true, true)),
        entry: art("entry", false, true, true),
        warmed: Some("warmed".into()),
        ..Known::default()
    });
    assert_eq!(got, art("listed", false, true, true));
}

/// With neither, the entry's own.
#[test]
fn the_entry_s_artwork_stands_where_nothing_else_is_known() {
    let got = hero_art(Known {
        entry: art("entry", false, false, true),
        ..Known::default()
    });
    assert_eq!(got, art("entry", false, false, true));
}

/// A show with no detail and no Kitsu cover takes a banner the app
/// holds in the cover's place, the remembered one before the warm's.
#[test]
fn a_show_with_no_cover_takes_a_held_banner_in_its_place() {
    let held = |remembered: Option<&str>, warmed: Option<&str>| {
        hero_art(Known {
            listed: Some(art("listed", false, false, true)),
            remembered: remembered.map(str::to_string),
            warmed: warmed.map(str::to_string),
            ..Known::default()
        })
    };
    for (remembered, warmed, want) in [
        (Some("remembered"), Some("warmed"), "remembered"),
        (Some("remembered"), None, "remembered"),
        (None, Some("warmed"), "warmed"),
    ] {
        let got = held(remembered, warmed);
        assert_eq!(got.anilist_banner.as_deref(), Some(want));
        assert_eq!(got.cover_image, banner_cover(want));
        assert_eq!(got.poster_image, Some(poster("listed")));
    }
    assert_eq!(held(None, None), art("listed", false, false, true));
}

/// Nothing known is nothing to draw.
#[test]
fn nothing_known_is_no_artwork() {
    assert_eq!(hero_art(Known::default()), Artwork::default());
}

/// The page reads a show's detail when nothing held gives it a wide
/// image and its detail is not among what is held: a poster alone, or
/// nothing at all.
#[test]
fn a_show_with_no_wide_image_and_no_detail_is_read() {
    assert!(wants_detail(&Known::default()));
    assert!(wants_detail(&Known {
        listed: Some(art("listed", false, false, true)),
        entry: art("entry", false, false, true),
        ..Known::default()
    }));
}

/// Any wide image held is drawn, and nothing is read for it: Kitsu's
/// cover from the listing or the entry, or a banner the app holds.
#[test]
fn a_show_with_a_wide_image_is_not_read() {
    let poster_only = || Some(art("listed", false, false, true));
    for known in [
        Known {
            listed: Some(art("listed", false, true, true)),
            ..Known::default()
        },
        Known {
            entry: art("entry", false, true, false),
            ..Known::default()
        },
        Known {
            listed: poster_only(),
            remembered: Some("remembered".into()),
            ..Known::default()
        },
        Known {
            listed: poster_only(),
            warmed: Some("warmed".into()),
            ..Known::default()
        },
    ] {
        assert!(!wants_detail(&known), "{known:?}");
    }
}

/// A detail in hand is the show's own read, whatever it found: one
/// with no cover says AniList had no banner, and is not read again.
#[test]
fn a_show_whose_detail_is_held_is_not_read() {
    for detail in [
        art("detail", true, true, true),
        art("detail", false, false, true),
        Artwork::default(),
    ] {
        assert!(!wants_detail(&Known {
            detail: Some(detail),
            ..Known::default()
        }));
    }
}

fn any_art(tag: &'static str) -> BoxedStrategy<Artwork> {
    (any::<bool>(), any::<bool>(), any::<bool>())
        .prop_map(move |(b, c, p)| art(tag, b, c, p))
        .boxed()
}

fn any_known() -> BoxedStrategy<Known> {
    (
        proptest::option::of(any_art("detail")),
        proptest::option::of(any_art("listed")),
        any_art("entry"),
        any::<bool>(),
        any::<bool>(),
    )
        .prop_map(|(detail, listed, entry, remembered, warmed)| Known {
            detail,
            listed,
            // An entry carries no banner.
            entry: Artwork {
                anilist_banner: None,
                ..entry
            },
            remembered: remembered.then(|| "remembered".to_string()),
            warmed: warmed.then(|| "warmed".to_string()),
        })
        .boxed()
}

/// Every address an artwork names.
fn urls(a: &Artwork) -> Vec<String> {
    let c = a.cover_image.clone();
    let p = a.poster_image.clone();
    [
        a.anilist_banner.clone(),
        c.as_ref().and_then(|c| c.tiny.clone()),
        c.as_ref().and_then(|c| c.small.clone()),
        c.as_ref().and_then(|c| c.large.clone()),
        c.as_ref().and_then(|c| c.original.clone()),
        p.as_ref().and_then(|p| p.tiny.clone()),
        p.as_ref().and_then(|p| p.small.clone()),
        p.as_ref().and_then(|p| p.medium.clone()),
        p.as_ref().and_then(|p| p.large.clone()),
        p.as_ref().and_then(|p| p.original.clone()),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// The one holding the artwork is taken from: detail, listing, entry.
fn source(k: &Known) -> Artwork {
    k.detail
        .clone()
        .or_else(|| k.listed.clone())
        .unwrap_or_else(|| k.entry.clone())
}

proptest! {
    /// No address is made up: each one the answer names was held.
    #[test]
    fn every_address_was_held(known in any_known()) {
        let mut held: Vec<String> = [
            known.detail.as_ref().map(urls),
            known.listed.as_ref().map(urls),
            Some(urls(&known.entry)),
        ]
        .into_iter()
        .flatten()
        .flatten()
        .collect();
        held.extend(known.remembered.clone());
        held.extend(known.warmed.clone());
        for url in urls(&hero_art(known)) {
            prop_assert!(held.contains(&url), "{url} was never held");
        }
    }

    /// The poster, and a cover Kitsu has, come whole from one holding:
    /// sizes of two shows' readings are never mixed.
    #[test]
    fn kitsu_s_artwork_comes_whole_from_one_holding(known in any_known()) {
        let from = source(&known);
        let got = hero_art(known);
        prop_assert_eq!(&got.poster_image, &from.poster_image);
        if from.cover_image.is_some() {
            prop_assert_eq!(&got.cover_image, &from.cover_image);
        }
    }

    /// A stored detail's cover is never replaced: what the franchise
    /// page draws for a show is what the show's page draws.
    #[test]
    fn a_detail_s_cover_is_the_answer_s(known in any_known()) {
        prop_assume!(known.detail.is_some());
        let detail = known.detail.clone().expect("assumed");
        let remembered = known.remembered.clone();
        let got = hero_art(known);
        prop_assert_eq!(got.cover_image, detail.cover_image);
        prop_assert_eq!(got.anilist_banner, detail.anilist_banner.or(remembered));
    }

    /// A cover standing in for one Kitsu lacks is the banner the answer
    /// names, in both slots a hero is drawn from.
    #[test]
    fn a_stand_in_cover_is_the_banner(known in any_known()) {
        let from = source(&known);
        let got = hero_art(known);
        if from.cover_image.is_none() {
            if let Some(c) = &got.cover_image {
                prop_assert!(got.anilist_banner.is_some());
                prop_assert_eq!(&c.large, &got.anilist_banner);
                prop_assert_eq!(&c.original, &got.anilist_banner);
            }
        }
    }

    /// Held artwork is never dropped: where the holding the answer is
    /// taken from has an image, or a banner is remembered, the answer
    /// has one.
    #[test]
    fn something_held_is_something_to_draw(known in any_known()) {
        let from = source(&known);
        let any = !urls(&from).is_empty() || known.remembered.is_some();
        let got = hero_art(known);
        prop_assert_eq!(!urls(&got).is_empty(), any || got.cover_image.is_some());
        if any {
            prop_assert!(!urls(&got).is_empty());
        }
    }

    /// The detail is read exactly when it is not held and nothing held
    /// is wide: no cover and no banner where the artwork is taken
    /// from, and no banner remembered or warmed.
    #[test]
    fn the_detail_is_read_only_for_want_of_a_wide_image(k in any_known()) {
        let from = source(&k);
        let wide = from.cover_image.is_some()
            || from.anilist_banner.is_some()
            || k.remembered.is_some()
            || k.warmed.is_some();
        prop_assert_eq!(wants_detail(&k), k.detail.is_none() && !wide);
    }

    /// A show the page does not read, with no detail held, has a cover
    /// to draw: the read is never skipped into a blurred poster.
    #[test]
    fn a_show_not_read_for_has_a_cover_unless_its_detail_says_otherwise(k in any_known()) {
        if !wants_detail(&k) && k.detail.is_none() {
            prop_assert!(hero_art(k).cover_image.is_some());
        }
    }
}
