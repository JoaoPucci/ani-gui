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
//! The backend's suite runs under it in CI, from `backend/`:
//!
//!     cargo run --manifest-path ../tools/offline-run/Cargo.toml -- cargo test --workspace --all-features

use std::process::{Command, ExitCode, ExitStatus};

use offline_run::{report, Guard};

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
        Ok(requests) if requests.is_empty() => exit_code(status),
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

/// The command's status as the tool's own. A failure whose code does
/// not fit in a byte, or that has no code (a signal), stays a failure.
fn exit_code(status: ExitStatus) -> ExitCode {
    match status.code() {
        Some(0) => ExitCode::SUCCESS,
        Some(code) => u8::try_from(code)
            .ok()
            .filter(|&code| code != 0)
            .map_or(ExitCode::FAILURE, ExitCode::from),
        None => ExitCode::FAILURE,
    }
}
