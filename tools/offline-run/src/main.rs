//! `offline-run <command> [args...]` — run the command with every
//! outside request sent to a proxy on this machine's loopback that
//! refuses it and records it (see the library's documentation for what
//! that does and does not see).
//!
//! The run fails when any request was recorded, whatever the command's
//! own status, and each request is listed. Otherwise the command's exit
//! status is the tool's. Usage errors and a command that cannot be
//! started exit 2.
//!
//! The backend's suite runs under it in CI, from `backend/`, once the
//! tool is built:
//!
//!     ../tools/offline-run/target/debug/offline-run cargo test --workspace --all-features
//!
//! Run as the binary, not through `cargo run`, which hands the command
//! its own package's variables and so makes the suite's cargo rebuild
//! crates whose build scripts watch them.

use std::process::{Command, ExitCode};

use offline_run::{exit_byte, report, Guard};

fn main() -> ExitCode {
    let mut args = std::env::args_os().skip(1);
    let Some(program) = args.next() else {
        eprintln!("usage: offline-run <command> [args...]");
        return ExitCode::from(2);
    };
    let guard = match Guard::start() {
        Ok(guard) => guard,
        Err(err) => {
            eprintln!("offline-run: cannot listen on loopback: {err}");
            return ExitCode::from(2);
        }
    };
    eprintln!(
        "offline-run: outside requests go to {}, which refuses them",
        guard.url()
    );
    let status = Command::new(&program).args(args).envs(guard.env()).status();
    let status = match status {
        Ok(status) => status,
        Err(err) => {
            eprintln!(
                "offline-run: cannot start {}: {err}",
                program.to_string_lossy()
            );
            return ExitCode::from(2);
        }
    };
    match guard.finish() {
        Ok(requests) if requests.is_empty() => ExitCode::from(exit_byte(status.code())),
        Ok(requests) => {
            eprint!("{}", report(&requests));
            ExitCode::FAILURE
        }
        Err(err) => {
            eprintln!("offline-run: cannot collect the requests: {err}");
            ExitCode::FAILURE
        }
    }
}
