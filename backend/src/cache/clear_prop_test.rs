//! What "Clear metadata cache" keeps, over every set of rows: a row of
//! a family it keeps whole, and a reverse mapping with the mark that
//! names it, and a mark that the dub self-check counted a watched play
//! of a file, and nothing else. Ids are drawn padded and malformed too,
//! as rows older builds wrote can hold them. Which families are kept
//! whole is taken from [`kept_families`]: the route's case in
//! `api/clear_cache_test.rs` holds that list to its own table.

use super::*;
use proptest::prelude::*;

/// A family's prefix: one kept whole, the reverse mappings, their marks,
/// or one the button empties.
fn prefix() -> impl Strategy<Value = String> {
    let mut prefixes: Vec<String> = kept_families().map(String::from).to_vec();
    prefixes.extend([
        families::mapping(),
        families::MAPPING_PLAYED.to_string(),
        families::KITSU_ANIME.to_string(),
        families::SOURCE_NOTE.to_string(),
        families::play(),
        families::SOURCE_DUB.to_string(),
    ]);
    proptest::sample::select(prefixes)
}

/// Rows over a few shows and Kitsu ids, so marks and mappings meet.
fn rows() -> impl Strategy<Value = Vec<(String, String)>> {
    let ids = proptest::sample::select(vec!["1", " 1", "1\n", "01", "2", "", "x"]);
    let ends = proptest::sample::select(vec!["", ":counted"]);
    proptest::collection::vec((prefix(), 0u8..4, ends, ids), 0..24).prop_map(|rows| {
        let mut seen = HashSet::new();
        rows.into_iter()
            .map(|(prefix, show, end, id)| (format!("{prefix}show-{show}{end}"), id.to_string()))
            .filter(|(key, _)| seen.insert(key.clone()))
            .collect()
    })
}

/// Whether two stored ids name one Kitsu id: the same digits once the
/// whitespace around them is gone.
fn same_id(a: &str, b: &str) -> bool {
    let (a, b) = (a.trim(), b.trim());
    !a.is_empty() && a.bytes().all(|c| c.is_ascii_digit()) && a == b
}

proptest! {
    #[test]
    fn kept_is_the_viewers_rows_and_the_mappings_plays_stored(rows in rows()) {
        let kept = kept(&rows);
        let body = |key: &str| rows.iter().find(|(k, _)| k == key).map(|(_, b)| b.as_str());
        let mapping = families::mapping();
        for (key, _) in &rows {
            let show = key
                .strip_prefix(mapping.as_str())
                .or_else(|| key.strip_prefix(families::MAPPING_PLAYED));
            let counted_mark = key.starts_with(families::SOURCE_DUB) && key.ends_with(":counted");
            let expected = if counted_mark || kept_families().iter().any(|f| key.starts_with(f)) {
                true
            } else if let Some(show) = show {
                let mapped = body(&format!("{mapping}{show}"));
                let mark = body(&format!("{}{show}", families::MAPPING_PLAYED));
                matches!((mapped, mark), (Some(m), Some(p)) if same_id(m, p))
            } else {
                false
            };
            prop_assert_eq!(kept.contains(key), expected, "{}", key);
        }
        for key in &kept {
            prop_assert!(rows.iter().any(|(k, _)| k == key), "{} is no row", key);
        }
    }
}
