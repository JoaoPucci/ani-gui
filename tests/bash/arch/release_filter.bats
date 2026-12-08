#!/usr/bin/env bats
#
# Whether a pull request is a release, by running the script the
# release gate's workflow runs first.
#
# A release, and a hotfix, is a pull request that bumps the version
# (AGENTS.md §13); the gate on stale trust evidence runs only then.
# The version that decides is `electron/package.json`'s, read with a
# JSON parser where the head branched off the base and at the head.
#
# These cases build a scratch repository with a change of each shape
# and run the script over it, so what is asserted is the output the
# step would append to GITHUB_OUTPUT.

load '../helpers/loader'

setup() {
    FILTER="$REPO_ROOT/tools/release-filter.sh"
    repo=$(mktemp -d "$BATS_TEST_TMPDIR/repo-XXXXXX")
    g init -q -b main
    mkdir -p "$repo/electron" "$repo/frontend/src"
    manifest 0.19.0
    printf 'before\n' >"$repo/frontend/src/app.ts"
    g add electron/package.json frontend/src/app.ts
    g commit -q -m base
    base=$(g rev-parse HEAD)
}

g() {
    git -C "$repo" -c user.name=t -c user.email=t@example.invalid \
        -c commit.gpgsign=false "$@"
}

# Write electron/package.json with version `$1`, laid out the way the
# real one is, and a second field `$2` so a change that is not the
# version can be made.
manifest() {
    printf '{\n  "name": "ani-gui",\n  "version": "%s",\n  "description": "%s"\n}\n' \
        "$1" "${2:-a desktop app}" >"$repo/electron/package.json"
}

# Commit the tracked files as they are in the working tree and print
# the new head.
commit() {
    g commit -q -a --allow-empty -m "$1"
    g rev-parse HEAD
}

# The filter, run from the scratch repository as the step runs it from
# the checkout: event, base, head. Its standard output is what the step
# appends to GITHUB_OUTPUT, so the cases read that alone; what it says
# about the versions goes to the log.
filter() {
    (cd "$repo" && sh "$FILTER" "$@")
}

# A refusal: the filter's own message, exit 1, and nothing the step
# would append to GITHUB_OUTPUT, so no output named release is set and
# the job fails.
refused() {
    [ "$status" -eq 1 ] || {
        echo "exit $status, not 1"
        return 1
    }
    [ -z "$output" ] || {
        echo "printed $output"
        return 1
    }
    [[ "$stderr" == release-filter:* ]] || {
        echo "said: $stderr"
        return 1
    }
}

@test "an ordinary change is not a release" {
    printf 'after\n' >"$repo/frontend/src/app.ts"
    head=$(commit change)
    run --separate-stderr filter pull_request "$base" "$head"
    [ "$status" -eq 0 ]
    [ "$output" = "release=false" ]
}

@test "a change to the manifest that keeps the version is not a release" {
    # The file is read as JSON, not compared as text: a dependency or a
    # description changing beside the version does not make one.
    manifest 0.19.0 'another description'
    head=$(commit manifest)
    run --separate-stderr filter pull_request "$base" "$head"
    [ "$status" -eq 0 ]
    [ "$output" = "release=false" ]
}

@test "the version written another way is the same version" {
    # Whitespace and key order are JSON's business, not the version's.
    printf '{"description":"a desktop app","version":"0.19.0","name":"ani-gui"}' \
        >"$repo/electron/package.json"
    head=$(commit reformat)
    run --separate-stderr filter pull_request "$base" "$head"
    [ "$status" -eq 0 ]
    [ "$output" = "release=false" ]
}

@test "a release bump is a release" {
    manifest 0.20.0
    head=$(commit release)
    run --separate-stderr filter pull_request "$base" "$head"
    [ "$status" -eq 0 ]
    [ "$output" = "release=true" ]
}

@test "a hotfix bump is a release" {
    # A hotfix branches off master and bumps the patch version in the
    # same pull request as its fix.
    printf 'fixed\n' >"$repo/frontend/src/app.ts"
    manifest 0.19.1
    head=$(commit hotfix)
    run --separate-stderr filter pull_request "$base" "$head"
    [ "$status" -eq 0 ]
    [ "$output" = "release=true" ]
}

@test "a version moved down is a release too" {
    # Not something AGENTS.md §13 does, and not something to wave
    # through: whatever changes the version ships as a new one.
    manifest 0.18.9
    head=$(commit down)
    run --separate-stderr filter pull_request "$base" "$head"
    [ "$status" -eq 0 ]
    [ "$output" = "release=true" ]
}

@test "a release that landed on the base since the branch point is not this pull request's" {
    # The event's base is the base branch's tip. A release merged there
    # after this branch was cut changed the version on the base, not
    # here.
    printf 'after\n' >"$repo/frontend/src/app.ts"
    feature=$(commit feature)
    g checkout -q -b released "$base"
    manifest 0.20.0
    released=$(commit release)
    run --separate-stderr filter pull_request "$released" "$feature"
    [ "$status" -eq 0 ]
    [ "$output" = "release=false" ]
}

@test "a branch that merged a release in is judged by its own changes" {
    printf 'after\n' >"$repo/frontend/src/app.ts"
    feature=$(commit feature)
    g checkout -q -b released "$base"
    manifest 0.20.0
    released=$(commit release)
    g checkout -q "$feature"
    g merge -q --no-edit "$released"
    head=$(g rev-parse HEAD)
    run --separate-stderr filter pull_request "$released" "$head"
    [ "$status" -eq 0 ]
    [ "$output" = "release=false" ]
}

@test "a release bump on a branch whose base moved is still a release" {
    manifest 0.20.0
    feature=$(commit release)
    g checkout -q -b moved "$base"
    printf 'after\n' >"$repo/frontend/src/app.ts"
    moved=$(commit moved)
    run --separate-stderr filter pull_request "$moved" "$feature"
    [ "$status" -eq 0 ]
    [ "$output" = "release=true" ]
}

@test "any event but a pull request is a release" {
    # Nothing is read: with no pull request there is no base to compare
    # with, and the gate running is the safe side.
    run --separate-stderr filter workflow_dispatch
    [ "$status" -eq 0 ]
    [ "$output" = "release=true" ]
}

@test "a manifest that is not JSON is refused, not read as no change" {
    printf '{ "version": "0.20.0",\n' >"$repo/electron/package.json"
    head=$(commit broken)
    run --separate-stderr filter pull_request "$base" "$head"
    refused
}

@test "a manifest with no version is refused" {
    printf '{"name": "ani-gui"}\n' >"$repo/electron/package.json"
    head=$(commit unversioned)
    run --separate-stderr filter pull_request "$base" "$head"
    refused
}

@test "a version that is not a string is refused" {
    printf '{"name": "ani-gui", "version": 20}\n' >"$repo/electron/package.json"
    head=$(commit numeric)
    run --separate-stderr filter pull_request "$base" "$head"
    refused
}

@test "a manifest missing at the head is refused" {
    g rm -q electron/package.json
    head=$(commit removed)
    run --separate-stderr filter pull_request "$base" "$head"
    refused
}

@test "a head that shares no history with the base is refused" {
    # Without a branch point there is nothing to compare with. Silence
    # would read as release=false and the gate would not run.
    g checkout -q --orphan other
    g rm -q -rf .
    mkdir -p "$repo/electron"
    manifest 0.20.0
    g add electron/package.json
    other=$(commit other)
    run --separate-stderr filter pull_request "$base" "$other"
    refused
}

@test "a pull request without its two commits is refused" {
    run --separate-stderr filter pull_request
    refused
    run --separate-stderr filter pull_request "$base"
    refused
}

@test "no event at all is refused" {
    run --separate-stderr filter
    refused
}
