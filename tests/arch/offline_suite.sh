#!/bin/sh

# Architectural invariant: CI runs the backend's tests under
# tools/offline-run, so a test that sends a request off this machine
# fails the run.
#
# Refusing the network is not enough on its own. A test that tolerates
# a failed read passes whether the read is refused or answered, so a
# test can send a request off the machine on every run with every run
# green, refused on CI and answered wherever there is a network. The
# account route tests and the download, handoff and play tests did
# until the run recorded what it refused. The guard turns a refused
# request into a failed run, and this check keeps the guard in the
# workflow.
#
# The rule is syntactic, per the AGENTS.md rule on how these checks may
# read source: rust.yml has a line that is exactly the one running the
# suite under the guard, leading whitespace aside, or it does not. A
# line commented out is not one.
#
# Deliberately not covered, and said so:
#   - whether that line sits in the test job, on every leg of its
#     matrix, under a condition that ever holds — telling those apart
#     means parsing YAML and the expression language;
#   - the coverage and mutation runs, which run the same tests with
#     the network refused but not recorded;
#   - what the guard cannot see: a client built with `no_proxy()`, a
#     process given an environment of its own, a bare socket or name
#     lookup (tools/offline-run/src/lib.rs).
# A green run here means only that the workflow is configured to run
# the suite under the guard.

set -eu

REPO_ROOT="${ARCH_REPO_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$REPO_ROOT"

WORKFLOW=.github/workflows/rust.yml
RUN='run: cargo run --locked --quiet --manifest-path ../tools/offline-run/Cargo.toml -- cargo test --workspace --all-features'

failed=0
fail() {
    printf 'arch/offline_suite FAIL: %s\n' "$1" >&2
    failed=1
}

if [ ! -f tools/offline-run/Cargo.toml ]; then
    fail 'tools/offline-run is missing'
fi

if ! sed 's/^[[:space:]]*//' "$WORKFLOW" | grep -qxF -- "$RUN"; then
    fail "$WORKFLOW does not run the backend's tests under tools/offline-run (no line $RUN)"
fi

if [ "$failed" -eq 0 ]; then
    printf 'arch/offline_suite: ok\n'
fi
exit "$failed"
