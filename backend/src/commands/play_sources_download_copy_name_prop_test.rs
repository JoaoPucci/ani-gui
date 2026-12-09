//! Properties of a copy's naming: whatever the names and the copy, a
//! name keeps its folder, and the order looked under keeps the folder
//! found first.

use proptest::prelude::*;

use super::*;

fn name() -> impl Strategy<Value = String> {
    (
        prop::sample::select(vec!["Old Show", "Kept Show", "Show 1"]),
        prop::sample::select(vec!["", " (Uncensored)", " [Uncensored]", " (TV)"]),
    )
        .prop_map(|(title, tag)| format!("{title}{tag}"))
}

fn copy() -> impl Strategy<Value = Option<Option<VersionKind>>> {
    prop::sample::select(vec![
        None,
        Some(None),
        Some(Some(VersionKind::Standard)),
        Some(Some(VersionKind::Uncensored)),
    ])
}

fn row(copy: Option<VersionKind>) -> ListedRow {
    ListedRow {
        title: String::new(),
        episode: "3".into(),
        former: None,
        unverified: false,
        copy,
    }
}

proptest! {
    #[test]
    fn a_name_keeps_its_folder(name in name(), copy in copy(), twice in any::<bool>()) {
        let filed = copy.map(row);
        let named = in_copy(&name, filed.as_ref(), twice);
        prop_assert_eq!(without_version_tag(&named), without_version_tag(&name));
    }

    #[test]
    fn the_order_looked_under_keeps_the_folder_found_first(
        names in prop::collection::vec(name(), 1..6),
        copy in copy(),
    ) {
        let filed = copy.map(row);
        let ordered = in_order(&names, filed.as_ref());
        let mut sorted: Vec<&String> = ordered.clone();
        sorted.sort();
        let mut given: Vec<&String> = names.iter().collect();
        given.sort();
        prop_assert_eq!(sorted, given);
        prop_assert_eq!(without_version_tag(ordered[0]), without_version_tag(&names[0]));
        if copy != Some(Some(VersionKind::Uncensored)) {
            prop_assert_eq!(ordered, names.iter().collect::<Vec<_>>());
        }
    }
}
