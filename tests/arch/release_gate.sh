#!/bin/sh
# Architectural invariant: a release is checked for stale trust
# evidence, on its pull request and where its files are built.
#
# A `trusted` line of `backend/src/sources/trusts.tsv` is a check the
# app skips on a source's files because a measurement said it could.
# `tools/trust-evidence-gate.sh` refuses a release once such a
# measurement is more than three calendar months old. It cannot be a
# check in this directory: run-all.sh runs every check here on every
# pull request, and a date check would turn ordinary work red on a
# calendar day. So it runs in two places, and this holds that both are
# there:
#
#   1. `tools/release-filter.sh` and `tools/trust-evidence-gate.sh`
#      exist.
#   2. `.github/workflows/release-gate.yml`, read with PyYAML: the
#      workflow is triggered by `pull_request` with no filter of any
#      kind, so it reports on every pull request and can be required;
#      its permissions are `contents: read` and no job widens them; it
#      has one job, with no `if` and no `continue-on-error`; that job
#      has a step whose `run` is exactly the filter's call below, with
#      an `id` and no `if`, and after it a step whose `run` is exactly
#      the gate's call below and whose `if` is exactly
#      `steps.<that id>.outputs.release == 'true'`; neither step
#      tolerates a failure.
#   3. `.github/workflows/packages.yml`, read the same way: its
#      `filter` job, with no `continue-on-error`, has after the step
#      whose `id` is `shape` a step whose `run` is exactly the script
#      below, whose `if` is exactly
#      `github.event_name == 'workflow_dispatch' && steps.shape.outputs.shape == 'release'`,
#      and which does not tolerate a failure; every other job of the
#      workflow names `filter` in its `needs`, so a refusal there stops
#      every build.
#   4. The gate passes the committed listing on the day its newest
#      trusted line was measured. That day is the most any release can
#      ask of the listing as it stands, so a listing that fails here,
#      through its format, a date that is no day, or trusted lines
#      measured more than three months apart, could not pass the gate
#      on any day at all. It runs the gate, so it does not depend on
#      the calendar.
#
# The steps' commands are compared whole, as text, so an `|| true`, a
# different file or a different day cannot be added to one without
# changing this check in the same diff. That is a constraint on a
# parsed value, not a reading of what the shell would do with it.
#
# Deliberately not covered, and said so:
#   - whether GitHub runs the workflows as PyYAML reads them, or at
#     all: a workflow disabled in the repository's settings, or a
#     runner image without GNU `date`, is not seen;
#   - whether the release gate is a required check. That is the
#     repository's ruleset, which no file here holds;
#   - what the scripts do. Their bats suites hold that
#     (`tests/bash/arch/release_filter.bats`,
#     `tests/bash/arch/trust_evidence_gate.bats`);
#   - a release built on a host. docs/development.md and AGENTS.md §13
#     ask for the gate to be run by hand there, and nothing makes it;
#   - other workflows that build packages a release could take its
#     files from. packages.yml is the one this repository uses.

set -eu

REPO_ROOT="${ARCH_REPO_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$REPO_ROOT"

FILTER=tools/release-filter.sh
GATE=tools/trust-evidence-gate.sh
LISTING=backend/src/sources/trusts.tsv

failed=0
fail() {
    printf 'arch/release_gate FAIL: %s\n' "$1" >&2
    failed=1
}

# --- 1. the scripts ------------------------------------------------

for script in "$FILTER" "$GATE"; do
    [ -f "$script" ] || fail "$script is missing: the release gate's workflows run it"
done

# --- 2 and 3. the workflows ----------------------------------------

py=''
for candidate in python3 /usr/bin/python3; do
    if "$candidate" -I -c 'import yaml' 2>/dev/null; then
        py=$candidate
        break
    fi
done
if [ -z "$py" ]; then
    fail 'no python3 with PyYAML to read the workflows (install python3-yaml)'
elif ! "$py" -I - <<'PY'; then
import sys
import yaml

FILTER_RUN = 'sh tools/release-filter.sh "$EVENT" "$BASE_SHA" "$HEAD_SHA" >> "$GITHUB_OUTPUT"'
GATE_RUN = "sh tools/trust-evidence-gate.sh backend/src/sources/trusts.tsv \"$(date -u -d '+9 hours' +%F)\""
PACKAGES_IF = "github.event_name == 'workflow_dispatch' && steps.shape.outputs.shape == 'release'"
PACKAGES_RUN = """\
set -euo pipefail
if ! git cat-file -e "$SHA:tools/trust-evidence-gate.sh" 2>/dev/null; then
  printf '### Trust evidence\\n\\nNot checked: %s predates the gate.\\n\\n' "$SHA" >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi
dir=$(mktemp -d "$RUNNER_TEMP/trust-evidence-XXXXXX")
git show "$SHA:tools/trust-evidence-gate.sh" > "$dir/gate.sh"
git show "$SHA:backend/src/sources/trusts.tsv" > "$dir/trusts.tsv"
status=0
sh "$dir/gate.sh" "$dir/trusts.tsv" "$(date -u -d '+9 hours' +%F)" > "$dir/said" 2>&1 || status=$?
cat "$dir/said"
{
  printf '### Trust evidence\\n\\n```\\n'
  cat "$dir/said"
  printf '```\\n\\n'
} >> "$GITHUB_STEP_SUMMARY"
exit "$status"
"""

problems = []


def load(path):
    try:
        with open(path, encoding='utf-8') as f:
            doc = yaml.safe_load(f)
    except (OSError, yaml.YAMLError) as error:
        problems.append(f'{path} cannot be read: {error}')
        return None
    if not isinstance(doc, dict):
        problems.append(f'{path} is not a workflow')
        return None
    return doc


def tolerates(node):
    return node.get('continue-on-error') not in (None, False)


def steps_of(path, job_id, job):
    steps = job.get('steps')
    if not isinstance(steps, list) or not all(isinstance(s, dict) for s in steps):
        problems.append(f'{path}: job {job_id} has no list of steps')
        return []
    return steps


def text(value):
    return value.strip() if isinstance(value, str) else None


# release-gate.yml
path = '.github/workflows/release-gate.yml'
doc = load(path)
if doc is not None:
    # PyYAML reads a bare `on` key as boolean True.
    on = doc.get(True, doc.get('on'))
    if not isinstance(on, dict) or 'pull_request' not in on:
        problems.append(f'{path}: not triggered by pull_request')
    elif on['pull_request'] is not None:
        problems.append(f'{path}: pull_request carries a filter, so some pull requests would get no report')
    if doc.get('permissions') != {'contents': 'read'}:
        problems.append(f'{path}: permissions are not exactly contents: read')
    jobs = doc.get('jobs')
    if not isinstance(jobs, dict) or len(jobs) != 1:
        problems.append(f'{path}: not exactly one job')
    else:
        (job_id, job), = jobs.items()
        if not isinstance(job, dict):
            problems.append(f'{path}: job {job_id} is not a job')
        else:
            if 'if' in job:
                problems.append(f'{path}: job {job_id} is conditional, so it would not always report')
            if tolerates(job):
                problems.append(f'{path}: job {job_id} tolerates a failure')
            if 'permissions' in job:
                problems.append(f'{path}: job {job_id} sets permissions of its own')
            steps = steps_of(path, job_id, job)
            at = [i for i, s in enumerate(steps) if text(s.get('run')) == FILTER_RUN]
            if len(at) != 1:
                problems.append(f'{path}: no single step runs exactly: {FILTER_RUN}')
            else:
                filter_step = steps[at[0]]
                step_id = filter_step.get('id')
                if not isinstance(step_id, str) or not step_id:
                    problems.append(f'{path}: the filter step has no id, so the gate cannot read its answer')
                if 'if' in filter_step or tolerates(filter_step):
                    problems.append(f'{path}: the filter step is conditional or tolerates a failure')
                gates = [s for s in steps[at[0] + 1:] if text(s.get('run')) == GATE_RUN]
                if len(gates) != 1:
                    problems.append(f'{path}: no single step after the filter runs exactly: {GATE_RUN}')
                else:
                    want = f"steps.{step_id}.outputs.release == 'true'"
                    if text(gates[0].get('if')) != want:
                        problems.append(f'{path}: the gate step\'s if is not exactly: {want}')
                    if tolerates(gates[0]):
                        problems.append(f'{path}: the gate step tolerates a failure')

# packages.yml
path = '.github/workflows/packages.yml'
doc = load(path)
if doc is not None:
    jobs = doc.get('jobs')
    if not isinstance(jobs, dict) or not isinstance(jobs.get('filter'), dict):
        problems.append(f'{path}: no filter job')
    else:
        job = jobs['filter']
        if tolerates(job):
            problems.append(f'{path}: the filter job tolerates a failure')
        steps = steps_of(path, 'filter', job)
        shape = [i for i, s in enumerate(steps) if s.get('id') == 'shape']
        if len(shape) != 1:
            problems.append(f'{path}: the filter job has no single step with id shape')
        else:
            gates = [s for s in steps[shape[0] + 1:] if text(s.get('run')) == PACKAGES_RUN.strip()]
            if len(gates) != 1:
                problems.append(f'{path}: no single step after the shape step runs exactly the trust evidence script this check holds')
            else:
                if text(gates[0].get('if')) != PACKAGES_IF:
                    problems.append(f'{path}: the trust evidence step\'s if is not exactly: {PACKAGES_IF}')
                if tolerates(gates[0]):
                    problems.append(f'{path}: the trust evidence step tolerates a failure')
        for job_id, other in jobs.items():
            if job_id == 'filter':
                continue
            needs = other.get('needs') if isinstance(other, dict) else None
            needs = [needs] if isinstance(needs, str) else needs
            if not isinstance(needs, list) or 'filter' not in needs:
                problems.append(f'{path}: job {job_id} does not need filter, so it would run past a refusal')

for problem in problems:
    print(problem, file=sys.stderr)
sys.exit(1 if problems else 0)
PY
    fail 'the release gate is not wired into the workflows as this check holds (see above)'
fi

# --- 4. the committed listing can pass -----------------------------

if [ -f "$GATE" ] && [ -f "$LISTING" ]; then
    # The listing's format is declared, so splitting it on tabs is
    # reading it. With no trusted line any day does: 1970-01-01.
    newest=$(awk -F '\t' '
        NF == 6 && $3 == "trusted" && $6 ~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]$/ && $6 > newest { newest = $6 }
        END { print (newest == "" ? "1970-01-01" : newest) }
    ' "$LISTING")
    if ! said=$(sh "$GATE" "$LISTING" "$newest" 2>&1); then
        fail "the gate refuses $LISTING on $newest, the day its newest trusted line was measured, so no release could pass it:"
        printf '%s\n' "$said" | sed 's/^/  /' >&2
    fi
elif [ ! -f "$LISTING" ]; then
    fail "$LISTING is missing: the gate reads it"
fi

if [ "$failed" -ne 0 ]; then
    exit 1
fi
printf 'arch/release_gate: ok\n'
exit 0
