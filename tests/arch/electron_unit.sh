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
# The workflow runs on every pull request: its `pull_request` trigger
# takes no `paths`, `paths-ignore`, `branches`, `branches-ignore` or
# `types`, and it sets no `defaults`. Its `filter` job has no `if` and
# no `needs`, since a skipped filter skips every job that needs it. For
# each of `ubuntu-latest` and `windows-latest`, some job of that
# workflow whose `runs-on` is exactly that runner, whose `needs` is the
# filter job alone, with no job-level `if`, `continue-on-error` or
# `defaults`, has:
#
#   - a step that calls ./.github/actions/pnpm-install, and after it
#   - a step whose `run` is exactly `pnpm test`, with
#     `working-directory: electron`, no `shell` and no
#     `continue-on-error`, and an `if` that is either absent or exactly
#     `needs.filter.outputs.relevant == 'true'` (the gate the steps of
#     those jobs carry, since they take none at job level).
#
# What this does NOT check: what `pnpm test` runs (electron/package.json
# owns that, and both platforms read the same script), whether the
# workflow's filter job sends a given pull request to these jobs (a
# change under electron/ is meant to), whether either job is a required
# check (that is the repository's ruleset, which no file here holds),
# an `env` on the workflow, the job or the step (any variable may be
# one the suite reads), or a step that defeats the run from inside its
# shell or before it (an earlier step that rewrites electron/). A green
# run says the two jobs are configured to run the suite, not that a
# given run did.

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
# YAML 1.1 reads a bare `on:` key as the boolean True.
triggers = workflow.get('on', workflow.get(True))
NARROWING = ('paths', 'paths-ignore', 'branches', 'branches-ignore', 'types')


def every_pull_request():
    if not isinstance(triggers, dict) or 'pull_request' not in triggers:
        return triggers == 'pull_request' or (isinstance(triggers, list) and 'pull_request' in triggers)
    pr = triggers['pull_request']
    return pr is None or (isinstance(pr, dict) and not any(k in pr for k in NARROWING))


def runs_suite(job):
    if 'if' in job or 'defaults' in job or job.get('continue-on-error'):
        return False
    if job.get('needs') not in ('filter', ['filter']):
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
                and cond == GATE and 'shell' not in step
                and not step.get('continue-on-error')):
            return True
    return False


bad = []
if not every_pull_request():
    bad.append('e2e.yml: the workflow does not run on every pull request')
flt = jobs.get('filter')
if not isinstance(flt, dict) or 'if' in flt or 'needs' in flt:
    bad.append('e2e.yml: the filter job is missing or can be skipped (an `if` or a `needs`), which skips every job that needs it')
if 'defaults' in workflow:
    bad.append('e2e.yml: the workflow sets `defaults`, which can change the shell the suite runs in')
for runner in ('ubuntu-latest', 'windows-latest'):
    if not any(runs_suite(j) for j in jobs.values() if j.get('runs-on') == runner):
        bad.append(f'e2e.yml: no {runner} job installs the workspace and then runs `pnpm test` in electron/ under no condition beyond the filter')
for b in bad:
    print(b, file=sys.stderr)
sys.exit(1 if bad else 0)
PY
    printf 'arch/electron_unit FAIL: the Electron helper tests do not run on both platforms (see above)\n' >&2
    exit 1
fi
