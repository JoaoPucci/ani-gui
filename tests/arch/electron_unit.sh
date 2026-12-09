#!/bin/sh

# Architectural invariant: the Electron helper tests run on both
# packaged platforms.
#
# The main process's node:test suite (`pnpm test` in electron/, over
# electron/lib/*.test.cjs) holds code that branches on the platform it
# runs on, and a test executed only on Linux executes none of the
# Windows branches under Windows' own path module, file system and
# process model. For a long time it ran on Linux alone (AGENTS.md §15:
# an invariant that guards one platform guards both).
#
# Read from .github/workflows/e2e.yml through PyYAML, a real parser.
# For each of `ubuntu-latest` and `windows-latest`, some job of that
# workflow whose `runs-on` is exactly that runner, with no job-level
# `if` and no `continue-on-error`, has:
#
#   - a step that calls ./.github/actions/pnpm-install, and after it
#   - a step whose `run` is exactly `pnpm test`, with
#     `working-directory: electron`, no `continue-on-error`, and an
#     `if` that is either absent or exactly
#     `needs.filter.outputs.relevant == 'true'` (the gate every step
#     of that workflow shares).
#
# What this does NOT check: what `pnpm test` runs (electron/package.json
# owns that, and both platforms read the same script), whether the
# workflow's filter job sends a given pull request to these jobs (a
# change under electron/ is meant to), whether either job is a required
# check (that is the repository's ruleset, which no file here holds),
# or a step that defeats the run from inside its shell. A green run
# says the two jobs are configured to run the suite, not that a given
# run did.

set -eu

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$REPO_ROOT"

py=''
for candidate in python3 /usr/bin/python3; do
    if "$candidate" -I -c 'import yaml' 2>/dev/null; then
        py=$candidate
        break
    fi
done
if [ -z "$py" ]; then
    printf 'arch/electron_unit FAIL: no python3 with PyYAML to read the workflow (install python3-yaml)\n' >&2
    exit 1
fi

if ! "$py" -I - .github/workflows/e2e.yml <<'PY'; then
import sys
import yaml

GATE = "needs.filter.outputs.relevant == 'true'"
INSTALL = './.github/actions/pnpm-install'

with open(sys.argv[1], encoding='utf-8') as f:
    workflow = yaml.safe_load(f) or {}
jobs = workflow.get('jobs') or {}


def runs_suite(job):
    if 'if' in job or job.get('continue-on-error'):
        return False
    installed = False
    for step in job.get('steps') or []:
        if step.get('uses') == INSTALL:
            installed = True
            continue
        run = step.get('run')
        if not isinstance(run, str) or run.strip() != 'pnpm test':
            continue
        cond = str(step.get('if', GATE)).strip()
        if (installed and step.get('working-directory') == 'electron'
                and cond == GATE and not step.get('continue-on-error')):
            return True
    return False


bad = []
for runner in ('ubuntu-latest', 'windows-latest'):
    if not any(runs_suite(j) for j in jobs.values() if j.get('runs-on') == runner):
        bad.append(f'e2e.yml: no {runner} job installs the workspace and then runs `pnpm test` in electron/ unconditionally')
for b in bad:
    print(b, file=sys.stderr)
sys.exit(1 if bad else 0)
PY
    printf 'arch/electron_unit FAIL: the Electron helper tests do not run on both platforms (see above)\n' >&2
    exit 1
fi
