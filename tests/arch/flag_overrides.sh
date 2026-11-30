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
#     electron/package.json runs in a scratch copy of the tree's layout
#     (electron/, an empty backend/, a frontend/ whose `build` does
#     nothing) under `sh`, as pnpm runs a script, with `pnpm`, `cargo`,
#     `node` and `electron-builder` replaced by stand-ins that record
#     their arguments; the stand-in `pnpm` runs `pnpm run <name>` and
#     `pnpm <name>` as the script of that name in the directory it is
#     called from, the way pnpm does, and anything else it is asked it
#     only records. What is asserted is what the scripts did, not what
#     their text says:
#       - the release scripts (`build:backend`, `build:backend:linux`,
#         `package`, `package:release`, `dist`, `dist:release`,
#         `package:win`) build the backend at least once, and every
#         build passes --no-default-features;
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
#       - the e2e scripts (`build:backend:e2e`, `package:e2e`, `e2e`)
#         never pass --no-default-features;
#       - no other script builds the backend (a new one is refused
#         until it is given a rule here), and `dist:win`, which packages
#         whatever `package:win` or a person built before it, builds
#         none;
#   - in packages.yml, read with PyYAML, the filter job publishes a
#     `shape` output from a step that runs tools/package-shape.sh (which
#     tests/bash/arch/package_shape.bats runs); in the Linux and Windows
#     jobs the only steps whose `run` contains the text `pnpm` are
#     exactly `pnpm run package:release` under
#     `needs.filter.outputs.shape == 'release'` and `pnpm run
#     package:branch` under `== 'branch'` (Windows: `package:win` and
#     `package:win:branch`), and each job has a later step that is given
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
# .cargo/config.toml), how a script behaves under cmd.exe rather than
# sh (the scripts hold no shell syntax beyond `cd` and `&&`, which both
# read alike), a stand-in pnpm's differences from the real one beyond
# running a named script with `sh -c`, a step's or a job's
# `continue-on-error`, or whether the workflows' triggers run these jobs
# at all. A release built on a host with `pnpm run package:release` or
# `pnpm run package:win` gets the release scripts; one built with the
# branch scripts carries the overrides, and nothing here can tell.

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

scratch=$(mktemp -d "${TMPDIR:-/tmp}/arch-flag-overrides-XXXXXX")
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/stubs" "$scratch/tree/electron" "$scratch/tree/backend" "$scratch/tree/frontend" "$scratch/logs"
cp electron/package.json "$scratch/tree/electron/package.json"
printf '{ "scripts": { "build": "true" } }\n' >"$scratch/tree/frontend/package.json"

# The recorder every stand-in hands its arguments to: one JSON line per
# call, with the directory it was called from.
cat >"$scratch/stubs/record.py" <<'REC'
import json, os, sys
with open(os.environ['ARCH_LOG'], 'a', encoding='utf-8') as f:
    f.write(json.dumps({'cmd': sys.argv[1], 'cwd': os.getcwd(), 'argv': sys.argv[2:]}) + '\n')
REC
for cmd in cargo node electron-builder; do
    printf '#!/bin/sh\nexec python3 -I "%s/record.py" %s "$@"\n' "$scratch/stubs" "$cmd" >"$scratch/stubs/$cmd"
done
# pnpm: `run <name>` or `<name>` runs that script of the package.json in
# the directory it is called from, with sh, as pnpm does; anything else
# is only recorded.
cat >"$scratch/stubs/pnpm" <<STUB
#!/bin/sh
python3 -I "$scratch/stubs/record.py" pnpm "\$@"
[ "\${1-}" = run ] && shift
[ -n "\${1-}" ] || exit 0
script=\$(python3 -I -c 'import json, sys
scripts = json.load(open("package.json")).get("scripts", {})
if sys.argv[1] not in scripts:
    sys.exit(3)
print(scripts[sys.argv[1]])' "\$1") || exit 0
exec sh -c "\$script"
STUB
chmod +x "$scratch/stubs/"*

names=$(python3 -I -c 'import json, sys; print("\n".join(json.load(open(sys.argv[1]))["scripts"]))' electron/package.json)
for name in $names; do
    log="$scratch/logs/$(printf '%s' "$name" | tr ':' '_').jsonl"
    : >"$log"
    (cd "$scratch/tree/electron" &&
        env -i PATH="$scratch/stubs:/usr/bin:/bin" HOME="$scratch" ARCH_LOG="$log" \
            pnpm run "$name" >/dev/null 2>&1) || true
done

if ! python3 -I - "$scratch/logs" <<'PY'; then
import json, os, sys

logs = sys.argv[1]
RELEASE = ['build:backend', 'build:backend:linux', 'package', 'package:release', 'dist', 'dist:release', 'package:win']
BRANCH = ['build:backend:branch', 'build:backend:linux:branch', 'package:branch', 'package:win:branch']
E2E = ['build:backend:e2e', 'package:e2e', 'e2e']
LINUX_PACKAGES = ['package', 'package:release', 'dist', 'dist:release', 'package:branch']
WIN_PACKAGES = ['package:win', 'package:win:branch']
NO_BUILD = ['dist:win']


def calls(name):
    path = os.path.join(logs, name.replace(':', '_') + '.jsonl')
    if not os.path.exists(path):
        return None
    with open(path, encoding='utf-8') as f:
        return [json.loads(line) for line in f if line.strip()]


def builds(seq):
    return [(i, c) for i, c in enumerate(seq) if c['cmd'] == 'cargo' and c['argv'][:1] == ['build']]


bad = []
names = [f[:-6].replace('_', ':') for f in os.listdir(logs) if f.endswith('.jsonl')]
for name in RELEASE + BRANCH + E2E + NO_BUILD:
    if name not in names:
        bad.append(f'electron/package.json: no "{name}"')
for name in sorted(names):
    seq = calls(name)
    got = builds(seq)
    nodefault = [c for _, c in got if '--no-default-features' in c['argv']]
    if name in RELEASE or name in BRANCH:
        if not got:
            bad.append(f'"{name}" builds no backend')
        for _, c in got:
            argv = c['argv']
            at = argv.index('--target-dir') + 1 if '--target-dir' in argv else None
            if at is None or at >= len(argv) or argv[at] != 'target':
                bad.append(f'"{name}": a build without --target-dir target: cargo {" ".join(argv)}')
            if os.path.basename(c['cwd']) != 'backend':
                bad.append(f'"{name}": a build outside backend/: {c["cwd"]}')
        if name in RELEASE and len(nodefault) != len(got):
            bad.append(f'"{name}": a release script runs a build without --no-default-features')
        if name in BRANCH and nodefault:
            bad.append(f'"{name}": a branch script runs a build with --no-default-features, which drops the overrides')
    elif name in E2E:
        if nodefault:
            bad.append(f'"{name}": an e2e script builds without the overrides')
    elif got:
        bad.append(f'"{name}" builds the backend, and this check has no rule for it')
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
        if 'pnpm' not in run:
            continue
        cond = str(step.get('if', '')).strip()
        if run == release and cond == SHAPE_IS.format('release'):
            seen['release'] = i
        elif run == branch and cond == SHAPE_IS.format('branch'):
            seen['branch'] = i
        else:
            bad.append(f'packages.yml {runner}: a step naming pnpm (`{run}` under `{cond}`) is not one of the two shaped package steps')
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
