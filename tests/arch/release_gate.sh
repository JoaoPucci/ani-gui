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
#      its permissions are `contents: read` and no job widens them;
#      neither the workflow nor its one job sets `defaults` or `env`;
#      the job runs on `ubuntu-latest` with no `container` or
#      `services`, has no `if` and no `continue-on-error`, and exactly
#      three steps: `actions/checkout` with `with` exactly
#      `fetch-depth: 0`; the filter, whose `run` and `env` are exactly
#      the ones below, with an `id`; the gate, whose `run` is exactly
#      the one below and whose `if` is exactly
#      `steps.<that id>.outputs.release == 'true'`. No step carries a
#      key beyond those (so no `shell`, `working-directory`,
#      `continue-on-error`, or `if` on the filter).
#   3. `.github/workflows/packages.yml`, read the same way: neither the
#      workflow nor its `filter` job sets `defaults` or `env`; that job
#      runs on `ubuntu-latest` with no `container` or `services` and
#      has no `continue-on-error`; before the step below, no step uses
#      an action other than `actions/checkout` or names `GITHUB_PATH` or
#      `GITHUB_ENV` in its `run`; and after the step whose `id` is
#      `shape` a step whose `run` and `env` are exactly the ones below,
#      whose `if` is exactly
#      `github.event_name == 'workflow_dispatch' && steps.shape.outputs.shape == 'release'`,
#      and which carries no other key; every other job of the workflow
#      names `filter` in its `needs`, and none but the `gate`
#      aggregator, which builds nothing, calls `always()`,
#      `cancelled()` or `failure()` in its `if`, so a refusal there
#      stops every build.
#   4. The gate passes the committed listing on the day its newest
#      trusted line was measured. That day is the most any release can
#      ask of the listing as it stands, so a listing that fails here,
#      through its format, a date that is no day, or trusted lines
#      measured more than three months apart, could not pass the gate
#      on any day at all. It runs the gate, so it does not depend on
#      the calendar.
#
# The steps' commands and environments are compared whole, as text,
# and the keys around them that change what a command does are
# refused, so an `|| true`, a different file, a different day, another
# shell, another directory or another machine cannot be brought in
# without changing this check in the same diff. Those are constraints
# on parsed values, not a reading of what the shell would do with them.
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
#     files from. packages.yml is the one this repository uses;
#   - a Packages run started from a branch whose packages.yml lacks the
#     step. A run started by hand uses the workflow of the branch it is
#     started from, whatever commit it builds, and starting one needs
#     no review of that branch. This check holds the workflow on the
#     branch it runs on;
#   - what the filter job's steps before the gate's do, beyond the
#     constraint above. The gate reads the built commit through
#     `git show`, so the working tree does not reach it, but a step
#     before it that rewrote what git holds, or changed the gate's
#     environment by another route, would not be seen. That includes
#     the two files named, reached by a name not written out (built
#     from parts, or in a script the step runs). Neither would the
#     runner image itself;
#   - a job condition spelled without the three calls named above.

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
FILTER_ENV = {
    'EVENT': '${{ github.event_name }}',
    'BASE_SHA': '${{ github.event.pull_request.base.sha }}',
    'HEAD_SHA': '${{ github.event.pull_request.head.sha }}',
}
PACKAGES_ENV = {'SHA': '${{ steps.resolve.outputs.sha }}'}
# What a job's `if` may not call: each runs the job past a failed or
# cancelled job it needs.
PAST_A_REFUSAL = ('always()', 'cancelled()', 'failure()')
GATE_RUN = "sh tools/trust-evidence-gate.sh backend/src/sources/trusts.tsv \"$(date -u -d '+9 hours' +%F)\""
PACKAGES_IF = "github.event_name == 'workflow_dispatch' && steps.shape.outputs.shape == 'release'"
PACKAGES_RUN = """\
set -euo pipefail
dir=$(mktemp -d "$RUNNER_TEMP/trust-evidence-XXXXXX")
status=0
if git cat-file -e "$SHA:tools/trust-evidence-gate.sh" 2>/dev/null; then
  git show "$SHA:tools/trust-evidence-gate.sh" > "$dir/gate.sh"
  if git cat-file -e "$SHA:backend/src/sources/trusts.tsv" 2>/dev/null; then
    git show "$SHA:backend/src/sources/trusts.tsv" > "$dir/trusts.tsv"
    sh "$dir/gate.sh" "$dir/trusts.tsv" "$(date -u -d '+9 hours' +%F)" > "$dir/said" 2>&1 || status=$?
  else
    echo "$SHA has the gate and no trust listing for it to read" > "$dir/said"
    status=1
  fi
elif git cat-file -e "$SHA:backend/src/sources/trusts.tsv" 2>/dev/null; then
  echo "$SHA has a trust listing and no gate to read it with" > "$dir/said"
  status=1
else
  echo "Not checked: $SHA predates the gate." > "$dir/said"
fi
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


def only_keys(path, what, node, allowed):
    extra = sorted(str(k) for k in node if k not in allowed)
    if extra:
        problems.append(f'{path}: {what} carries {", ".join(extra)}, which can change what its command does')


def no_surroundings(path, what, node):
    # Defaults and env change what every command below them runs with.
    for key in ('defaults', 'env'):
        if key in node:
            problems.append(f'{path}: {what} sets {key}, which can change what the held commands do')


def hosted(path, what, job):
    # The machine decides which sh, date, awk and python3 the held
    # commands run: GitHub's runner image, no container, no services.
    if job.get('runs-on') != 'ubuntu-latest':
        problems.append(f'{path}: {what} does not run on ubuntu-latest')
    for key in ('container', 'services'):
        if key in job:
            problems.append(f'{path}: {what} sets {key}, which decides what the held commands run with')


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
    no_surroundings(path, 'the workflow', doc)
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
            no_surroundings(path, f'job {job_id}', job)
            hosted(path, f'job {job_id}', job)
            steps = steps_of(path, job_id, job)
            # Exactly three steps: the checkout, the filter, the gate.
            # A step between them could change the listing the gate
            # reads; one after them could not change the verdict, and
            # is refused all the same, so the job's steps are these.
            if len(steps) != 3:
                problems.append(f'{path}: job {job_id} has {len(steps)} steps, not the checkout, the filter and the gate')
            else:
                checkout, filter_step, gate = steps
                only_keys(path, 'the checkout step', checkout, {'name', 'uses', 'with'})
                uses = checkout.get('uses')
                if not isinstance(uses, str) or not uses.startswith('actions/checkout@'):
                    problems.append(f'{path}: the first step is not actions/checkout')
                if checkout.get('with') != {'fetch-depth': 0}:
                    problems.append(f'{path}: the checkout step\'s with is not exactly fetch-depth: 0, so it may check out something other than what would land')
                if text(filter_step.get('run')) != FILTER_RUN:
                    problems.append(f'{path}: the second step does not run exactly: {FILTER_RUN}')
                only_keys(path, 'the filter step', filter_step, {'name', 'id', 'env', 'run'})
                if filter_step.get('env') != FILTER_ENV:
                    problems.append(f'{path}: the filter step\'s env is not exactly {FILTER_ENV}')
                step_id = filter_step.get('id')
                if not isinstance(step_id, str) or not step_id:
                    problems.append(f'{path}: the filter step has no id, so the gate cannot read its answer')
                if text(gate.get('run')) != GATE_RUN:
                    problems.append(f'{path}: the third step does not run exactly: {GATE_RUN}')
                only_keys(path, 'the gate step', gate, {'name', 'if', 'run'})
                want = f"steps.{step_id}.outputs.release == 'true'"
                if text(gate.get('if')) != want:
                    problems.append(f'{path}: the gate step\'s if is not exactly: {want}')

# packages.yml
path = '.github/workflows/packages.yml'
doc = load(path)
if doc is not None:
    no_surroundings(path, 'the workflow', doc)
    jobs = doc.get('jobs')
    if not isinstance(jobs, dict) or not isinstance(jobs.get('filter'), dict):
        problems.append(f'{path}: no filter job')
    else:
        job = jobs['filter']
        if tolerates(job):
            problems.append(f'{path}: the filter job tolerates a failure')
        no_surroundings(path, 'the filter job', job)
        hosted(path, 'the filter job', job)
        steps = steps_of(path, 'filter', job)
        shape = [i for i, s in enumerate(steps) if s.get('id') == 'shape']
        if len(shape) != 1:
            problems.append(f'{path}: the filter job has no single step with id shape')
        else:
            at = [i for i, s in enumerate(steps) if i > shape[0] and text(s.get('run')) == PACKAGES_RUN.strip()]
            gates = [steps[i] for i in at]
            # The steps before it reach the gate step's environment
            # through GITHUB_PATH and GITHUB_ENV, or through an action
            # that sets either. Before it, only the checkout may be an
            # action, and no command may name either file.
            for before in steps[:at[0]] if len(at) == 1 else []:
                uses = before.get('uses')
                if uses is not None and not (isinstance(uses, str) and uses.startswith('actions/checkout@')):
                    problems.append(f'{path}: a step before the trust evidence step uses {uses}, which may change what the gate runs with')
                run = str(before.get('run', ''))
                for name in ('GITHUB_PATH', 'GITHUB_ENV'):
                    if name in run:
                        problems.append(f'{path}: a step before the trust evidence step names {name}, which may change what the gate runs with')
            if len(gates) != 1:
                problems.append(f'{path}: no single step after the shape step runs exactly the trust evidence script this check holds')
            else:
                if text(gates[0].get('if')) != PACKAGES_IF:
                    problems.append(f'{path}: the trust evidence step\'s if is not exactly: {PACKAGES_IF}')
                only_keys(path, 'the trust evidence step', gates[0], {'name', 'if', 'env', 'run'})
                if gates[0].get('env') != PACKAGES_ENV:
                    problems.append(f'{path}: the trust evidence step\'s env is not exactly {PACKAGES_ENV}')
        for job_id, other in jobs.items():
            if job_id == 'filter':
                continue
            needs = other.get('needs') if isinstance(other, dict) else None
            needs = [needs] if isinstance(needs, str) else needs
            if not isinstance(needs, list) or 'filter' not in needs:
                problems.append(f'{path}: job {job_id} does not need filter, so it would run past a refusal')
            # The aggregator runs always() by design, to report that
            # the filter job failed; it builds nothing.
            if job_id == 'gate':
                continue
            condition = str(other.get('if', '')) if isinstance(other, dict) else ''
            for call in PAST_A_REFUSAL:
                if call in condition:
                    problems.append(f'{path}: job {job_id}\'s if calls {call}, so it would run past a refusal')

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
    # Only a day the calendar has is taken: an impossible one is left
    # for the gate to name as a line.
    newest=$(awk -F '\t' '
        function days_in(y, m) {
            if (m == 2) return ((y % 4 == 0 && y % 100 != 0) || y % 400 == 0) ? 29 : 28
            if (m == 4 || m == 6 || m == 9 || m == 11) return 30
            return 31
        }
        NF == 6 && $3 == "trusted" && $6 ~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]$/ {
            m = substr($6, 6, 2) + 0
            d = substr($6, 9, 2) + 0
            if (m >= 1 && m <= 12 && d >= 1 && d <= days_in(substr($6, 1, 4) + 0, m) && $6 > newest)
                newest = $6
        }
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
