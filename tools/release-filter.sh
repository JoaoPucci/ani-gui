#!/bin/sh
# Whether a pull request is a release, for the release gate's workflow
# (.github/workflows/release-gate.yml) to decide whether its gate on
# stale trust evidence runs. The step is one call,
#
#     tools/release-filter.sh <event-name> <base-sha> <head-sha>
#
# and this prints `release=true|false` for the step to append to
# GITHUB_OUTPUT. What it found goes to standard error, for the log.
#
# A release, and a hotfix, is a pull request that bumps the version
# (AGENTS.md §13); an ordinary pull request leaves it alone. The
# version is `electron/package.json`'s, read with Python's JSON parser
# where the head branched off the base (`git merge-base`) and at the
# head, and compared as text: any difference is a release, a version
# moved down included. What the base branch gained since the branch
# point, whether or not the head has merged it in, is not this pull
# request's change, for the reason tools/packages-filter.sh gives.
#
# On any event but a pull request it prints release=true and reads
# nothing: with no base to compare with, the gate running is the safe
# side.
#
# Refused, with exit 1 and nothing printed for GITHUB_OUTPUT, so the
# job fails rather than reading the refusal as release=false: a pull
# request without both commits, a head that shares no history with the
# base, and a manifest that is missing, is not JSON, or has no version
# written as a string, at either commit.
#
# What it cannot see: a release that does not bump that file's
# version, which AGENTS.md §13 already rules out, and a version bumped
# in one of the other three version files alone.
#
# tests/bash/arch/release_filter.bats runs this over scratch
# repositories holding a change of each shape it has to tell apart.

set -eu

MANIFEST=electron/package.json

refuse() {
    printf 'release-filter: %s\n' "$1" >&2
    exit 1
}

[ "$#" -ge 1 ] && [ -n "$1" ] || refuse 'usage: release-filter.sh EVENT [BASE HEAD]'
event=$1

if [ "$event" != pull_request ]; then
    printf 'release-filter: %s is not a pull request, so it is checked as a release\n' "$event" >&2
    echo 'release=true'
    exit 0
fi

if [ "$#" -ne 3 ] || [ -z "$2" ] || [ -z "$3" ]; then
    refuse 'a pull request needs its base and head commits: release-filter.sh pull_request BASE HEAD'
fi
base=$2
head=$3

fork=$(git merge-base "$base" "$head" 2>/dev/null) ||
    refuse "no branch point between $base and $head: one is not a commit here, or the head shares no history with the base"

# The version at commit `$1`. The file is captured before it is parsed,
# so a failed `git show` is its own refusal and not an empty parse, and
# the parser's complaint is captured with its answer, so a refusal
# reaches the log as one message.
version_at() {
    json=$(git show "$1:$MANIFEST" 2>/dev/null) ||
        refuse "$MANIFEST cannot be read at $1"
    version=$(printf '%s' "$json" | python3 -I -c '
import json, sys
try:
    manifest = json.load(sys.stdin)
except ValueError as error:
    sys.exit(f"is not JSON: {error}")
version = manifest.get("version") if isinstance(manifest, dict) else None
if not isinstance(version, str) or not version:
    sys.exit("has no version written as a string")
print(version)
' 2>&1) || refuse "$MANIFEST at $1 $version"
    printf '%s\n' "$version"
}

before=$(version_at "$fork")
after=$(version_at "$head")

if [ "$before" = "$after" ]; then
    printf 'release-filter: %s keeps version %s\n' "$MANIFEST" "$after" >&2
    echo 'release=false'
else
    printf 'release-filter: %s moves from version %s to %s\n' "$MANIFEST" "$before" "$after" >&2
    echo 'release=true'
fi
