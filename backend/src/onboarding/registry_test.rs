//! The registry the tips are read from: the shipped one, or a test
//! run's own.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use super::*;

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/onboarding")
        .join(name)
}

#[test]
fn a_test_run_may_name_its_own_registry() {
    let path = fixture("load-tip.json");
    let tips = test_run_registry(Some(OsStr::new("1")), Some(path.as_os_str()))
        .expect("named")
        .expect("read");
    assert_eq!(tips.len(), 1);
    assert_eq!(tips[0].places, ["player-frame"]);
}

#[test]
fn outside_a_test_run_a_named_registry_means_nothing() {
    let path = fixture("load-tip.json");
    assert!(test_run_registry(None, Some(path.as_os_str())).is_none());
    assert!(test_run_registry(Some(OsStr::new("0")), Some(path.as_os_str())).is_none());
    assert!(test_run_registry(Some(OsStr::new("1")), None).is_none());
}

#[test]
fn a_registry_that_cannot_be_read_or_breaks_the_rules_is_refused() {
    let td = tempfile::TempDir::new().expect("tempdir");
    let missing = td.path().join("none.json");
    assert!(
        test_run_registry(Some(OsStr::new("1")), Some(missing.as_os_str()))
            .expect("named")
            .is_err()
    );
    let broken = td.path().join("broken.json");
    std::fs::write(
        &broken,
        r#"[{"id":"a","kind":"entry","since":"0.19.0","surface":"show","moment":"arrive","places":["a"]}]"#,
    )
    .expect("write");
    let err = test_run_registry(Some(OsStr::new("1")), Some(broken.as_os_str()))
        .expect("named")
        .expect_err("an entry with no walkthrough breaks the rules");
    assert!(err.contains("broken.json"), "{err}");
}
