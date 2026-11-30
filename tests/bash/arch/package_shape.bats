#!/usr/bin/env bats
#
# Which shape packages.yml builds, by running the script its filter job
# runs (tools/package-shape.sh).
#
# A release shape is built by the release's own scripts, whose backend
# has no Debug page flag overrides; a branch shape by the branch
# scripts, whose backend has them. Release files come from a run on a
# release tag, so a run on a tag, or on any commit a tag points at
# however the run names it, is a release; so is a pull request, whose
# run checks what a release would ship; so is anything the script does
# not recognise. Only a run started by hand on a commit no tag points
# at is a branch.
#
# These cases build a scratch repository with a tagged and an untagged
# commit and run the script over it, so what is asserted is the output
# the step would append to GITHUB_OUTPUT.

load '../helpers/loader'

setup() {
    SHAPE="$REPO_ROOT/tools/package-shape.sh"
    repo=$(mktemp -d "$BATS_TEST_TMPDIR/repo-XXXXXX")
    g init -q -b main
    g commit -q --allow-empty -m released
    tagged=$(g rev-parse HEAD)
    g tag v1.2.3
    g commit -q --allow-empty -m after
    untagged=$(g rev-parse HEAD)
    g branch -q feature
}

g() {
    git -C "$repo" -c user.name=t -c user.email=t@example.invalid \
        -c commit.gpgsign=false "$@"
}

# The script, run from the scratch repository as the step runs it from
# the checkout: event, the run's ref input, github.ref, the commit.
shape() {
    (cd "$repo" && sh "$SHAPE" "$@")
}

@test "a run started by hand on a branch no tag points at is a branch" {
    run shape workflow_dispatch '' refs/heads/feature "$untagged"
    [ "$status" -eq 0 ]
    [ "$output" = "shape=branch" ]
    run shape workflow_dispatch feature refs/heads/main "$untagged"
    [ "$output" = "shape=branch" ]
    run shape workflow_dispatch "${untagged:0:9}" refs/heads/main "$untagged"
    [ "$output" = "shape=branch" ]
}

@test "a run on a release tag is a release" {
    run shape workflow_dispatch v1.2.3 refs/heads/main "$tagged"
    [ "$status" -eq 0 ]
    [ "$output" = "shape=release" ]
    run shape workflow_dispatch '' refs/tags/v1.2.3 "$tagged"
    [ "$output" = "shape=release" ]
}

@test "a commit a tag points at is a release however the run names it" {
    g branch -q -f feature "$tagged"
    run shape workflow_dispatch feature refs/heads/main "$tagged"
    [ "$output" = "shape=release" ]
    run shape workflow_dispatch "$tagged" refs/heads/main "$tagged"
    [ "$output" = "shape=release" ]
    run shape workflow_dispatch '' refs/heads/main "$tagged"
    [ "$output" = "shape=release" ]
}

@test "a tag named as the input is a release even when the commit differs" {
    run shape workflow_dispatch v1.2.3 refs/heads/main "$untagged"
    [ "$output" = "shape=release" ]
    run shape workflow_dispatch '' refs/tags/anything "$untagged"
    [ "$output" = "shape=release" ]
}

@test "a pull request is a release" {
    run shape pull_request '' refs/pull/1/merge "$untagged"
    [ "$status" -eq 0 ]
    [ "$output" = "shape=release" ]
}

@test "an event or a commit the script does not know is a release" {
    run shape push '' refs/heads/feature "$untagged"
    [ "$output" = "shape=release" ]
    run shape workflow_dispatch '' refs/heads/feature ''
    [ "$output" = "shape=release" ]
    run shape workflow_dispatch '' refs/heads/feature 0000000000000000000000000000000000000000
    [ "$output" = "shape=release" ]
}
