#!/bin/sh
# Architectural invariant: every e2e launch of Electron goes through
# the one shared launch helper, electron/e2e/launch.ts, and no spec
# takes Playwright's first window, which is the splash.
#
# That helper passes `--mute-audio`, and refuses a display someone may
# be looking at (electron/lib/e2e-display.cjs). A headless test launch still
# opens the host's audio device, and test runs have played sound on
# the desktop of whoever was running them. Muting is cheap to forget
# in a new spec and invisible when forgotten — nothing fails, the
# machine just makes noise — so it lives in one place, and this check
# keeps it there.
#
# Two halves, neither of them interpretation:
#
#   - this check, a syntactic constraint: Playwright's Electron driver
#     is `_electron`, and that token appears in exactly one file under
#     electron/ — the helper. Comments count; the constraint is that
#     the token is absent, not that it is unused.
#   - smoke.spec.ts runs the subject: it launches the packaged app
#     through the helper and asks the running app whether the switch
#     is on its command line.
#
# What this does not cover: a launch that reaches the binary without
# the driver — `child_process.spawn` on the packaged path, say — the
# driver reached under a name that never spells `_electron`, or a
# Playwright suite outside electron/, which is the only tree scanned.
# One launch without the driver exists, in the helper itself:
# spawnPackagedApp, for a spec that has to own the app's stdout and
# stderr, passes the same switches. chromium-proxy.spec.ts starts it
# under a program that prints the command line in the app's place and
# finds them there; this check would not notice a launch like it
# anywhere else. The firstWindow rule likewise misses a spec that
# takes the splash some other way — `app.windows()[0]`,
# `app.waitForEvent("window")`, a computed name — and any spec outside
# electron/.

set -eu

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$REPO_ROOT"

HELPER='electron/e2e/launch.ts'
failed=0

if [ ! -f "$HELPER" ]; then
    printf 'arch/e2e_launch FAIL: the shared launch helper %s does not exist\n' "$HELPER" >&2
    failed=1
fi

others=$(grep -rlF \
    --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=dist-e2e \
    --exclude-dir=playwright-report --exclude-dir=test-results \
    '_electron' electron | grep -vxF "$HELPER" || true)
if [ -n "$others" ]; then
    printf 'arch/e2e_launch FAIL: Playwright'\''s Electron driver is named outside %s;\n' "$HELPER" >&2
    printf 'launch through the helper, which mutes audio and refuses a visible display:\n%s\n' "$others" >&2
    failed=1
fi

# The app opens behind a splash, which is its first window: a spec that
# takes Playwright's first window gets the splash, and fails when the
# splash closes. Specs find the app's window through the helper's
# appWindow. The token is absent from electron/ outright, comments
# included, as `_electron` is from everywhere but the helper.
first=$(grep -rlF \
    --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=dist-e2e \
    --exclude-dir=playwright-report --exclude-dir=test-results \
    'firstWindow' electron || true)
if [ -n "$first" ]; then
    printf 'arch/e2e_launch FAIL: firstWindow names the splash, not the app'\''s window;\n' >&2
    printf 'use appWindow from %s:\n%s\n' "$HELPER" "$first" >&2
    failed=1
fi

exit "$failed"
