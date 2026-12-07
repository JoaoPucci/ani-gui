//! Property coverage for the franchise relations page: which relations
//! it reads, when it is no answer, and that paging stops.
//!
//! Every strategy returns a `BoxedStrategy`, for the Windows test
//! build's PDB limit (see `kitsu_relations_prop_test.rs`).

use proptest::prelude::*;
use serde_json::{json, Value};

use super::{listing_complete, more_pages, parse_franchise_page, Artwork, FRANCHISE_MAX_PAGES};

/// What a relation says of its destination.
#[derive(Debug, Clone)]
enum Dest {
    /// No `destination` at all.
    Absent,
    /// A destination without its `data` key.
    NoData,
    /// `data: null`: the relation points nowhere.
    Null,
    /// A pointer to the anime with this id.
    To(u8),
}

fn dest() -> BoxedStrategy<Dest> {
    prop_oneof![
        1 => Just(Dest::Absent),
        1 => Just(Dest::NoData),
        2 => Just(Dest::Null),
        8 => (0u8..5).prop_map(Dest::To),
    ]
    .boxed()
}

/// An included anime: its id, whether it carries attributes, whether
/// it carries its title, and whether it carries its start.
type Node = (u8, bool, bool, bool);

fn node() -> BoxedStrategy<Node> {
    (
        0u8..5,
        prop::bool::weighted(0.9),
        prop::bool::weighted(0.9),
        prop::bool::weighted(0.9),
    )
        .boxed()
}

type Page = (Vec<Dest>, Vec<Node>, Option<usize>);

fn page() -> BoxedStrategy<Page> {
    (
        prop::collection::vec(dest(), 0..5),
        prop::collection::vec(node(), 0..5),
        proptest::option::of(0usize..6),
    )
        .boxed()
}

fn body(dests: &[Dest], nodes: &[Node], count: Option<usize>) -> Vec<u8> {
    let edges: Vec<Value> = dests
        .iter()
        .map(|d| {
            let links = match d {
                Dest::Absent => json!({}),
                Dest::NoData => json!({ "destination": { "links": {} } }),
                Dest::Null => json!({ "destination": { "data": null } }),
                Dest::To(id) => {
                    json!({ "destination": { "data": { "type": "anime", "id": id.to_string() } } })
                }
            };
            json!({ "type": "mediaRelationships", "attributes": { "role": "sequel" }, "relationships": links })
        })
        .collect();
    let included: Vec<Value> = nodes
        .iter()
        .map(|(id, attrs, title, start)| {
            if !*attrs {
                return json!({ "type": "anime", "id": id.to_string() });
            }
            let mut a = json!({ "subtype": "TV", "status": "finished", "episodeCount": 3 });
            if *title {
                a["canonicalTitle"] = json!(format!("T{id}"));
            }
            if *start {
                a["startDate"] = json!("2020-01-01");
            }
            json!({ "type": "anime", "id": id.to_string(), "attributes": a })
        })
        .collect();
    let mut doc = json!({ "data": edges, "included": included });
    if let Some(count) = count {
        doc["meta"] = json!({ "count": count });
    }
    serde_json::to_vec(&doc).expect("serialise")
}

/// The ids a page is specified to read as, in order, or `None` where it
/// is no answer.
fn model(dests: &[Dest], nodes: &[Node]) -> Option<Vec<String>> {
    if nodes.iter().any(|(_, attrs, _, _)| !attrs) {
        return None;
    }
    let mut out = Vec::new();
    for d in dests {
        match d {
            Dest::Absent | Dest::NoData => return None,
            Dest::Null => {}
            Dest::To(id) => {
                let (_, _, title, start) = nodes.iter().find(|(n, _, _, _)| n == id)?;
                if !title || !start {
                    return None;
                }
                out.push(id.to_string());
            }
        }
    }
    Some(out)
}

/// One size of an image as Kitsu's answer carries it.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Size {
    /// The key is not there.
    Absent,
    /// The key is there and null.
    Null,
    /// An address.
    Url,
}

fn size() -> BoxedStrategy<Size> {
    prop_oneof![Just(Size::Absent), Just(Size::Null), Just(Size::Url)].boxed()
}

/// An image of an anime: not carried, null, or a bag of sizes.
#[derive(Debug, Clone)]
enum Image {
    Absent,
    Null,
    Sizes(Vec<Size>),
}

fn image(sizes: usize) -> BoxedStrategy<Image> {
    prop_oneof![
        1 => Just(Image::Absent),
        1 => Just(Image::Null),
        6 => prop::collection::vec(size(), sizes).prop_map(Image::Sizes),
    ]
    .boxed()
}

const POSTER_SIZES: [&str; 5] = ["tiny", "small", "medium", "large", "original"];
const COVER_SIZES: [&str; 4] = ["tiny", "small", "large", "original"];

/// The address `kind`'s `size` has for anime `id`.
fn address(id: usize, kind: &str, size: &str) -> String {
    format!("https://media.kitsu.app/anime/{id}/{kind}/{size}.jpg")
}

/// Writes `image` into `attrs` under `key`, as Kitsu would.
fn carry(attrs: &mut Value, key: &str, id: usize, kind: &str, names: &[&str], image: &Image) {
    match image {
        Image::Absent => {}
        Image::Null => attrs[key] = Value::Null,
        Image::Sizes(sizes) => {
            let mut bag = json!({});
            for (name, size) in names.iter().zip(sizes) {
                match size {
                    Size::Absent => {}
                    Size::Null => bag[*name] = Value::Null,
                    Size::Url => bag[*name] = json!(address(id, kind, name)),
                }
            }
            attrs[key] = bag;
        }
    }
}

/// The address `image` holds at `name`, if it holds one.
fn held(image: &Image, id: usize, kind: &str, names: &[&str], name: &str) -> Option<String> {
    let Image::Sizes(sizes) = image else {
        return None;
    };
    let at = names.iter().position(|n| *n == name)?;
    (sizes[at] == Size::Url).then(|| address(id, kind, name))
}

/// A page relating one anime per element, each with the images given.
fn art_body(shows: &[(Image, Image)]) -> Vec<u8> {
    let mut edges = Vec::new();
    let mut included = Vec::new();
    for (id, (poster, cover)) in shows.iter().enumerate() {
        edges.push(json!({
            "type": "mediaRelationships",
            "attributes": { "role": "sequel" },
            "relationships": { "destination": { "data": { "type": "anime", "id": id.to_string() } } }
        }));
        let mut attrs = json!({
            "subtype": "TV", "status": "finished", "episodeCount": 3,
            "canonicalTitle": format!("T{id}"), "startDate": "2020-01-01"
        });
        carry(
            &mut attrs,
            "posterImage",
            id,
            "poster",
            &POSTER_SIZES,
            poster,
        );
        carry(&mut attrs, "coverImage", id, "cover", &COVER_SIZES, cover);
        included.push(json!({ "type": "anime", "id": id.to_string(), "attributes": attrs }));
    }
    serde_json::to_vec(&json!({ "data": edges, "included": included })).expect("serialise")
}

proptest! {
    /// Whatever sizes an anime's images come in, absent, null or
    /// there, the page reads, keeps each address under the size it came
    /// under for every anime it relates and for no other, and the one
    /// poster and one cover its entry carries are out of those.
    #[test]
    fn every_size_an_anime_carries_is_kept_under_its_own_name(
        shows in prop::collection::vec((image(5), image(4)), 0..4)
    ) {
        let page = parse_franchise_page(&art_body(&shows)).expect("an answer");
        let ids: Vec<String> = page.art.keys().cloned().collect();
        let want: Vec<String> = (0..shows.len()).map(|id| id.to_string()).collect();
        prop_assert_eq!(ids, want);
        for (id, (poster, cover)) in shows.iter().enumerate() {
            let art = &page.art[&id.to_string()];
            prop_assert!(art.anilist_banner.is_none());
            let p = |name| held(poster, id, "poster", &POSTER_SIZES, name);
            let c = |name| held(cover, id, "cover", &COVER_SIZES, name);
            prop_assert_eq!(art.poster_image.is_some(), matches!(poster, Image::Sizes(_)));
            prop_assert_eq!(art.cover_image.is_some(), matches!(cover, Image::Sizes(_)));
            if let Some(kept) = &art.poster_image {
                prop_assert_eq!(&kept.tiny, &p("tiny"));
                prop_assert_eq!(&kept.small, &p("small"));
                prop_assert_eq!(&kept.medium, &p("medium"));
                prop_assert_eq!(&kept.large, &p("large"));
                prop_assert_eq!(&kept.original, &p("original"));
            }
            if let Some(kept) = &art.cover_image {
                prop_assert_eq!(&kept.tiny, &c("tiny"));
                prop_assert_eq!(&kept.small, &c("small"));
                prop_assert_eq!(&kept.large, &c("large"));
                prop_assert_eq!(&kept.original, &c("original"));
            }
            let entry = page.relations[id].entry.as_ref().expect("an anime's entry");
            prop_assert_eq!(&entry.poster, &p("medium").or_else(|| p("small")).or_else(|| p("original")));
            prop_assert_eq!(&entry.cover, &c("large").or_else(|| c("original")));

            // What the entry alone gives a banner to pick from: its two
            // addresses and no other, and none where it has none.
            let alone = Artwork::of_entry(entry);
            prop_assert!(alone.anilist_banner.is_none());
            let covers: Vec<String> = alone.cover_image.iter()
                .flat_map(|i| [&i.tiny, &i.small, &i.large, &i.original])
                .flatten().cloned().collect();
            let posters: Vec<String> = alone.poster_image.iter()
                .flat_map(|i| [&i.tiny, &i.small, &i.medium, &i.large, &i.original])
                .flatten().cloned().collect();
            prop_assert_eq!(covers, entry.cover.iter().cloned().collect::<Vec<_>>());
            prop_assert_eq!(posters, entry.poster.iter().cloned().collect::<Vec<_>>());
        }
    }

    /// The relations are the included destinations, in order, and a
    /// page that leaves out what it is asked for is no answer.
    #[test]
    fn the_relations_are_the_included_destinations_or_no_answer((dests, nodes, count) in page()) {
        let parsed = parse_franchise_page(&body(&dests, &nodes, count));
        match model(&dests, &nodes) {
            None => prop_assert!(parsed.is_err(), "a page missing what was asked for read as an answer"),
            Some(want) => {
                let got = parsed.expect("an answer");
                let read: Vec<String> = got.relations.iter().map(|r| r.id.clone()).collect();
                prop_assert_eq!(read, want);
                prop_assert_eq!(got.read, dests.len());
                prop_assert_eq!(got.count, count);
            }
        }
    }

    /// Any body reads as a page or an error, never a panic.
    #[test]
    fn the_franchise_parser_answers_any_body(body in prop::collection::vec(any::<u8>(), 0..64)) {
        let _ = parse_franchise_page(&body);
    }

    /// Paging never passes the cap, never asks past an empty page, and
    /// a listing it stops short of Kitsu's count is incomplete.
    #[test]
    fn paging_is_bounded(pages in 0usize..10, rows in 0usize..200, last in 0usize..21, count in proptest::option::of(0usize..200)) {
        let more = more_pages(pages, rows, last, count);
        if pages >= FRANCHISE_MAX_PAGES || last == 0 {
            prop_assert!(!more);
        }
        if !more && count.is_some_and(|c| rows < c) {
            prop_assert!(!listing_complete(rows, count));
        }
    }
}
