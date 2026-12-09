//! How a copy's names are ordered when two of them give one folder:
//! as their text says, or as the filesystem of the chosen folder
//! answers. Windows' folders ignore case, and so do those on an exFAT
//! or FAT drive on any system, so a name there that differs from
//! another only in case gives the other's folder. The order asks the
//! filesystem rather than a rule of its own. The filesystem's answer is
//! handed in for the cases a disk here cannot show, and asked of the
//! real disk for those it can.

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

/// A filesystem that ignores case, for ASCII names.
fn ignoring_case(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

/// A filesystem on which every difference counts.
fn exact(_: &str, _: &str) -> bool {
    false
}

fn ordered(given: &[String], same: impl Fn(&str, &str) -> bool) -> Vec<&str> {
    in_order_by(given, Some(&uncensored()), same)
        .into_iter()
        .map(String::as_str)
        .collect()
}

#[test]
fn a_tagged_name_one_folder_with_another_goes_first_where_the_filesystem_finds_one() {
    let given = names(&["Old Show", "OLD SHOW [Uncensored]"]);
    assert_eq!(
        ordered(&given, ignoring_case),
        ["OLD SHOW [Uncensored]", "Old Show"]
    );
}

#[test]
fn a_tagged_name_differing_only_in_case_keeps_its_place_where_case_counts() {
    let given = names(&["Old Show", "OLD SHOW [Uncensored]"]);
    assert_eq!(
        ordered(&given, exact),
        ["Old Show", "OLD SHOW [Uncensored]"]
    );
}

#[test]
fn the_filesystem_is_asked_about_the_folders_the_names_give() {
    // Asked of the folders, not the names: the tag is not part of one.
    let asked = std::cell::RefCell::new(Vec::new());
    let given = names(&["Old Show", "OLD SHOW [Uncensored]"]);
    let _ = ordered(&given, |a, b| {
        asked.borrow_mut().push((a.to_string(), b.to_string()));
        false
    });
    assert_eq!(
        asked.into_inner(),
        [("Old Show".to_string(), "OLD SHOW".to_string())]
    );
}

#[test]
fn folders_one_by_their_text_are_one_whatever_the_filesystem_answers() {
    let given = names(&["Old Show: Part Two", "Old Show - Part Two [Uncensored]"]);
    assert_eq!(
        ordered(&given, exact),
        ["Old Show - Part Two [Uncensored]", "Old Show: Part Two"]
    );
}

/// Make `other` a second name of the folder `first` in `chosen`. A
/// disk that ignores case (Windows', and macOS' by default) has it
/// already, and the case is then asked of that disk. Elsewhere a link
/// stands in for it.
fn second_name(chosen: &Path, first: &str, other: &str) {
    std::fs::create_dir(chosen.join(first)).expect("the folder");
    if chosen.join(other).exists() {
        return;
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(chosen.join(first), chosen.join(other)).expect("its other name");
    #[cfg(windows)]
    panic!("a Windows disk that counts case: {}", chosen.display());
}

#[test]
fn two_names_of_one_folder_on_disk_are_one_folder() {
    let chosen = tempfile::tempdir().expect("dir");
    second_name(chosen.path(), "Old Show", "OLD SHOW");
    assert!(one_folder(
        &chosen.path().join("Old Show"),
        &chosen.path().join("OLD SHOW")
    ));
}

#[test]
fn two_folders_on_disk_are_two() {
    let chosen = tempfile::tempdir().expect("dir");
    std::fs::create_dir(chosen.path().join("Old Show")).expect("one");
    std::fs::create_dir(chosen.path().join("Kept Show")).expect("another");
    assert!(!one_folder(
        &chosen.path().join("Old Show"),
        &chosen.path().join("Kept Show")
    ));
}

#[test]
fn a_folder_that_is_not_there_is_one_with_nothing() {
    let chosen = tempfile::tempdir().expect("dir");
    std::fs::create_dir(chosen.path().join("Old Show")).expect("one");
    for (a, b) in [("Old Show", "Gone Show"), ("Gone Show", "Gone Show 2")] {
        assert!(!one_folder(&chosen.path().join(a), &chosen.path().join(b)));
    }
}

#[cfg(target_os = "linux")]
#[test]
fn names_differing_only_in_case_are_two_folders_where_the_filesystem_counts_case() {
    let chosen = tempfile::tempdir().expect("dir");
    std::fs::create_dir(chosen.path().join("Old Show")).expect("one");
    std::fs::create_dir(chosen.path().join("OLD SHOW")).expect("another");
    assert!(!one_folder(
        &chosen.path().join("Old Show"),
        &chosen.path().join("OLD SHOW")
    ));
}

#[test]
fn the_order_asks_the_disk_of_the_chosen_folder() {
    let chosen = tempfile::tempdir().expect("dir");
    second_name(chosen.path(), "Old Show", "OLD SHOW");
    let given = names(&["Old Show", "OLD SHOW [Uncensored]"]);
    let order: Vec<&str> = in_order(&given, Some(&uncensored()), chosen.path())
        .into_iter()
        .map(String::as_str)
        .collect();
    assert_eq!(order, ["OLD SHOW [Uncensored]", "Old Show"]);
}
