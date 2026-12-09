//! Properties of a copy's naming: whatever the names and the copy, a
//! name keeps its folder, and the order looked under keeps the order
//! the folders are found in, looking under a folder's tagged names
//! first for the uncensored copy.

use proptest::prelude::*;

use super::*;

fn name() -> impl Strategy<Value = String> {
    (
        prop::sample::select(vec![
            "Old Show",
            "Kept Show",
            "Old Show: Part",
            "Old Show - Part",
        ]),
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

/// The folders `names` give, in the order each is first given.
fn first_seen(names: &[&String]) -> Vec<String> {
    let mut seen: Vec<String> = Vec::new();
    for name in names {
        let given = folder(name);
        if !seen.contains(&given) {
            seen.push(given);
        }
    }
    seen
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
        let ordered = in_order_by(&names, filed.as_ref(), |_: &str, _: &str| false);
        let mut sorted: Vec<&String> = ordered.clone();
        sorted.sort();
        let mut given: Vec<&String> = names.iter().collect();
        given.sort();
        prop_assert_eq!(sorted, given);
        prop_assert_eq!(first_seen(&ordered), first_seen(&names.iter().collect::<Vec<_>>()));
        if copy == Some(Some(VersionKind::Uncensored)) {
            // Within a folder, every tagged name is looked under before
            // any untagged one.
            for (i, early) in ordered.iter().enumerate() {
                for late in &ordered[i + 1..] {
                    prop_assert!(
                        folder(early) != folder(late) || tagged(early) || !tagged(late),
                        "{:?} before {:?}", early, late
                    );
                }
            }
        } else {
            prop_assert_eq!(ordered, names.iter().collect::<Vec<_>>());
        }
    }
}

/// A name of one of two shows, in one of three cases, with or without
/// the uncensored copy's tag.
fn cased_name() -> impl Strategy<Value = String> {
    (
        prop::sample::select(vec![
            "Old Show",
            "OLD SHOW",
            "old show",
            "Kept Show",
            "KEPT SHOW",
        ]),
        prop::sample::select(vec!["", " (Uncensored)", " [UNCENSORED]"]),
    )
        .prop_map(|(title, tag)| format!("{title}{tag}"))
}

/// The folder `name` gives, as a filesystem that ignores case (for
/// ASCII names) or one that counts it tells folders apart.
fn folder_as(name: &str, folded: bool) -> String {
    if folded {
        folder(name).to_lowercase()
    } else {
        folder(name)
    }
}

proptest! {
    #[test]
    fn the_order_looked_under_tells_folders_apart_as_the_filesystem_does(
        names in prop::collection::vec(cased_name(), 1..6),
        copy in copy(),
        folded in any::<bool>(),
    ) {
        let filed = copy.map(row);
        let ordered = in_order_by(&names, filed.as_ref(), |a: &str, b: &str| {
            folded && a.eq_ignore_ascii_case(b)
        });
        let mut sorted: Vec<&String> = ordered.clone();
        sorted.sort();
        let mut given: Vec<&String> = names.iter().collect();
        given.sort();
        prop_assert_eq!(sorted, given);
        let seen = |list: &[&String]| {
            let mut seen: Vec<String> = Vec::new();
            for name in list {
                let given = folder_as(name, folded);
                if !seen.contains(&given) {
                    seen.push(given);
                }
            }
            seen
        };
        prop_assert_eq!(seen(&ordered), seen(&names.iter().collect::<Vec<_>>()));
        if copy == Some(Some(VersionKind::Uncensored)) {
            for (i, early) in ordered.iter().enumerate() {
                for late in &ordered[i + 1..] {
                    prop_assert!(
                        folder_as(early, folded) != folder_as(late, folded)
                            || tagged(early)
                            || !tagged(late),
                        "{:?} before {:?}", early, late
                    );
                }
            }
        } else {
            prop_assert_eq!(ordered, names.iter().collect::<Vec<_>>());
        }
    }
}
