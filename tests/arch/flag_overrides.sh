#!/bin/sh
# Architectural invariant: no release's backend carries the Debug
# page's flag overrides, and a build from a branch does not lose them.
#
# The overrides (backend/src/flags/overrides.rs) are a cargo feature,
# `flag-overrides`, in the backend's `default` features, so a debug
# build (`pnpm dev`), `cargo test` and the e2e package have them with
# no flag of their own. A release must be built without it: a released
# app may switch a flag through the signed file alone. What this check
# holds:
#
#   - backend/Cargo.toml, read with Python's TOML parser, declares the
#     feature, and its `default` is exactly `["flag-overrides"]`, so a
#     build that names no features carries it and --no-default-features
#     leaves out nothing else;
#   - the packaging scripts, by running them. Every script of
#     electron/package.json runs on its own in a scratch copy of the
#     tree's layout (electron/, an empty backend/, a frontend/ whose
#     `build` does nothing), with `pnpm`, `cargo`, `node`, `electron`,
#     `electron-builder` and `playwright` replaced by stand-ins that
#     record their arguments. The stand-in `pnpm` runs `pnpm run <name>
#     [args]` and `pnpm <name> [args]` as pnpm does: the script of that
#     name in the nearest package.json, under `sh -c`, with the
#     arguments appended and its `pre`/`post` scripts around it. A
#     missing script fails, and so does any other form of pnpm (an
#     option before the name, or one of pnpm's own commands such as
#     `exec`, `dlx` or `install` in place of a script), which the
#     stand-in does not model. What is asserted is what the scripts
#     did, not what their text says:
#       - every script runs to the end (exit 0), so nothing it would
#         have built after a failed step goes unseen;
#       - only the scripts ruled below run cargo at all, and they run it
#         only as a plain `cargo build`;
#       - the release scripts (`build:backend`, `build:backend:linux`,
#         `package`, `package:release`, `dist`, `dist:release`,
#         `package:win`) build the backend at least once, and every
#         build passes --no-default-features and names no features
#         (`--features`, `--features=`, `--all-features`, or `F` in a
#         cluster of short options such as `-F` or `-rF`);
#       - the branch scripts (`build:backend:branch`,
#         `build:backend:linux:branch`, `package:branch`,
#         `package:win:branch`) build it at least once, and no build
#         passes --no-default-features, so nothing rebuilds the binary
#         without the feature before it is packaged;
#       - the release and branch builds pass `--target-dir target`, the
#         directory electron-builder packages from, so a CARGO_TARGET_DIR
#         in the environment cannot send the build elsewhere and leave
#         an older binary, with or without the overrides, to be
#         packaged; each runs in backend/;
#       - the Linux package scripts run electron-builder with `--linux`
#         and the Windows ones with `--win`, after their last build;
#       - the e2e builds (`build:backend:e2e`, `package:e2e`) build the
#         backend, and no e2e script (those and `e2e`) passes
#         --no-default-features;
#       - a new script that runs cargo is refused until it is given a
#         rule here, and `dist:win`, which packages
#         whatever `package:win` or a person built before it, builds
#         none;
#   - in packages.yml, read with PyYAML, the filter job publishes a
#     `shape` output from a step that runs tools/package-shape.sh (which
#     tests/bash/arch/package_shape.bats runs); in the Linux and Windows
#     jobs the only steps whose `run` contains the text `pnpm`, `npm`,
#     `yarn`, `cargo`, `package:` or `build:backend` are
#     exactly `pnpm run package:release` under
#     `needs.filter.outputs.shape == 'release'` and `pnpm run
#     package:branch` under `== 'branch'` (Windows: `package:win` and
#     `package:win:branch`), and each job has a later step that is given
#     the shape and names its backend binary and the marker
#     `/api/flags/overrides`;
#   - in e2e.yml, the release-shaped Linux job (`pnpm run dist`), the
#     release-shaped Windows job (`pnpm run build:backend`) and the e2e
#     package build job (`pnpm run package:e2e`) each have a later step
#     naming the binary that build makes and the marker.
#
# What those later steps do with the marker — that a release shape's
# binary must not hold it and a branch shape's must — is theirs; this
# holds that they are there and point at the right binaries. It does not
# see a build of the backend other than through these scripts (a
# workflow or a person running cargo directly, RUSTFLAGS, a
# .cargo/config.toml), how a script behaves under cmd.exe rather than
# sh (the scripts hold no shell syntax beyond `cd` and `&&`, which both
# read alike), anything a `node` script, Electron or electron-builder
# would do (all are recorded, never run, so a build started from
# electron/scripts/*.mjs is not seen), pnpm behaviour the stand-in does
# not model beyond what it refuses (workspaces, `--filter`, the
# packageManager field), a step that runs the scripts through a
# composite action (`uses:`), a step's or a job's `continue-on-error`,
# or whether the workflows' triggers run these jobs at all. A release
# built on a host with `pnpm run package:release` or `pnpm run
# package:win` gets the release scripts; one built with the branch
# scripts carries the overrides, and nothing here can tell.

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

# The scratch tree lives under /tmp, whatever TMPDIR says: its path goes
# into the scripts' PATH, which cannot hold a `:`.
scratch=$(env -u TMPDIR mktemp -d /tmp/arch-flag-overrides-XXXXXX)
trap 'rm -rf "$scratch"' EXIT
trap 'rm -rf "$scratch"; exit 130' INT TERM
mkdir -p "$scratch/stubs" "$scratch/tree/electron" "$scratch/tree/backend" "$scratch/tree/frontend" "$scratch/logs"
cp electron/package.json "$scratch/tree/electron/package.json"
printf '{ "scripts": { "build": "true" } }\n' >"$scratch/tree/frontend/package.json"
python=$(command -v python3)

# Every stand-in is this one Python program, told which command it is.
# It records its arguments and the directory it was called from, one
# JSON line per call. As `pnpm` it does what pnpm does with a script:
# `pnpm run <name> [args]` and `pnpm <name> [args]` run the script of
# that name in the nearest package.json at or above the directory it is
# called from, under `sh -c`, with the arguments appended, and its
# `pre<name>` and `post<name>` scripts around it; a name with no script
# fails, and any other form of pnpm (an option before the name, `exec`,
# `dlx`) fails as well, since the stand-in does not model it.
cat >"$scratch/stubs/stub.py" <<'STUB'
import json, os, shlex, subprocess, sys

cmd, argv = sys.argv[1], sys.argv[2:]
with open(os.environ['ARCH_LOG'], 'a', encoding='utf-8') as f:
    f.write(json.dumps({'cmd': cmd, 'cwd': os.getcwd(), 'argv': argv}) + '\n')
if cmd != 'pnpm':
    sys.exit(0)
words = argv[1:] if argv[:1] == ['run'] else argv
if not words or words[0].startswith('-'):
    sys.exit(97)
# pnpm's own commands, which pnpm runs ahead of a script of the same
# name; `run` is never followed by one.
BUILTINS = {'install', 'i', 'add', 'remove', 'rm', 'update', 'up', 'rebuild', 'rb', 'pack',
            'publish', 'exec', 'dlx', 'link', 'unlink', 'prune', 'store', 'fetch', 'import',
            'patch', 'create', 'init', 'deploy', 'env', 'setup'}
if argv[:1] != ['run'] and words[0] in BUILTINS:
    sys.exit(96)
name, extra = words[0], words[1:]
here = os.getcwd()
while not os.path.exists(os.path.join(here, 'package.json')):
    up = os.path.dirname(here)
    if up == here:
        sys.exit(98)
    here = up
with open(os.path.join(here, 'package.json'), encoding='utf-8') as f:
    scripts = json.load(f).get('scripts', {})
if name not in scripts:
    sys.exit(99)
for step, args in (('pre' + name, []), (name, extra), ('post' + name, [])):
    if step not in scripts:
        continue
    line = ' '.join([scripts[step]] + [shlex.quote(a) for a in args])
    code = subprocess.call(['sh', '-c', line], cwd=here)
    if code:
        sys.exit(code)
STUB
for cmd in pnpm cargo node electron electron-builder playwright; do
    # The stand-in reads its paths from the environment when it runs.
    # shellcheck disable=SC2016
    printf '#!/bin/sh\nexec "$ARCH_PY" -I "$ARCH_STUBS/stub.py" %s "$@"\n' "$cmd" >"$scratch/stubs/$cmd"
    chmod +x "$scratch/stubs/$cmd"
done

# Each script runs on its own, with its own log and its exit status kept
# beside it; the names come from the manifest's JSON, never split as
# words.
if ! "$python" -I - "$scratch" "$python" <<'PY'; then
import json, os, subprocess, sys

scratch, python = sys.argv[1], sys.argv[2]
with open(os.path.join(scratch, 'tree', 'electron', 'package.json'), encoding='utf-8') as f:
    scripts = list(json.load(f).get('scripts', {}))
runs = {}
for n, name in enumerate(scripts):
    log = os.path.join(scratch, 'logs', f'{n}.jsonl')
    open(log, 'w').close()
    env = {
        'PATH': os.path.join(scratch, 'stubs') + ':/usr/bin:/bin',
        'HOME': scratch,
        'ARCH_LOG': log,
        'ARCH_PY': python,
        'ARCH_STUBS': os.path.join(scratch, 'stubs'),
    }
    code = subprocess.call(
        [os.path.join(scratch, 'stubs', 'pnpm'), 'run', name],
        cwd=os.path.join(scratch, 'tree', 'electron'), env=env,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    with open(log, encoding='utf-8') as f:
        runs[name] = (code, [json.loads(line) for line in f if line.strip()])

RELEASE = ['build:backend', 'build:backend:linux', 'package', 'package:release', 'dist', 'dist:release', 'package:win']
BRANCH = ['build:backend:branch', 'build:backend:linux:branch', 'package:branch', 'package:win:branch']
E2E = ['build:backend:e2e', 'package:e2e', 'e2e']
LINUX_PACKAGES = ['package', 'package:release', 'dist', 'dist:release', 'package:branch']
WIN_PACKAGES = ['package:win', 'package:win:branch']
NO_BUILD = ['dist:win']
FEATURE_WORDS = ('--features', '--all-features', '-F')

bad = []
for name in RELEASE + BRANCH + E2E + NO_BUILD:
    if name not in runs:
        bad.append(f'electron/package.json: no "{name}"')
for name, (code, seq) in runs.items():
    ruled = name in RELEASE + BRANCH + E2E + NO_BUILD
    if code != 0:
        bad.append(f'"{name}" did not run to the end (exit {code}), so what it builds is not all seen')
    for c in seq:
        if c['cmd'] == 'pnpm':
            words = c['argv'][1:] if c['argv'][:1] == ['run'] else c['argv']
            if not words or words[0].startswith('-'):
                bad.append(f'"{name}": runs pnpm {" ".join(c["argv"])}, which the stand-in does not model')
    cargo = [(i, c) for i, c in enumerate(seq) if c['cmd'] == 'cargo']
    got = [(i, c) for i, c in cargo if c['argv'][:1] == ['build']]
    for _, c in cargo:
        if not ruled:
            bad.append(f'"{name}" runs cargo, and this check has no rule for it: cargo {" ".join(c["argv"])}')
        elif c['argv'][:1] != ['build']:
            bad.append(f'"{name}": runs cargo {" ".join(c["argv"])}, which is not a plain `cargo build`')
    nodefault = [c for _, c in got if '--no-default-features' in c['argv']]
    if name in RELEASE + BRANCH:
        if not got:
            bad.append(f'"{name}" builds no backend')
        for _, c in got:
            argv = c['argv']
            at = argv.index('--target-dir') + 1 if '--target-dir' in argv else None
            if at is None or at >= len(argv) or argv[at] != 'target':
                bad.append(f'"{name}": a build without --target-dir target: cargo {" ".join(argv)}')
            if os.path.basename(c['cwd']) != 'backend':
                bad.append(f'"{name}": a build outside backend/: {c["cwd"]}')
        if name in RELEASE:
            if len(nodefault) != len(got):
                bad.append(f'"{name}": a release script runs a build without --no-default-features')
            for _, c in got:
                if any(a in FEATURE_WORDS or a.startswith('--features=')
                       or (a.startswith('-') and not a.startswith('--') and 'F' in a) for a in c['argv']):
                    bad.append(f'"{name}": a release build names features: cargo {" ".join(c["argv"])}')
        if name in BRANCH and nodefault:
            bad.append(f'"{name}": a branch script runs a build with --no-default-features, which drops the overrides')
    elif name in E2E:
        if name != 'e2e' and not got:
            bad.append(f'"{name}" builds no backend')
        if nodefault:
            bad.append(f'"{name}": an e2e script builds without the overrides')
    for pkg, flag in [(LINUX_PACKAGES, '--linux'), (WIN_PACKAGES, '--win')]:
        if name not in pkg:
            continue
        eb = [i for i, c in enumerate(seq) if c['cmd'] == 'electron-builder' and flag in c['argv']]
        last = max((i for i, _ in got), default=-1)
        if not eb or eb[-1] < last:
            bad.append(f'"{name}": electron-builder {flag} does not run after its last backend build')
for b in bad:
    print(b, file=sys.stderr)
sys.exit(1 if bad else 0)
PY
    printf 'arch/flag_overrides FAIL: the packaging scripts, run (see above)\n' >&2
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

MARKER = '/api/flags/overrides'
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
        if not any(w in run for w in ('pnpm', 'npm', 'yarn', 'cargo', 'package:', 'build:backend')):
            continue
        cond = str(step.get('if', '')).strip()
        if run == release and cond == SHAPE_IS.format('release'):
            seen['release'] = i
        elif run == branch and cond == SHAPE_IS.format('branch'):
            seen['branch'] = i
        else:
            bad.append(f'packages.yml {runner}: a step naming a package manager, cargo or a package script (`{run}` under `{cond}`) is not one of the two shaped package steps')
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
