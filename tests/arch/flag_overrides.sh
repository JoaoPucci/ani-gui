#!/bin/sh
# Architectural invariant: no release's backend carries the Debug
# page's flag overrides, and a build from a branch does not lose them.
#
# The overrides (backend/src/flags/overrides.rs) are a cargo feature,
# `flag-overrides`, in the backend's `default` features, so a debug
# build (`pnpm dev`), `cargo test` and the e2e package have them with
# no flag of their own. A release must be built without it: a released
# app may switch a flag through the signed file alone. What this check
# holds, each with a real parser (Python's TOML, JSON and YAML
# readers, and its shell lexer for the words of a script):
#
#   - backend/Cargo.toml declares the feature and its `default` is
#     exactly `["flag-overrides"]`, so a build that names no features
#     carries it and --no-default-features leaves out nothing else;
#   - every script in electron/package.json or the root package.json
#     that runs `cargo build` is one of five, each with its own rule:
#     the release builds (`build:backend`, `build:backend:linux`) pass
#     --no-default-features; the branch builds (`build:backend:branch`,
#     `build:backend:linux:branch`) and the e2e build
#     (`build:backend:e2e`) do not. The release and branch builds pass
#     `--target-dir target`, the directory electron-builder packages
#     from, so a CARGO_TARGET_DIR in the environment cannot send the
#     build elsewhere and leave an older binary, with or without the
#     overrides, to be packaged. A sixth script that builds the backend
#     is refused until it is given a rule here;
#   - following the scripts each script runs (`pnpm run <name>`, or a
#     script's name straight after `pnpm`, `npm` or `yarn`, read as
#     words), no release packaging script (`package`,
#     `package:release`, `package:win`, `dist`, `dist:release`,
#     `dist:win`) reaches a branch build, `package:branch` reaches the
#     Linux branch build and no release build (a release build after
#     it would rebuild the binary it packages without the feature), and
#     `package:win:branch` likewise for Windows;
#   - in packages.yml, the filter job publishes a `shape` output from a
#     step that runs tools/package-shape.sh (which
#     tests/bash/arch/package_shape.bats runs); the Linux job runs
#     `pnpm run package:release` only under
#     `needs.filter.outputs.shape == 'release'` and `pnpm run
#     package:branch` only under `== 'branch'`, the Windows job the same
#     with `package:win` and `package:win:branch`, no other step there
#     calls a script of electron/package.json whose name begins with
#     `package`, `build` or `dist` (a word after `run`, or a script's
#     name right after `pnpm`, `npm` or `yarn`, anywhere in the step's
#     `run`, read as shell words), and each job has a later step that is given
#     the shape and names its backend binary and the marker
#     `/api/flags/overrides`;
#   - in e2e.yml, the release-shaped Linux job (`pnpm run dist`), the
#     release-shaped Windows job (`pnpm run build:backend`) and the e2e
#     job (`pnpm run package:e2e`) each have a later step naming the
#     binary that build makes and the marker.
#
# What those later steps do with the marker — that a release shape's
# binary must not hold it and a branch shape's must — is theirs; this
# holds that they are there and point at the right binaries. It does not
# see a build of the backend other than through these scripts (a
# workflow or a person running cargo directly, RUSTFLAGS, a
# .cargo/config.toml), a script that builds through a helper file it
# calls, a step's or a job's `continue-on-error`, or whether the
# workflows' triggers run these jobs at all. A release built on a host
# with `pnpm run package:release` or `pnpm run package:win` gets the
# release scripts; one built with the branch scripts carries the
# overrides, and nothing here can tell.

set -eu

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$REPO_ROOT"

failed=0

if ! python3 -I - backend/Cargo.toml <<'PY'; then
import sys, tomllib
with open(sys.argv[1], 'rb') as f:
    features = tomllib.load(f).get('features', {})
if 'flag-overrides' not in features:
    sys.exit('backend/Cargo.toml declares no flag-overrides feature')
if features.get('default') != ['flag-overrides']:
    sys.exit('backend/Cargo.toml: default features are not exactly ["flag-overrides"]')
PY
    printf 'arch/flag_overrides FAIL: backend/Cargo.toml (see above)\n' >&2
    failed=1
fi

if ! python3 -I - package.json electron/package.json <<'PY'; then
import json, shlex, sys

RELEASE_BUILDS = {'build:backend', 'build:backend:linux'}
BRANCH_BUILDS = {'build:backend:branch', 'build:backend:linux:branch'}
E2E_BUILDS = {'build:backend:e2e'}
RELEASE_PACKAGES = ['package', 'package:release', 'package:win', 'dist', 'dist:release', 'dist:win']
# Each branch packaging script and the branch build it must reach.
BRANCH_PACKAGES = {
    'package:branch': 'build:backend:linux:branch',
    'package:win:branch': 'build:backend:branch',
}


def words_of(cmd):
    lex = shlex.shlex(cmd, posix=True, punctuation_chars=True)
    lex.whitespace_split = True
    return list(lex)


def runs(words, scripts):
    # `pnpm run <name>`, and `pnpm <name>` (npm and yarn alike), which
    # pnpm reads as the script of that name.
    called = set()
    for i, w in enumerate(words[:-1]):
        nxt = words[i + 1]
        if w == 'run' and i > 0:
            called.add(nxt)
        elif w in ('pnpm', 'npm', 'yarn') and nxt in scripts:
            called.add(nxt)
    return called


bad = []
for path in sys.argv[1:]:
    electron = path.endswith('electron/package.json')
    with open(path, encoding='utf-8') as f:
        scripts = json.load(f).get('scripts', {})
    for name, cmd in scripts.items():
        if 'cargo build' not in cmd:
            continue
        words = words_of(cmd)
        no_default = '--no-default-features' in words
        if electron and name in RELEASE_BUILDS | BRANCH_BUILDS:
            at = words.index('--target-dir') + 1 if '--target-dir' in words else None
            if at is None or at >= len(words) or words[at] != 'target':
                bad.append(f'{path} "{name}": does not build into --target-dir target, the directory electron-builder packages from')
        if electron and name in RELEASE_BUILDS:
            if not no_default:
                bad.append(f'{path} "{name}": a release build without --no-default-features')
        elif electron and name in BRANCH_BUILDS | E2E_BUILDS:
            if no_default:
                bad.append(f'{path} "{name}": passes --no-default-features, so it loses the overrides')
        else:
            bad.append(f'{path} "{name}": builds the backend, and this check has no rule for it')
    if not electron:
        continue
    for name in sorted(RELEASE_BUILDS | BRANCH_BUILDS | E2E_BUILDS):
        if name not in scripts:
            bad.append(f'{path}: no "{name}"')

    def reach(start):
        seen, todo = set(), [start]
        while todo:
            s = todo.pop()
            if s in seen or s not in scripts:
                continue
            seen.add(s)
            todo.extend(runs(words_of(scripts[s]), scripts))
        return seen

    for name in RELEASE_PACKAGES:
        if name not in scripts:
            bad.append(f'{path}: no "{name}"')
            continue
        for b in sorted(reach(name) & BRANCH_BUILDS):
            bad.append(f'{path} "{name}": a release script reaches the branch build {b}')
    for name, want in BRANCH_PACKAGES.items():
        if name not in scripts:
            bad.append(f'{path}: no "{name}"')
            continue
        got = reach(name)
        if want not in got:
            bad.append(f'{path} "{name}": does not reach {want}')
        for b in sorted(got & RELEASE_BUILDS):
            bad.append(f'{path} "{name}": reaches the release build {b}, which drops the overrides')
for b in bad:
    print(b, file=sys.stderr)
sys.exit(1 if bad else 0)
PY
    printf 'arch/flag_overrides FAIL: the packaging scripts (see above)\n' >&2
    failed=1
fi

py=''
for candidate in python3 /usr/bin/python3; do
    if "$candidate" -I -c 'import yaml' 2>/dev/null; then
        py=$candidate
        break
    fi
done
if [ -z "$py" ]; then
    printf 'arch/flag_overrides FAIL: no python3 with PyYAML to read the workflows (install python3-yaml)\n' >&2
    failed=1
elif ! "$py" -I - <<'PY'; then
import sys
import yaml

import json
import shlex

MARKER = '/api/flags/overrides'
with open('electron/package.json', encoding='utf-8') as f:
    SCRIPTS = json.load(f).get('scripts', {})


def words_of(cmd):
    lex = shlex.shlex(cmd, posix=True, punctuation_chars=True)
    lex.whitespace_split = True
    try:
        return list(lex)
    except ValueError:
        return cmd.split()


def runs(words, scripts):
    called = set()
    for i, w in enumerate(words[:-1]):
        nxt = words[i + 1]
        if (w == 'run' and i > 0) or (w in ('pnpm', 'npm', 'yarn') and nxt in scripts):
            called.add(nxt)
    return called


SHAPE_IS = "needs.filter.outputs.shape == '{}'"


def load(path):
    with open(path, encoding='utf-8') as f:
        return yaml.safe_load(f) or {}


def run_of(step):
    run = step.get('run')
    return run.strip() if isinstance(run, str) else ''


def later_names(steps, i, binary, shape_env):
    for step in steps[i + 1:]:
        run = run_of(step)
        env = step.get('env') or {}
        given = not shape_env or any('needs.filter.outputs.shape' in str(v) for v in env.values())
        if MARKER in run and binary in run and given:
            return True
    return False


bad = []
packages = load('.github/workflows/packages.yml')
jobs = packages.get('jobs') or {}
flt = jobs.get('filter') or {}
out = str((flt.get('outputs') or {}).get('shape', ''))
shape_step = next(
    (s for s in flt.get('steps') or [] if 'tools/package-shape.sh' in run_of(s)), None
)
if not shape_step or not shape_step.get('id') or f"steps.{shape_step.get('id')}.outputs.shape" not in out:
    bad.append('packages.yml: the filter job does not publish `shape` from a step running tools/package-shape.sh')

# (runner, release script, branch script, binary)
PLATFORMS = [
    ('ubuntu-24.04', 'pnpm run package:release', 'pnpm run package:branch',
     'dist/linux-unpacked/resources/ani-gui-backend'),
    ('windows-latest', 'pnpm run package:win', 'pnpm run package:win:branch',
     'target/release/ani-gui-backend.exe'),
]
for runner, release, branch, binary in PLATFORMS:
    found = [j for j in jobs.values() if j.get('runs-on') == runner]
    if len(found) != 1:
        bad.append(f'packages.yml: expected one {runner} job, found {len(found)}')
        continue
    steps = found[0].get('steps') or []
    seen = {}
    for i, step in enumerate(steps):
        run = run_of(step)
        called = runs(words_of(run), SCRIPTS)
        if not any(c.startswith(('package', 'build', 'dist')) for c in called):
            continue
        cond = str(step.get('if', '')).strip()
        if run == release and cond == SHAPE_IS.format('release'):
            seen['release'] = i
        elif run == branch and cond == SHAPE_IS.format('branch'):
            seen['branch'] = i
        else:
            bad.append(f'packages.yml {runner}: `{run}` under `{cond}` is not one of the two shaped package steps')
    for shape in ('release', 'branch'):
        if shape not in seen:
            bad.append(f'packages.yml {runner}: no package step for the {shape} shape')
        elif not later_names(steps, seen[shape], binary, True):
            bad.append(f'packages.yml {runner}: no later step given the shape searches {binary} for {MARKER}')

e2e = load('.github/workflows/e2e.yml')
E2E = [
    ('ubuntu-latest', 'pnpm run dist', 'dist/linux-unpacked/resources/ani-gui-backend'),
    ('windows-latest', 'pnpm run build:backend', 'target/release/ani-gui-backend.exe'),
    ('ubuntu-latest', 'pnpm run package:e2e', 'dist-e2e/linux-unpacked/resources/ani-gui-backend'),
]
for runner, build, binary in E2E:
    ok = False
    for job in (e2e.get('jobs') or {}).values():
        if job.get('runs-on') != runner:
            continue
        steps = job.get('steps') or []
        for i, step in enumerate(steps):
            if run_of(step) == build and step.get('working-directory') == 'electron':
                ok = ok or later_names(steps, i, binary, False)
    if not ok:
        bad.append(f'e2e.yml: no {runner} job runs `{build}` in electron/ and then searches {binary} for {MARKER}')
for b in bad:
    print(b, file=sys.stderr)
sys.exit(1 if bad else 0)
PY
    printf 'arch/flag_overrides FAIL: the workflows (see above)\n' >&2
    failed=1
fi

exit "$failed"
