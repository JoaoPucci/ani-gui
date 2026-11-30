#!/bin/sh
# Which shape packages.yml builds, printed as `shape=release` or
# `shape=branch` for its filter job to append to GITHUB_OUTPUT.
#
# Usage, from the checkout (with its tags): package-shape.sh EVENT REF GITHUB_REF SHA
#
#   EVENT       github.event_name
#   REF         the run's `ref` input, empty when it gave none
#   GITHUB_REF  github.ref, the branch or tag the run was started from
#   SHA         the commit the run builds
#
# A release shape is built with the release's own scripts
# (`package:release`, `package:win`), whose backend has no Debug page
# flag overrides; a branch shape with the branch scripts
# (`package:branch`, `package:win:branch`), whose backend has them.
# Release files come from a run on a release tag, so the overrides
# must not reach any build that could be one:
#
#   - a run started by hand is a branch only when its input names no
#     tag, it was not started from a tag, and no tag points at the
#     commit it builds — a branch whose head is a released commit
#     builds that release;
#   - a pull request is a release: its run checks what a release would
#     ship, and publishes nothing to install;
#   - anything else, an empty commit, one this checkout does not have,
#     or a tag lookup that fails, is a release.
#
# tests/bash/arch/package_shape.bats runs this over a scratch repository.

set -eu

event="${1-}"
ref="${2-}"
github_ref="${3-}"
sha="${4-}"

release() {
    echo 'shape=release'
    exit 0
}

[ "$event" = workflow_dispatch ] || release
[ -n "$sha" ] || release
git cat-file -e "$sha^{commit}" 2>/dev/null || release
case "$github_ref" in
    refs/tags/*) release ;;
    *) ;;
esac
if [ -n "$ref" ] && git show-ref --verify --quiet "refs/tags/$ref"; then
    release
fi
tags=$(git tag --points-at "$sha") || release
if [ -n "$tags" ]; then
    release
fi
echo 'shape=branch'
