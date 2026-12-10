//! Which listing names a guessed card's row.

use proptest::prelude::*;

use super::*;
use crate::sources::registry::hianime::memory::Copy;

fn listing(keys: &[String]) -> Listing {
    Listing {
        copies: keys
            .iter()
            .map(|key| Copy {
                key: key.clone(),
                ..Copy::default()
            })
            .collect(),
        ..Listing::default()
    }
}

fn keyed(slug: &str) -> String {
    format!(
        "{}:{slug}",
        crate::scraper::provider::ProviderId::Hianime.label()
    )
}

#[test]
fn a_listing_names_the_row_it_lists_a_copy_of() {
    let both = listing(&[keyed("show-uncensored-8"), keyed("show-7")]);
    assert!(names_row(&both, &keyed("show-7")));
    assert!(names_row(&both, &keyed("show-uncensored-8")));
    assert!(!names_row(&both, &keyed("show-2-9")));
}

#[test]
fn a_retired_rows_listing_is_named_by_its_words() {
    let picked = listing(&[keyed("gintama-season-5-1385")]);
    assert!(names_row(&picked, "gintama-season-5-31"));
    assert!(!names_row(&picked, "gintama-2017-31"));
}

#[test]
fn a_listing_with_no_copies_names_no_row() {
    assert!(!names_row(&Listing::default(), &keyed("show-7")));
}

fn slug() -> impl Strategy<Value = String> {
    ("[a-z]{1,6}(-[a-z]{1,6}){0,2}", 1u32..9999).prop_map(|(words, id)| format!("{words}-{id}"))
}

proptest! {
    /// Whether a listing names a row is whether any one of its copies
    /// does, whatever their order: a copy added never takes the row
    /// away, and the order hianime lists its copies in changes nothing.
    #[test]
    fn a_listing_names_a_row_when_any_of_its_copies_does(
        slugs in proptest::collection::vec(slug(), 0..4),
        row in slug(),
        bare in any::<bool>(),
    ) {
        let keys: Vec<String> = slugs.iter().map(|s| keyed(s)).collect();
        let row = if bare { row } else { keyed(&row) };
        let named = names_row(&listing(&keys), &row);
        let each = keys.iter().any(|key| names_row(&listing(std::slice::from_ref(key)), &row));
        prop_assert_eq!(named, each);
        let mut reversed = keys.clone();
        reversed.reverse();
        prop_assert_eq!(names_row(&listing(&reversed), &row), named);
        let mut more = keys.clone();
        more.push(keyed("another-show-1"));
        prop_assert!(!named || names_row(&listing(&more), &row));
        // The row's own key is always named.
        let mut with_row = keys;
        if !bare {
            with_row.push(row.clone());
            prop_assert!(names_row(&listing(&with_row), &row));
        }
    }
}
