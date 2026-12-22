//! The store with overrides: taken before it settles, laid over the
//! decided flags when it does, and saved for the next launch without
//! touching this one.

use super::{FlagStore, Origin, SaveError};
use crate::flags::decl::FlagValue;
use crate::flags::overrides::{read, Overrides};
use crate::flags::resolve::parse_document;
use crate::flags::test_decls::{A, B, TEST_DECLS};

fn set(pairs: &[(&'static str, bool)]) -> Overrides {
    pairs.iter().copied().collect()
}

fn on_doc() -> crate::flags::resolve::Document {
    parse_document(br#"{"flags":{"test_a":true,"test_b":true}}"#).expect("doc")
}

const A_DECL: &crate::flags::FlagDecl = &TEST_DECLS[0];
const B_DECL: &crate::flags::FlagDecl = &TEST_DECLS[1];

#[test]
fn overrides_taken_before_the_decision_are_laid_over_it() {
    let store = FlagStore::pending(TEST_DECLS);
    assert!(store.adopt(set(&[(A, false)])));
    assert_eq!(store.origin_of(A_DECL), Origin::Pending);
    assert!(store.settle(Some(&on_doc()), Origin::File));
    let now = store.current();
    assert_eq!(now.get(A), Some(FlagValue::Bool(false)));
    assert_eq!(now.get(B), Some(FlagValue::Bool(true)));
    assert_eq!(store.base().get(A), Some(FlagValue::Bool(true)));
    assert_eq!(store.origin(), Origin::File);
    assert_eq!(store.origin_of(A_DECL), Origin::Override);
    assert_eq!(store.origin_of(B_DECL), Origin::File);
    assert_eq!(store.launch_overrides(), set(&[(A, false)]));
}

#[test]
fn an_override_turns_a_flag_on_over_every_origin() {
    for origin in [Origin::File, Origin::Cache, Origin::Defaults, Origin::Test] {
        let store = FlagStore::pending(TEST_DECLS);
        assert!(store.adopt(set(&[(B, true)])));
        assert!(store.settle(None, origin));
        assert_eq!(
            store.current().get(B),
            Some(FlagValue::Bool(true)),
            "{origin:?}"
        );
        assert_eq!(store.origin_of(B_DECL), Origin::Override);
        assert_eq!(store.origin_of(A_DECL), origin);
    }
}

#[test]
fn overrides_come_too_late_once_the_flags_are_decided() {
    let store = FlagStore::pending(TEST_DECLS);
    assert!(store.settle(None, Origin::Defaults));
    assert!(!store.adopt(set(&[(A, true)])));
    assert_eq!(store.current().get(A), Some(FlagValue::Bool(false)));
    assert_eq!(store.origin_of(A_DECL), Origin::Defaults);
    assert_eq!(store.launch_overrides(), Overrides::new());
}

#[tokio::test(start_paused = true)]
async fn a_store_that_settles_itself_at_its_limit_keeps_the_overrides() {
    let store = FlagStore::pending(TEST_DECLS);
    assert!(store.adopt(set(&[(A, true)])));
    let flags = store.settled().await;
    assert_eq!(flags.get(A), Some(FlagValue::Bool(true)));
    assert_eq!(store.origin(), Origin::Defaults);
    assert_eq!(store.origin_of(A_DECL), Origin::Override);
}

#[tokio::test]
async fn a_saved_override_is_for_the_next_launch() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("flag-overrides.json");
    let store = FlagStore::pending(TEST_DECLS).with_overrides_file(Some(path.clone()));
    assert!(store.settle(None, Origin::Defaults));
    assert_eq!(
        store.save_override(A, Some(true)).await,
        Ok(set(&[(A, true)]))
    );
    assert_eq!(store.current().get(A), Some(FlagValue::Bool(false)));
    assert_eq!(store.origin_of(A_DECL), Origin::Defaults);
    assert_eq!(read(&path, TEST_DECLS), set(&[(A, true)]));
    assert_eq!(store.saved_overrides(), set(&[(A, true)]));
    assert_eq!(
        store.save_override(B, Some(false)).await,
        Ok(set(&[(A, true), (B, false)]))
    );
    assert_eq!(store.save_override(A, None).await, Ok(set(&[(B, false)])));
    assert_eq!(read(&path, TEST_DECLS), set(&[(B, false)]));

    let next = FlagStore::pending(TEST_DECLS).with_overrides_file(Some(path));
    assert!(next.adopt(next.saved_overrides()));
    assert!(next.settle(None, Origin::Defaults));
    assert_eq!(next.current().get(B), Some(FlagValue::Bool(false)));
    assert_eq!(next.origin_of(B_DECL), Origin::Override);
}

#[tokio::test]
async fn a_save_is_refused_for_no_such_flag_no_file_or_a_failed_write() {
    let none = FlagStore::fixed(TEST_DECLS);
    assert_eq!(
        none.save_override(A, Some(true)).await,
        Err(SaveError::NoFile)
    );
    assert_eq!(none.saved_overrides(), Overrides::new());
    let td = tempfile::tempdir().expect("tempdir");
    let store = FlagStore::fixed(TEST_DECLS)
        .with_overrides_file(Some(td.path().join("flag-overrides.json")));
    assert_eq!(
        store.save_override("nobody", Some(true)).await,
        Err(SaveError::Undeclared)
    );
    let blocker = td.path().join("blocker");
    std::fs::write(&blocker, b"x").expect("write");
    let blocked =
        FlagStore::fixed(TEST_DECLS).with_overrides_file(Some(blocker.join("flag-overrides.json")));
    assert_eq!(
        blocked.save_override(A, Some(true)).await,
        Err(SaveError::Write)
    );
}

#[tokio::test]
async fn two_saves_in_flight_both_land() {
    let td = tempfile::tempdir().expect("tempdir");
    let path = td.path().join("flag-overrides.json");
    let store = FlagStore::fixed(TEST_DECLS).with_overrides_file(Some(path.clone()));
    let (a, b) = tokio::join!(
        store.save_override(A, Some(true)),
        store.save_override(B, Some(true))
    );
    a.expect("a");
    b.expect("b");
    assert_eq!(read(&path, TEST_DECLS), set(&[(A, true), (B, true)]));
}

/// A save reads the file for the other overrides first: with the file
/// out of reach it fails, and the overrides in it stay.
#[tokio::test]
async fn a_save_with_the_file_out_of_reach_fails_and_keeps_the_others() {
    for case in crate::unreachable_cases::all("flag-overrides.json") {
        let path = case.app.join("flag-overrides.json");
        let kept = crate::flags::overrides::serialize(&set(&[(A, true)]));
        std::fs::write(&path, &kept).expect("write");
        let store = FlagStore::fixed(TEST_DECLS).with_overrides_file(Some(path.clone()));
        if !case.out_of_reach() {
            continue;
        }

        let saved = store.save_override(B, Some(true)).await;

        assert!(saved.is_err(), "{}", case.name);
        assert!(case.still_linked(), "{}", case.name);
        case.back();
        assert_eq!(std::fs::read(&path).expect("read"), kept, "{}", case.name);
    }
}

#[tokio::test]
async fn an_overrides_file_that_is_a_link_is_written_through_it() {
    let kept = crate::flags::overrides::serialize(&set(&[(A, true)]));
    for case in crate::unreachable_cases::linked("flag-overrides.json", &kept) {
        let path = case.app.join("flag-overrides.json");
        let store = FlagStore::fixed(TEST_DECLS).with_overrides_file(Some(path));
        assert!(store.save_override(B, Some(false)).await.is_ok());
        assert!(case.still_linked(), "{}", case.name);
        assert_eq!(
            read(&case.real, TEST_DECLS),
            set(&[(A, true), (B, false)]),
            "{}",
            case.name
        );
    }
}
