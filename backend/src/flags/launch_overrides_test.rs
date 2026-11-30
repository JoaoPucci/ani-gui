//! Which launches read the saved overrides: every one but a test run
//! that did not ask, and that one exactly as before overrides existed.

use std::ffi::OsStr;

use super::{adopt_overrides, start_trusting, LaunchPlan};
use crate::flags::decl::FlagValue;
use crate::flags::overrides::{write, Overrides};
use crate::flags::store::{FlagStore, Origin};
use crate::flags::test_decls::{A, B, TEST_DECLS};

const SIGNED_FILE: &str = include_str!("../../tests/fixtures/flags-signature/flags.json");
const SIGNATURE: &str = include_str!("../../tests/fixtures/flags-signature/flags.json.minisig");
const KEY_ONE: &str = include_str!("../../tests/fixtures/flags-signature/test-key-one.pub");

fn key_one() -> &'static [&'static str] {
    let key: &'static str = Box::leak(KEY_ONE.trim().to_owned().into_boxed_str());
    Box::leak(vec![key].into_boxed_slice())
}

fn one() -> Option<&'static OsStr> {
    Some(OsStr::new("1"))
}

/// A store saving at `dir`'s overrides file, which holds `test_a` off
/// and `test_b` on.
fn store_with_saved(dir: &std::path::Path) -> FlagStore {
    let path = dir.join("flag-overrides.json");
    let saved: Overrides = [(A, false), (B, true)].into_iter().collect();
    write(&path, &saved).expect("write");
    FlagStore::pending(TEST_DECLS).with_overrides_file(Some(path))
}

/// Settle `store` from a test run's signed file, which turns `test_a`
/// on and leaves `test_b` off, and read the pair.
async fn settle_from_signed_file(
    dir: &std::path::Path,
    store: &FlagStore,
) -> (Option<FlagValue>, Option<FlagValue>) {
    let file = dir.join("flags.json");
    std::fs::write(&file, SIGNED_FILE).expect("write");
    std::fs::write(dir.join("flags.json.minisig"), SIGNATURE).expect("write");
    start_trusting(
        store.clone(),
        reqwest::Client::new(),
        LaunchPlan::Test { file: Some(file) },
        key_one(),
    )
    .await
    .expect("join");
    let r = store.current();
    (r.get(A), r.get(B))
}

#[tokio::test]
async fn a_normal_launch_settles_with_the_saved_overrides() {
    let td = tempfile::tempdir().expect("tempdir");
    let store = store_with_saved(td.path());
    assert!(adopt_overrides(&store, None, None));
    let got = settle_from_signed_file(td.path(), &store).await;
    assert_eq!(
        got,
        (Some(FlagValue::Bool(false)), Some(FlagValue::Bool(true)))
    );
    assert_eq!(store.origin_of(&TEST_DECLS[0]), Origin::Override);
    assert_eq!(store.origin_of(&TEST_DECLS[1]), Origin::Override);
}

#[tokio::test]
async fn a_test_run_that_did_not_ask_reads_none_and_settles_as_before() {
    let td = tempfile::tempdir().expect("tempdir");
    let store = store_with_saved(td.path());
    assert!(!adopt_overrides(&store, one(), None));
    let got = settle_from_signed_file(td.path(), &store).await;
    assert_eq!(
        got,
        (Some(FlagValue::Bool(true)), Some(FlagValue::Bool(false)))
    );
    assert_eq!(store.origin_of(&TEST_DECLS[0]), Origin::Test);
    assert_eq!(store.origin_of(&TEST_DECLS[1]), Origin::Test);
    assert_eq!(store.launch_overrides(), Overrides::new());
}

#[tokio::test]
async fn a_test_run_that_asked_settles_with_them_over_its_file() {
    let td = tempfile::tempdir().expect("tempdir");
    let store = store_with_saved(td.path());
    assert!(adopt_overrides(&store, one(), one()));
    let got = settle_from_signed_file(td.path(), &store).await;
    assert_eq!(
        got,
        (Some(FlagValue::Bool(false)), Some(FlagValue::Bool(true)))
    );
    assert_eq!(store.base().get(A), Some(FlagValue::Bool(true)));
}

#[tokio::test]
async fn no_file_or_nothing_saved_leaves_the_launch_as_it_was() {
    let none = FlagStore::pending(TEST_DECLS);
    assert!(!adopt_overrides(&none, None, None));
    let td = tempfile::tempdir().expect("tempdir");
    let missing =
        FlagStore::pending(TEST_DECLS).with_overrides_file(Some(td.path().join("missing.json")));
    assert!(!adopt_overrides(&missing, None, None));
    let got = settle_from_signed_file(td.path(), &missing).await;
    assert_eq!(
        got,
        (Some(FlagValue::Bool(true)), Some(FlagValue::Bool(false)))
    );
    assert_eq!(missing.origin_of(&TEST_DECLS[0]), Origin::Test);
}
