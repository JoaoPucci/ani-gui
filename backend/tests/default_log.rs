//! What a launch's log keeps when nothing sets `RUST_LOG`.
//!
//! The real binary, started with the variable unset, so the filter is
//! the one the app ships with and the subscriber is the one `main`
//! installs. A line the backend writes on purpose at `info` or above
//! has to come out of it.

mod common;

use std::path::Path;

#[test]
fn a_launch_that_removes_an_earlier_versions_script_copy_says_so_in_its_log() {
    let root = tempfile::tempdir().expect("root");
    // Where versions before 0.11 kept their copy of the script: the
    // boot sweep removes it and logs each path it removed.
    let cache = root.path().join("cache");
    std::fs::create_dir_all(&cache).expect("cache");
    let copy = cache.join("ani-cli");
    std::fs::write(&copy, b"#!/bin/sh\n").expect("the copy");

    let mut cmd = common::command(
        Path::new(env!("CARGO_BIN_EXE_ani-gui-backend")),
        root.path(),
    );
    cmd.env_remove("RUST_LOG");
    let mut backend = common::start(cmd);
    let log = backend.startup_log.clone();
    let _ = backend.child.kill();
    let _ = backend.child.wait();

    assert!(!copy.exists(), "the sweep removed the copy");
    assert!(
        log.lines().any(|l| l.contains("starting ani-gui-backend")),
        "the log is the launch's own:\n{log}"
    );
    assert!(
        log.lines().any(|l| l.contains("ani_gui::")
            && l.contains("removed the script copy an earlier version maintained")),
        "the removal is in the log:\n{log}"
    );
}
