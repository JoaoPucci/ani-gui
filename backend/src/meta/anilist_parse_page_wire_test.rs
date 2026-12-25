//! AniList's by-MAL page, as it served one: a page naming many
//! MyAnimeList ids answers, for each, exactly what that id's own page
//! answers. The grouping read asks its ids together on that ground
//! (`tests/fixtures/tracker-map/wire/anilist-mals-*.json`).

use super::{page_has_next, parse_media_ids_recording_mal, parse_media_listed_by_mal_response};

const BATCH: &[u8] =
    include_bytes!("../../../tests/fixtures/tracker-map/wire/anilist-mals-batch.json");

/// The ids the recorded batch named, in the order it named them.
const ASKED: [u32; 9] = [
    22297,
    11741,
    32032,
    51535,
    57820,
    210,
    437,
    23135,
    999_999_999,
];

/// Each id's own page, as AniList served it.
const SINGLES: [(u32, &[u8]); 3] = [
    (
        22297,
        include_bytes!("../../../tests/fixtures/tracker-map/wire/anilist-mals-22297.json"),
    ),
    (
        51535,
        include_bytes!("../../../tests/fixtures/tracker-map/wire/anilist-mals-51535.json"),
    ),
    (
        999_999_999,
        include_bytes!("../../../tests/fixtures/tracker-map/wire/anilist-mals-999999999.json"),
    ),
];

#[test]
fn a_page_of_many_ids_answers_each_id_as_its_own_page_does() {
    assert!(!page_has_next(BATCH).expect("a page"), "the page is whole");
    let listed = parse_media_listed_by_mal_response(BATCH).expect("a page");
    for (mal, single) in SINGLES {
        assert!(!page_has_next(single).expect("a page"));
        let alone = parse_media_ids_recording_mal(single, mal).expect("a page");
        let together = listed.get(&mal).cloned().unwrap_or_default();
        assert_eq!(together, alone, "MAL {mal}");
        assert_eq!(
            parse_media_ids_recording_mal(BATCH, mal).expect("a page"),
            alone,
            "MAL {mal}, read off the batch the way one id's page is read"
        );
    }
}

#[test]
fn an_id_no_media_records_is_absent_from_the_page_and_every_other_id_is_there() {
    let listed = parse_media_listed_by_mal_response(BATCH).expect("a page");
    assert!(!listed.contains_key(&999_999_999));
    for mal in ASKED.iter().filter(|m| **m != 999_999_999) {
        assert_eq!(listed.get(mal).map(Vec::len), Some(1), "MAL {mal}");
    }
    assert_eq!(
        listed.len(),
        ASKED.len() - 1,
        "nothing the batch did not ask"
    );
}
