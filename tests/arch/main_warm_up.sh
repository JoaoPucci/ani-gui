#!/bin/sh

# Architectural invariant: the first statement of the Electron main
# process (electron/main.js), after its strict-mode directive, is the
# warm-up of Node's lazy `performance` global
# (electron/lib/warm-globals.cjs).
#
# Node's global `performance` is a getter that keeps the module it got
# on its first read. A read of it made while `perf_hooks` is still
# loading — by an inspector client, whose messages run from an
# interrupt, in the middle of the main thread's JavaScript — gets that
# module's unfinished exports, and `performance` stays undefined for the
# rest of the process. Every `fetch`, `Headers`, `Request` and
# `Response` in the main process then throws, and with them Electron's
# protocol handler, which serves the app's pages: the launch fails with
# "ERR_UNEXPECTED (-9) loading 'app://localhost/'". The warm-up loads
# `perf_hooks`, through the getter, before fetch can be loaded, so no
# read can pin it part-loaded any more. It comes first so that nothing
# in the file can load fetch ahead of it, whatever a later edit requires
# above it. lib/warm-globals.test.cjs runs the race against it.
#
# A syntactic constraint, per AGENTS.md §2: in electron/main.js, the
# first line that is neither blank nor a `//` comment starting at
# column zero is exactly `"use strict";`, and the next such line is
# exactly the warm-up's call, as written below. Anything else in those
# places fails it — a block comment, an indented comment, a hashbang,
# the call spelled another way — and is reworded to fit.
#
# What it does not establish: that the call does what the unit test
# says (the test does); that main.js is still what Electron runs first
# (electron/package.json's `main` names it, and this reads main.js
# whatever that names); or anything about what runs before main.js at
# all — Electron's own start-up, a `--require` a launch carries. A
# line holding only spaces is not blank here, and fails it.

set -eu

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$REPO_ROOT"

MAIN=electron/main.js
WARM_UP='require("./lib/warm-globals.cjs").warmGlobals();'

if [ ! -f "$MAIN" ]; then
    printf 'arch/main_warm_up FAIL: %s is missing\n' "$MAIN" >&2
    exit 1
fi

# The first two lines that are neither blank nor a column-zero comment.
first=$(grep -nvE '^(//.*)?$' "$MAIN" | head -n 2)
expected=$(printf '%s\n%s' '"use strict";' "$WARM_UP")
found=$(printf '%s\n' "$first" | cut -d: -f2-)

if [ "$found" != "$expected" ]; then
    printf 'arch/main_warm_up FAIL: %s must open with these two statements, before anything else:\n' "$MAIN" >&2
    printf '%s\n' "$expected" >&2
    printf 'its first two lines that are not blank or a // comment are:\n%s\n' "$first" >&2
    exit 1
fi

printf 'arch/main_warm_up: %s warms Node'\''s lazy performance global before anything else\n' "$MAIN"
