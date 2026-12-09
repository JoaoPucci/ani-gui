//! The binary's contract: a run that sent a request fails whatever the
//! command's own status, and a run that sent none keeps it.
//!
//! The command each case runs is this test binary again, at the
//! ignored `probe` below, so the child is the same program on every
//! platform: it reads the proxy the guard handed it and, when asked
//! to, sends a request there.

use std::io::Write;
use std::net::TcpStream;
use std::process::{Command, Output};

/// What the probe sends through the proxy, if anything.
const ASK: &str = "OFFLINE_RUN_PROBE_ASK";
/// The status the probe exits with.
const EXIT: &str = "OFFLINE_RUN_PROBE_EXIT";
/// Set by the cases, so the probe never runs in an ordinary
/// `cargo test -- --ignored`.
const PROBING: &str = "OFFLINE_RUN_PROBE";

fn run(ask: Option<&str>, exit: u8) -> Output {
    let probe = std::env::current_exe().expect("this test binary");
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_offline-run"));
    cmd.arg(probe)
        .args(["--exact", "probe", "--ignored", "--quiet", "--nocapture"])
        .env(PROBING, "1")
        .env(EXIT, exit.to_string());
    match ask {
        Some(ask) => cmd.env(ASK, ask),
        None => cmd.env_remove(ASK),
    };
    cmd.output().expect("offline-run runs")
}

#[test]
fn a_command_that_sent_a_request_fails_the_run_though_it_succeeded() {
    let out = run(Some("CONNECT graphql.anilist.co:443 HTTP/1.1"), 0);
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(1), "{stderr}");
    assert!(
        stderr.contains("1 x CONNECT graphql.anilist.co:443 HTTP/1.1"),
        "the request is named: {stderr}"
    );
}

#[test]
fn a_command_that_sent_nothing_keeps_its_success() {
    let out = run(None, 0);
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[test]
fn a_command_that_sent_nothing_keeps_its_failure() {
    let out = run(None, 3);
    assert_eq!(
        out.status.code(),
        Some(3),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[test]
fn no_command_is_a_usage_error() {
    let out = Command::new(env!("CARGO_BIN_EXE_offline-run"))
        .output()
        .expect("offline-run runs");
    assert_eq!(out.status.code(), Some(2));
}

#[test]
fn a_command_that_cannot_start_is_a_usage_error() {
    let out = Command::new(env!("CARGO_BIN_EXE_offline-run"))
        .arg("offline-run-no-such-command")
        .output()
        .expect("offline-run runs");
    assert_eq!(out.status.code(), Some(2));
}

/// The child the cases run. It fails the case that started it unless
/// the guard's proxy is in its environment; when asked, it sends one
/// request line there.
#[test]
#[ignore = "run by the other cases, as the command under offline-run"]
fn probe() {
    if std::env::var_os(PROBING).is_none() {
        return;
    }
    let proxy = std::env::var("https_proxy").expect("the guard's proxy is set");
    assert_eq!(
        std::env::var("no_proxy").as_deref(),
        Ok("127.0.0.1,localhost,::1")
    );
    if let Ok(ask) = std::env::var(ASK) {
        let addr = proxy.strip_prefix("http://").expect("an http proxy");
        let mut stream = TcpStream::connect(addr).expect("the guard listens");
        stream
            .write_all(format!("{ask}\r\n\r\n").as_bytes())
            .expect("write");
        // Waits for the guard to hang up, as a client waits for its
        // answer, so the request is read before the run ends.
        let _ = std::io::Read::read_to_end(&mut stream, &mut Vec::new());
    }
    let exit: i32 = std::env::var(EXIT)
        .expect("an exit status")
        .parse()
        .expect("a number");
    std::process::exit(exit);
}
