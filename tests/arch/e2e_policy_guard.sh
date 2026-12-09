#!/bin/sh
# Architectural invariant: every e2e spec takes `test` and `expect`
# from the content security policy guard, electron/e2e/policy-guard.ts.
#
# The renderer runs under a policy, and a violation is silent to the
# user: a poster that never loads, a stream that never attaches. The
# guard fails a test on any violation it did not declare, on any error
# the renderer did not catch, and on any stale Svelte read
# (`derived_inert`), but only a test declared through the guard's own
# `test`: a spec that takes `test` from '@playwright/test' still
# launches guarded (the shared launch helper listens on every app it
# starts) and is never failed for what the guard heard. A spec added
# that way passes green with its violations, uncaught errors and stale
# reads unread.
#
# A syntactic constraint, not interpretation: each *.spec.ts under
# electron/e2e/, at any depth (the flags specs live in
# electron/e2e/flags/), carries an import from the guard by a relative
# path ('./policy-guard', '../policy-guard'). Whether that import names
# `test` is not read; a spec that imported only a type from the guard,
# and `test` from Playwright, would pass this check. None does; this
# check would not notice one. Specs outside electron/e2e/ are not
# scanned.
#
# The same guard's `test` fails a test that never hands an app it
# launched to stopApp (stopsItsApps). Its check, stopUnstoppedLaunches,
# forgets every launch it is handed, so a spec that called it and
# dropped the answer would pass any app it left behind. A second
# syntactic constraint: the name appears under electron/ in the guard
# and in the guard's own spec, stop-app-guard.spec.ts, and nowhere else,
# comments included. Not scanned: node_modules and the build and report
# trees (dist, dist-e2e, playwright-report, test-results, where a failed
# run's report quotes the guard). Not seen: the check handed on under
# another name from inside the guard itself.

set -eu

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$REPO_ROOT"

GUARD='electron/e2e/policy-guard.ts'
failed=0

if [ ! -f "$GUARD" ]; then
    printf 'arch/e2e_policy_guard FAIL: the policy guard %s does not exist\n' "$GUARD" >&2
    exit 1
fi

found=0
specs=$(find electron/e2e -name node_modules -prune -o -type f -name '*.spec.ts' -print | LC_ALL=C sort)
for spec in $specs; do
    found=1
    if ! grep -qE "from ['\"](\./|(\.\./)+)policy-guard['\"]" "$spec"; then
        printf 'arch/e2e_policy_guard FAIL: %s does not import from the policy guard;\n' "$spec" >&2
        printf 'take test and expect from %s, so a policy violation fails the test\n' "$GUARD" >&2
        failed=1
    fi
done

others=$(grep -rlF \
    --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=dist-e2e \
    --exclude-dir=playwright-report --exclude-dir=test-results \
    'stopUnstoppedLaunches' electron |
    grep -vxF -e "$GUARD" -e 'electron/e2e/stop-app-guard.spec.ts' || true)
if [ -n "$others" ]; then
    printf 'arch/e2e_policy_guard FAIL: the stop guard'\''s check is named outside %s and its spec;\n' "$GUARD" >&2
    printf 'a spec stops its apps through stopApp, and the guard checks after every test:\n%s\n' "$others" >&2
    failed=1
fi

if [ "$found" = 0 ]; then
    printf 'arch/e2e_policy_guard FAIL: no spec under electron/e2e/ to check\n' >&2
    failed=1
fi

exit "$failed"
