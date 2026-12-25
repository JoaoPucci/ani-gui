#!/usr/bin/env bats
#
# What the rollout-switch check holds: under `backend/src`, the video
# sources' rollout switch is named only in the file that reads it
# (`offer/mode.rs`, with the `mode_*.rs` files beside it, where its
# tests sit), in the list of declared flags (`flags/mod.rs`) and in
# the flag matrix (`flags/matrix.rs`); and the name the flags file
# spells it by appears in no other file there but a test.
#
# Each case runs the real check against a repository it builds,
# through the ARCH_REPO_ROOT seam every check in tests/arch/ takes.

load '../helpers/loader'

setup() {
    CHECK="$REPO_ROOT/tests/arch/rollout_switch.sh"
}

# Write `$2` (with a trailing newline) to `$1` under the planted root,
# making its directory.
plant() {
    mkdir -p "$(dirname "$root/$1")"
    printf '%s\n' "$2" >"$root/$1"
}

# A synthetic backend: the switch declared and read in the mode file,
# listed among the declared flags, given its two matrix cases, used by
# the mode's own tests, its name pinned by a test of the flags route,
# and an entry point that asks for its mode without naming it.
planted_repo() {
    root=$(mktemp -d "$BATS_TEST_TMPDIR/repo-XXXXXX")
    plant backend/src/offer/mode.rs "$(printf 'pub const VIDEO_SOURCES: FlagDecl = FlagDecl {\n    name: "video_sources",\n};\nfn mode(f: &Resolved) -> Mode { f.enabled(&VIDEO_SOURCES) }')"
    plant backend/src/offer/mode_test.rs 'assert_eq!(VIDEO_SOURCES.name, "video_sources");'
    plant backend/src/offer/mode_prop_test.rs 'doc.insert(VIDEO_SOURCES.name.to_string(), v);'
    plant backend/src/flags/mod.rs "$(printf 'pub const DECLARED: &[FlagDecl] = &[\n    crate::offer::mode::VIDEO_SOURCES,\n];')"
    plant backend/src/flags/matrix.rs "$(printf 'flag: crate::offer::mode::VIDEO_SOURCES,\nflag: crate::offer::mode::VIDEO_SOURCES,')"
    plant backend/src/api/flags_test.rs 'json!({ "video_sources": false })'
    plant backend/src/commands/play.rs 'match crate::offer::mode::of(state).await { _ => {} }'
    printf '%s\n' "$root"
}

@test "a tree that names the switch only where it may be named passes" {
    root=$(planted_repo)
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
    [[ "$output" == *"arch/rollout_switch: ok"* ]]
}

@test "this repository passes" {
    run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "an entry point that reads the switch itself is caught" {
    # The failure the rule exists for: a second place deciding the
    # mode, which can then disagree with the first.
    root=$(planted_repo)
    plant backend/src/commands/play.rs 'if flags.enabled(&crate::offer::mode::VIDEO_SOURCES) {}'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/rollout_switch FAIL"* ]]
    [[ "$output" == *"backend/src/commands/play.rs:1:"* ]]
}

@test "a test file elsewhere that names the constant is caught too" {
    # A test takes its flags from the mode file's helper. One that
    # builds them from the constant is a second reader in the making.
    root=$(planted_repo)
    plant backend/src/commands/play_test.rs 'let on = r.enabled(&crate::offer::mode::VIDEO_SOURCES);'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/commands/play_test.rs:1:"* ]]
}

@test "another file of the offer that names the constant is caught" {
    # Only the mode file and the files named for it are excused, not
    # the directory.
    root=$(planted_repo)
    plant backend/src/offer/plan.rs 'use super::mode::VIDEO_SOURCES;'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer/plan.rs:1:"* ]]
}

@test "a file under a directory named like the mode's files is not excused" {
    root=$(planted_repo)
    plant backend/src/offer/mode_extra/read.rs 'use crate::offer::mode::VIDEO_SOURCES;'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer/mode_extra/read.rs:1:"* ]]
}

@test "shipped code that reads the switch by its name is caught" {
    # `Resolved::get` takes a name, so the constant is not the only
    # way to the value.
    root=$(planted_repo)
    plant backend/src/commands/play.rs 'if flags.get("video_sources") == Some(ON) {}'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"by the name the flags file spells it"* ]]
    [[ "$output" == *"backend/src/commands/play.rs:1:"* ]]
}

@test "a test may spell the name" {
    # The tests of the flags route and of the launch pin what the file
    # and the window carry, which is that name.
    root=$(planted_repo)
    plant backend/src/api/wire_test.rs 'json!({ "flags": { "video_sources": true } })'
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "every offending line is named, not only the first file's" {
    root=$(planted_repo)
    plant backend/src/commands/play.rs "$(printf 'use crate::offer::mode::VIDEO_SOURCES;\nfn f() {}\nlet on = r.enabled(&VIDEO_SOURCES);')"
    plant backend/src/api/switch.rs 'r.enabled(&crate::offer::mode::VIDEO_SOURCES)'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/commands/play.rs:1:"* ]]
    [[ "$output" == *"backend/src/commands/play.rs:3:"* ]]
    [[ "$output" == *"backend/src/api/switch.rs:1:"* ]]
}

@test "a tree with no mode file fails rather than passing about nothing" {
    root=$(planted_repo)
    rm "$root/backend/src/offer/mode.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer/mode.rs is missing"* ]]
}

@test "a mode file that does not declare the switch fails" {
    # The switch renamed, or moved out: the two texts this check looks
    # for would then be found nowhere, and every tree would pass.
    root=$(planted_repo)
    plant backend/src/offer/mode.rs 'pub const SOURCES: FlagDecl = FlagDecl { name: "sources" };'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"does not declare the switch"* ]]
}

@test "a mode file that declares the switch twice fails" {
    root=$(planted_repo)
    plant backend/src/offer/mode.rs "$(printf 'pub const VIDEO_SOURCES: FlagDecl = A;\npub const VIDEO_SOURCES: FlagDecl = B;\nname: "video_sources",')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"does not declare the switch"* ]]
}

@test "a switch declared under another name in the file fails" {
    # The constant kept and its name changed: the second rule would
    # look for a name no file spells.
    root=$(planted_repo)
    plant backend/src/offer/mode.rs "$(printf 'pub const VIDEO_SOURCES: FlagDecl = FlagDecl {\n    name: "sources",\n};')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *'does not give the switch the name "video_sources"'* ]]
}

@test "a tree with no backend fails" {
    root=$(mktemp -d "$BATS_TEST_TMPDIR/repo-XXXXXX")
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src is missing"* ]]
}

@test "a file that cannot be read fails the run instead of being skipped" {
    [ "$(id -u)" -ne 0 ] || skip "root reads every file"
    root=$(planted_repo)
    plant backend/src/commands/secret.rs 'r.enabled(&crate::offer::mode::VIDEO_SOURCES)'
    chmod 000 "$root/backend/src/commands/secret.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    chmod 644 "$root/backend/src/commands/secret.rs"
    [[ "$output" == *"not every file under backend/src can be read"* ]]
}

@test "a path with a line break in it fails the run" {
    root=$(planted_repo)
    mkdir -p "$root/backend/src/commands"
    printf 'fn f() {}\n' >"$root/backend/src/commands/$(printf 'a\nb').rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"carries a line break"* ]]
}

@test "a path with a tab in it fails the run" {
    root=$(planted_repo)
    plant "$(printf 'backend/src/commands/a\tb.rs')" 'fn f() {}'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/rollout_switch FAIL: a path under backend/src carries a line break, a tab or a colon"* ]]
}

@test "a directory with a colon in its name does not pass for the mode file" {
    # The check reads each found line up to its first colon as the
    # path. Read as it stands, the entry point below would be taken
    # for `backend/src/offer/mode.rs` and excused.
    root=$(planted_repo)
    plant 'backend/src/offer/mode.rs:x/play.rs' 'if flags.enabled(&crate::offer::mode::VIDEO_SOURCES) {}'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/rollout_switch FAIL: a path under backend/src carries a line break, a tab or a colon"* ]]
}

@test "a file with a colon in its name does not pass for a test" {
    # Cut at its first colon, the path below ends in `_test.rs`.
    root=$(planted_repo)
    plant 'backend/src/commands/a_test.rs:b.rs' 'if flags.get("video_sources") {}'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/rollout_switch FAIL: a path under backend/src carries a line break, a tab or a colon"* ]]
}

@test "a stray REPO_ROOT does not redirect the check" {
    run env REPO_ROOT=/tmp sh "$CHECK"
    [ "$status" -eq 0 ]
}
