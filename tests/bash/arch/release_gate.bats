#!/usr/bin/env bats
#
# What the release gate check holds: the filter and the gate exist,
# release-gate.yml runs them on every pull request, packages.yml runs
# the gate before it builds a release by hand, and the committed trust
# listing is one the gate can pass.
#
# Each case copies what the check reads into a scratch root, changes
# one thing, and runs the real check there through the ARCH_REPO_ROOT
# seam every check in tests/arch/ takes.

load '../helpers/loader'

setup() {
    CHECK="$REPO_ROOT/tests/arch/release_gate.sh"
    root=$(mktemp -d "$BATS_TEST_TMPDIR/repo-XXXXXX")
    mkdir -p "$root/.github/workflows" "$root/tools" "$root/backend/src/sources"
    for f in .github/workflows/release-gate.yml .github/workflows/packages.yml \
        tools/release-filter.sh tools/trust-evidence-gate.sh \
        backend/src/sources/trusts.tsv; do
        cp "$REPO_ROOT/$f" "$root/$f"
    done
}

# Rewrite workflow `$1` (a name under .github/workflows/) through the
# Python statements in `$2`, which change `doc`. What the check reads
# is the parsed structure, so the layout PyYAML writes back is beside
# the point.
rewrite() {
    python3 -I - "$root/.github/workflows/$1" "$2" <<'PY'
import sys
import yaml

path, change = sys.argv[1], sys.argv[2]
with open(path, encoding="utf-8") as f:
    doc = yaml.safe_load(f)
on = doc.get(True, doc.get("on"))
jobs = doc["jobs"]
exec(change)
with open(path, "w", encoding="utf-8") as f:
    yaml.safe_dump(doc, f, sort_keys=False)
PY
}

# The release gate job's steps, by what they run.
GATE_JOB='job = next(iter(jobs.values())); steps = job["steps"]
filt = next(s for s in steps if "release-filter" in str(s.get("run")))
gate = next(s for s in steps if "trust-evidence-gate" in str(s.get("run")))'
PACKAGES_STEP='steps = jobs["filter"]["steps"]
step = next(s for s in steps if "trust-evidence-gate" in str(s.get("run")))'

check() {
    ARCH_REPO_ROOT="$root" sh "$CHECK"
}

@test "this repository passes" {
    run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "a copy of what the check reads passes" {
    run check
    [ "$status" -eq 0 ]
}

@test "a copy written back by the rewriter passes" {
    # So the cases below fail for their change, not for the rewrite.
    rewrite release-gate.yml 'pass'
    rewrite packages.yml 'pass'
    run check
    [ "$status" -eq 0 ]
}

@test "a missing script fails" {
    for script in tools/release-filter.sh tools/trust-evidence-gate.sh; do
        mv "$root/$script" "$root/$script.away"
        run check
        mv "$root/$script.away" "$root/$script"
        [ "$status" -eq 1 ] || {
            echo "$script missing passed"
            return 1
        }
    done
}

@test "a missing release gate workflow fails" {
    rm "$root/.github/workflows/release-gate.yml"
    run check
    [ "$status" -eq 1 ]
}

@test "each way of weakening the release gate workflow fails" {
    while IFS= read -r change; do
        cp "$REPO_ROOT/.github/workflows/release-gate.yml" "$root/.github/workflows/release-gate.yml"
        rewrite release-gate.yml "$GATE_JOB
$change"
        run check
        [ "$status" -eq 1 ] || {
            echo "passed after: $change"
            return 1
        }
    done <<'EOF'
on["pull_request"] = {"paths": ["backend/**"]}
on["pull_request"] = {"types": ["opened"]}
del on["pull_request"]; on["push"] = None
doc["permissions"] = {"contents": "write"}
job["permissions"] = {"contents": "write"}
job["if"] = "github.actor != 'someone'"
job["continue-on-error"] = True
jobs["second"] = dict(job)
gate["continue-on-error"] = True
gate["run"] = gate["run"] + " || true"
gate["run"] = gate["run"].replace("trusts.tsv", "other.tsv")
gate["if"] = "steps.filter.outputs.release == 'false'"
gate["if"] = "false"
filt["if"] = "false"
filt["continue-on-error"] = True
filt["run"] = filt["run"].replace("$HEAD_SHA", "$BASE_SHA")
del filt["id"]
steps.remove(gate)
steps.remove(filt)
steps.remove(gate); steps.insert(0, gate)
filt["env"]["HEAD_SHA"] = "${{ github.event.pull_request.base.sha }}"
filt["env"]["BASE_SHA"] = "${{ github.event.pull_request.head.sha }}"
filt["env"]["PATH"] = "/nowhere"
filt["shell"] = "true {0}"
gate["shell"] = "true {0}"
gate["working-directory"] = "elsewhere"
gate["env"] = {"PATH": "/nowhere"}
doc["defaults"] = {"run": {"shell": "true {0}"}}
doc["env"] = {"PATH": "/nowhere"}
job["defaults"] = {"run": {"working-directory": "elsewhere"}}
job["env"] = {"PATH": "/nowhere"}
steps[0]["with"]["ref"] = "${{ github.event.pull_request.base.sha }}"
steps[0]["with"]["path"] = "elsewhere"
steps[0]["uses"] = "someone/checkout@v4"
steps.insert(2, {"run": "printf 'x' > backend/src/sources/trusts.tsv"})
steps.append({"run": "true"})
EOF
}

@test "each way of weakening the packages step fails" {
    while IFS= read -r change; do
        cp "$REPO_ROOT/.github/workflows/packages.yml" "$root/.github/workflows/packages.yml"
        rewrite packages.yml "$PACKAGES_STEP
$change"
        run check
        [ "$status" -eq 1 ] || {
            echo "passed after: $change"
            return 1
        }
    done <<'EOF'
steps.remove(step)
steps.remove(step); steps.insert(0, step)
step["continue-on-error"] = True
jobs["filter"]["continue-on-error"] = True
step["if"] = "github.event_name == 'workflow_dispatch'"
step["run"] = step["run"].replace('exit "$status"', "exit 0")
step["run"] = step["run"].replace("trusts.tsv", "other.tsv")
jobs["windows"]["needs"] = []
jobs["linux"]["needs"] = "catalog"
step["env"]["SHA"] = "${{ github.sha }}"
step["env"]["PATH"] = "/nowhere"
step["shell"] = "true {0}"
step["working-directory"] = "elsewhere"
jobs["filter"]["defaults"] = {"run": {"shell": "true {0}"}}
jobs["filter"]["env"] = {"PATH": "/nowhere"}
doc["defaults"] = {"run": {"shell": "true {0}"}}
doc["env"] = {"PATH": "/nowhere"}
jobs["windows"]["if"] = "always()"
jobs["linux"]["if"] = "${{ !cancelled() }}"
jobs["checksums"]["if"] = "failure() || success()"
EOF
}

@test "a listing whose trusted lines were measured more than three months apart fails" {
    # No day exists on which the gate passes it.
    printf 'a\tdub_same_as_sub\ttrusted\ts\tf\t2026-12-06\nb\tlength\ttrusted\ts\tf\t2027-03-07\n' \
        >"$root/backend/src/sources/trusts.tsv"
    run check
    [ "$status" -eq 1 ]
}

@test "a listing three months apart to the day passes" {
    printf 'a\tdub_same_as_sub\ttrusted\ts\tf\t2026-12-06\nb\tlength\ttrusted\ts\tf\t2027-03-06\n' \
        >"$root/backend/src/sources/trusts.tsv"
    run check
    [ "$status" -eq 0 ]
}

@test "a listing the gate cannot read fails" {
    while IFS= read -r listing; do
        printf '%b' "$listing" >"$root/backend/src/sources/trusts.tsv"
        run check
        [ "$status" -eq 1 ] || {
            echo "passed with: $listing"
            return 1
        }
    done <<'EOF'
a\tdub_same_as_sub\ttrusted\ts\tf\t2027-02-29\n
a\tdub_same_as_sub\tsure\ts\tf\t2026-12-06\n
a\tdub_same_as_sub\ttrusted\ts\t2026-12-06\n
EOF
    : >"$root/backend/src/sources/trusts.tsv"
    run check
    [ "$status" -eq 1 ]
    rm "$root/backend/src/sources/trusts.tsv"
    run check
    [ "$status" -eq 1 ]
}

@test "a listing with only checked lines passes" {
    printf 'a\tlength\tchecked\ts\tf\t2020-01-01\n' >"$root/backend/src/sources/trusts.tsv"
    run check
    [ "$status" -eq 0 ]
}
