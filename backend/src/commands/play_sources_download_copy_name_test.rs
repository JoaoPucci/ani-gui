//! How a copy's names are ordered under each platform's rule for
//! telling folders apart. The rule is handed in, so both run on every
//! platform: Windows' folders ignore case, and a name there that
//! differs from another only in case gives the other's folder.

use super::*;

fn uncensored() -> ListedRow {
    ListedRow {
        title: String::new(),
        episode: "3".into(),
        former: None,
        unverified: false,
        copy: Some(VersionKind::Uncensored),
    }
}

fn names(given: &[&str]) -> Vec<String> {
    given.iter().map(ToString::to_string).collect()
}

fn ordered(given: &[String], case: FolderCase) -> Vec<&str> {
    in_order_by(given, Some(&uncensored()), case)
        .into_iter()
        .map(String::as_str)
        .collect()
}

#[test]
fn a_tagged_name_differing_only_in_case_goes_first_where_folders_ignore_case() {
    let given = names(&["Old Show", "OLD SHOW [Uncensored]"]);
    assert_eq!(
        ordered(&given, FolderCase::Folded),
        ["OLD SHOW [Uncensored]", "Old Show"]
    );
}

#[test]
fn a_tagged_name_differing_only_in_case_keeps_its_place_where_case_counts() {
    let given = names(&["Old Show", "OLD SHOW [Uncensored]"]);
    assert_eq!(
        ordered(&given, FolderCase::Exact),
        ["Old Show", "OLD SHOW [Uncensored]"]
    );
}

#[test]
fn a_name_differing_by_more_than_case_keeps_its_place_where_folders_ignore_case() {
    // "ß" has no single capital: "STRASSE" is another folder's name on
    // Windows, not this one's in another case.
    for given in [
        names(&["Straße", "STRASSE [Uncensored]"]),
        names(&["Old Show", "Old Show 2 [Uncensored]"]),
        names(&["Old Show", "Old Shows [Uncensored]"]),
    ] {
        assert_eq!(
            ordered(&given, FolderCase::Folded),
            given.iter().map(String::as_str).collect::<Vec<_>>()
        );
    }
}

#[test]
fn letters_outside_ascii_differing_only_in_case_name_one_folder_where_folders_ignore_case() {
    let given = names(&["Ёлка", "ЁЛКА [Uncensored]"]);
    assert_eq!(
        ordered(&given, FolderCase::Folded),
        ["ЁЛКА [Uncensored]", "Ёлка"]
    );
}

#[test]
fn the_rule_is_the_platforms_own() {
    let expected = if cfg!(windows) {
        FolderCase::Folded
    } else {
        FolderCase::Exact
    };
    assert_eq!(FolderCase::HERE, expected);
    let given = names(&["Old Show", "OLD SHOW [Uncensored]"]);
    assert_eq!(
        in_order(&given, Some(&uncensored())),
        in_order_by(&given, Some(&uncensored()), expected)
    );
}
