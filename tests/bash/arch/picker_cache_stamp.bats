#!/usr/bin/env bats
#
# What the picker cache stamp check refuses, and what it lets through.
#
# The check binds the picker's recorded answers to the versions of the
# caches the picker's output fills: an answer that changes while any of
# those versions stands fails, as does a ledger whose last stamp is not
# the tree as it is. Each case builds a repository shaped like this one
# — the inputs, the declarations, the ledger — and runs the real check
# against it through the ARCH_REPO_ROOT seam. A repository starts with
# three declarations, and the cases of a declaration joining the ledger
# add a fourth, as the hianime memory joined it.

load '../helpers/loader'

setup() {
    CHECK="$REPO_ROOT/tests/arch/picker_cache_stamp.sh"
    LEDGER=tests/picker-oracle/cache-stamp.tsv
    TAB=$'\t'
}

# git in a built repository, whatever pointers the caller exported.
in_repo() {
    env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE git -C "$1" "${@:2}"
}

# Declare a version in `file` of `root`: the one line the check reads,
# below a comment that mentions it.
declare_version() {
    printf '// %s is keyed under this.\n%s %s;\n' "$3" "$3" "$4" >"$1/$2"
}

# A repository whose answers and versions are stamped.
stamped_repo() {
    root=$(mktemp -d "$BATS_TEST_TMPDIR/repo-XXXXXX")
    mkdir -p "$root/tests/picker-oracle/cases" \
        "$root/tests/fixtures/hianime/picker" "$root/backend/src/commands"
    printf '{"show": "a"}\n' >"$root/tests/picker-oracle/fixtures-golden.json"
    printf '[]\n' >"$root/tests/picker-oracle/allowlist.json"
    printf '[{"id": "x"}]\n' >"$root/tests/picker-oracle/cases/found.json"
    printf '{"kitsu": 1}\n' >"$root/tests/fixtures/hianime/picker/1.json"
    declare_version "$root" backend/src/commands/availability.rs \
        'pub(crate) const CACHE_VERSION:' 'u32 = 25'
    declare_version "$root" backend/src/commands/play_resolution_cache.rs \
        'pub(crate) const SCHEMA:' '&str = "v29"'
    declare_version "$root" backend/src/commands/kitsu.rs \
        'pub(crate) const ALLMANGA_KITSU_VERSION:' 'u32 = 10'
    {
        printf '# a ledger\n'
        printf 'inputs\t%s\n' tests/picker-oracle/fixtures-golden.json \
            tests/picker-oracle/allowlist.json tests/picker-oracle/cases \
            tests/fixtures/hianime/picker
        printf 'declares\tbackend/src/commands/availability.rs\tpub(crate) const CACHE_VERSION:\n'
        printf 'declares\tbackend/src/commands/play_resolution_cache.rs\tpub(crate) const SCHEMA:\n'
        printf 'declares\tbackend/src/commands/kitsu.rs\tpub(crate) const ALLMANGA_KITSU_VERSION:\n'
    } >"$root/$LEDGER"
    in_repo "$root" init -q .
    in_repo "$root" add tests/picker-oracle/fixtures-golden.json \
        tests/picker-oracle/allowlist.json tests/picker-oracle/cases/found.json \
        tests/fixtures/hianime/picker/1.json
    append_printed_stamp "$root"
    printf '%s\n' "$root"
}

# The check's verdict on `root`, both streams.
check() {
    ARCH_REPO_ROOT="$1" sh "$CHECK" 2>&1
}

# Append the stamp line the check prints for `root`.
append_printed_stamp() {
    line=$(check "$1" | grep "^stamp$TAB" || true)
    [ -n "$line" ] || return 1
    printf '%s\n' "$line" >>"$1/$LEDGER"
}

move_all_versions() {
    declare_version "$1" backend/src/commands/availability.rs \
        'pub(crate) const CACHE_VERSION:' 'u32 = 26'
    declare_version "$1" backend/src/commands/play_resolution_cache.rs \
        'pub(crate) const SCHEMA:' '&str = "v30"'
    declare_version "$1" backend/src/commands/kitsu.rs \
        'pub(crate) const ALLMANGA_KITSU_VERSION:' 'u32 = 11'
}

# Declare a fourth version, the memory's, in `root`, and name it in the
# ledger after the others.
join_memory() {
    mkdir -p "$1/backend/src/cache"
    declare_version "$1" backend/src/cache/families.rs \
        'pub(crate) const SOURCE_MEMORY:' "&str = \"source-memory:$2:\""
    printf 'declares\tbackend/src/cache/families.rs\tpub(crate) const SOURCE_MEMORY:\n' \
        >>"$1/$LEDGER"
}

@test "answers and versions as stamped pass" {
    root=$(stamped_repo)
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
    [[ "$output" == *PASS* ]]
}

@test "a changed answer with no version moved fails, naming every declaration left" {
    root=$(stamped_repo)
    printf '{"show": "b"}\n' >"$root/tests/picker-oracle/fixtures-golden.json"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'CACHE_VERSION: u32 = 25;'* ]]
    [[ "$output" == *'SCHEMA: &str = "v29";'* ]]
    [[ "$output" == *'ALLMANGA_KITSU_VERSION: u32 = 10;'* ]]
    [[ "$output" != *"stamp$TAB"* ]]
}

@test "moving some of the versions still fails, naming the rest" {
    root=$(stamped_repo)
    printf '[{"id": "y"}]\n' >"$root/tests/picker-oracle/cases/found.json"
    declare_version "$root" backend/src/commands/availability.rs \
        'pub(crate) const CACHE_VERSION:' 'u32 = 26'
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" != *'CACHE_VERSION'* ]]
    [[ "$output" == *'SCHEMA: &str = "v29";'* ]]
    [[ "$output" == *'ALLMANGA_KITSU_VERSION: u32 = 10;'* ]]
}

@test "once every version moved the check prints the stamp, and appending it passes" {
    root=$(stamped_repo)
    printf '{"show": "b"}\n' >"$root/tests/picker-oracle/fixtures-golden.json"
    move_all_versions "$root"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *"stamp$TAB"*'CACHE_VERSION: u32 = 26;'* ]]
    append_printed_stamp "$root"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "an allowlist entry is a changed answer" {
    root=$(stamped_repo)
    printf '[{"id": "x", "reason": "accepted"}]\n' \
        >"$root/tests/picker-oracle/allowlist.json"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'SCHEMA: &str = "v29";'* ]]
}

@test "a recording added is a changed answer" {
    root=$(stamped_repo)
    printf '{"kitsu": 2}\n' >"$root/tests/fixtures/hianime/picker/2.json"
    in_repo "$root" add tests/fixtures/hianime/picker/2.json
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'SCHEMA: &str = "v29";'* ]]
}

@test "a recording replaced by another of the same content is a changed answer" {
    # The path is part of what is stamped: a recording renamed is
    # another show's.
    root=$(stamped_repo)
    in_repo "$root" mv tests/fixtures/hianime/picker/1.json \
        tests/fixtures/hianime/picker/2.json
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
}

@test "a file git does not track is not an answer" {
    # The digest is what a checkout of the commit holds: a scratch file
    # beside the recordings is in no commit, and no CI run sees it.
    root=$(stamped_repo)
    printf 'scratch\n' >"$root/tests/fixtures/hianime/picker/notes.txt"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "a local quotePath setting does not change the digest" {
    # git quotes a path with bytes past ASCII unless core.quotePath is
    # off, and the listing is part of what is digested: the stamp has to
    # come out the same on every machine.
    root=$(stamped_repo)
    printf '{"kitsu": 3}\n' >"$root/tests/fixtures/hianime/picker/ショー.json"
    in_repo "$root" add "tests/fixtures/hianime/picker/ショー.json"
    move_all_versions "$root"
    GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.quotePath GIT_CONFIG_VALUE_0=true \
        append_printed_stamp "$root"
    GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.quotePath GIT_CONFIG_VALUE_0=true \
        ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
    GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.quotePath GIT_CONFIG_VALUE_0=false \
        ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "a version moved with the answers unchanged asks for a stamp" {
    root=$(stamped_repo)
    declare_version "$root" backend/src/commands/play_resolution_cache.rs \
        'pub(crate) const SCHEMA:' '&str = "v30"'
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *"stamp$TAB"*'SCHEMA: &str = "v30";'* ]]
    append_printed_stamp "$root"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "a stamp appended without every version moved is refused" {
    # Hand-writing the stamp the check would not print: the answers
    # changed, one version moved, and the line claims the tree is
    # stamped. The ledger's own history refuses it.
    root=$(stamped_repo)
    printf '{"show": "b"}\n' >"$root/tests/picker-oracle/fixtures-golden.json"
    move_all_versions "$root"
    printed=$(check "$root" | grep "^stamp$TAB")
    digest=$(printf '%s\n' "$printed" | cut -f 2)
    declare_version "$root" backend/src/commands/play_resolution_cache.rs \
        'pub(crate) const SCHEMA:' '&str = "v29"'
    declare_version "$root" backend/src/commands/kitsu.rs \
        'pub(crate) const ALLMANGA_KITSU_VERSION:' 'u32 = 10'
    printf 'stamp\t%s\t%s\t%s\t%s\n' "$digest" \
        'pub(crate) const CACHE_VERSION: u32 = 26;' \
        'pub(crate) const SCHEMA: &str = "v29";' \
        'pub(crate) const ALLMANGA_KITSU_VERSION: u32 = 10;' >>"$root/$LEDGER"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'leaves pub(crate) const SCHEMA: &str = "v29"; as it was'* ]]
}

@test "a version an earlier stamp left is never returned to" {
    # A 0.19.x install updating straight to a build keyed under its own
    # versions again would be served the rows 0.19.x's picker wrote.
    root=$(stamped_repo)
    printf '{"show": "b"}\n' >"$root/tests/picker-oracle/fixtures-golden.json"
    move_all_versions "$root"
    append_printed_stamp "$root"
    printf '{"show": "c"}\n' >"$root/tests/picker-oracle/fixtures-golden.json"
    declare_version "$root" backend/src/commands/availability.rs \
        'pub(crate) const CACHE_VERSION:' 'u32 = 25'
    declare_version "$root" backend/src/commands/play_resolution_cache.rs \
        'pub(crate) const SCHEMA:' '&str = "v29"'
    declare_version "$root" backend/src/commands/kitsu.rs \
        'pub(crate) const ALLMANGA_KITSU_VERSION:' 'u32 = 10'
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'CACHE_VERSION: u32 = 25; returns to'* ]]
    [[ "$output" != *"stamp$TAB"* ]]
    # Written by hand, the stamp is refused by the ledger's history.
    digest=$(printf '%s\n' "$output" | grep -o 'the stamp of [0-9a-f]*' | head -n 1 | cut -d ' ' -f 4)
    [ -n "$digest" ]
    printf 'stamp\t%s\t%s\t%s\t%s\n' "$digest" \
        'pub(crate) const CACHE_VERSION: u32 = 25;' \
        'pub(crate) const SCHEMA: &str = "v29";' \
        'pub(crate) const ALLMANGA_KITSU_VERSION: u32 = 10;' >>"$root/$LEDGER"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'SCHEMA: &str = "v29"; returns to'* ]]
}

@test "a stamp short of a declaration is refused" {
    root=$(stamped_repo)
    printf 'stamp\tabc\tpub(crate) const CACHE_VERSION: u32 = 25;\n' >>"$root/$LEDGER"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'has 3 fields, not 5'* ]]
}

@test "a declaration not at column zero is not read" {
    root=$(stamped_repo)
    printf '    pub(crate) const SCHEMA: &str = "v29";\n' \
        >"$root/backend/src/commands/play_resolution_cache.rs"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'0 lines starting with'* ]]
}

@test "a declaration made twice is refused" {
    root=$(stamped_repo)
    printf 'pub(crate) const SCHEMA: &str = "v29";\npub(crate) const SCHEMA: &str = "v30";\n' \
        >"$root/backend/src/commands/play_resolution_cache.rs"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'2 lines starting with'* ]]
}

@test "an input that is gone fails rather than stamping nothing" {
    root=$(stamped_repo)
    in_repo "$root" rm -rqf tests/picker-oracle/cases
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'tests/picker-oracle/cases as an input'* ]]
}

@test "a repository with no ledger fails" {
    root=$(stamped_repo)
    mv "$root/$LEDGER" "$root/ledger.moved"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'is missing'* ]]
}

@test "a git pointer the caller exported does not redirect the check" {
    # A hook exports GIT_DIR at the repository it runs for; the check
    # means the repository at its root.
    root=$(stamped_repo)
    other=$(stamped_repo)
    printf '{"kitsu": 2}\n' >"$other/tests/fixtures/hianime/picker/2.json"
    in_repo "$other" add tests/fixtures/hianime/picker/2.json
    ARCH_REPO_ROOT="$other" run sh "$CHECK"
    [ "$status" -eq 1 ]
    GIT_DIR="$other/.git" ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "a declaration joins the ledger in a stamp of the answers as they were" {
    # The stamps before it name no version of it: it was not declared,
    # and they stay as they were written.
    root=$(stamped_repo)
    join_memory "$root" v1
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *"stamp$TAB"*'SOURCE_MEMORY: &str = "source-memory:v1:";'* ]]
    append_printed_stamp "$root"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
    [[ "$output" == *PASS* ]]
}

@test "a declaration does not join in a stamp whose answers changed" {
    # Joining with changed answers would take the version it joins at
    # as moved, whatever an earlier picker stamped under it.
    root=$(stamped_repo)
    printf '{"show": "b"}\n' >"$root/tests/picker-oracle/fixtures-golden.json"
    move_all_versions "$root"
    join_memory "$root" v1
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'adds a declaration and records changed answers'* ]]
    [[ "$output" != *"stamp$TAB"* ]]
}

@test "a stamp written by hand that joins a declaration with changed answers is refused" {
    root=$(stamped_repo)
    printf '{"show": "b"}\n' >"$root/tests/picker-oracle/fixtures-golden.json"
    move_all_versions "$root"
    printed=$(check "$root" | grep "^stamp$TAB")
    join_memory "$root" v1
    printf '%s\t%s\n' "$printed" \
        'pub(crate) const SOURCE_MEMORY: &str = "source-memory:v1:";' >>"$root/$LEDGER"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'adds a declaration and records changed answers'* ]]
}

@test "once joined, a changed answer moves the joined declaration too" {
    root=$(stamped_repo)
    join_memory "$root" v1
    append_printed_stamp "$root"
    printf '{"show": "b"}\n' >"$root/tests/picker-oracle/fixtures-golden.json"
    move_all_versions "$root"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'leaves pub(crate) const SOURCE_MEMORY: &str = "source-memory:v1:"; as it was'* ]]
    [[ "$output" != *"stamp$TAB"* ]]
    declare_version "$root" backend/src/cache/families.rs \
        'pub(crate) const SOURCE_MEMORY:' '&str = "source-memory:v2:"'
    append_printed_stamp "$root"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "a stamp that drops a declaration an earlier stamp recorded is refused" {
    root=$(stamped_repo)
    join_memory "$root" v1
    append_printed_stamp "$root"
    first=$(grep "^stamp$TAB" "$root/$LEDGER" | head -n 1)
    printf '%s\n' "$first" >>"$root/$LEDGER"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'has 5 fields, not 6'* ]]
}

@test "a declaration named among the others rather than after them is refused" {
    # A stamp's versions are read by their place: one named before the
    # declarations already stamped would put every stamp's versions
    # against the wrong declaration.
    root=$(stamped_repo)
    mkdir -p "$root/backend/src/cache"
    declare_version "$root" backend/src/cache/families.rs \
        'pub(crate) const SOURCE_MEMORY:' '&str = "source-memory:v1:"'
    awk -F '\t' '
        $1 == "declares" && !done {
            print "declares\tbackend/src/cache/families.rs\tpub(crate) const SOURCE_MEMORY:"
            done = 1
        }
        { print }
    ' "$root/$LEDGER" >"$root/ledger.new"
    mv "$root/ledger.new" "$root/$LEDGER"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'where the ledger declares'* ]]
    [[ "$output" != *"stamp$TAB"* ]]
}

@test "a store that joins at the version it had and then moves never returns to it" {
    # Joining at the version the store was kept under before, then
    # moving it in a stamp of its own, puts the old version among those
    # an earlier stamp left.
    root=$(stamped_repo)
    join_memory "$root" v1
    append_printed_stamp "$root"
    declare_version "$root" backend/src/cache/families.rs \
        'pub(crate) const SOURCE_MEMORY:' '&str = "source-memory:v2:"'
    append_printed_stamp "$root"
    printf '{"show": "b"}\n' >"$root/tests/picker-oracle/fixtures-golden.json"
    move_all_versions "$root"
    declare_version "$root" backend/src/cache/families.rs \
        'pub(crate) const SOURCE_MEMORY:' '&str = "source-memory:v1:"'
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *'SOURCE_MEMORY: &str = "source-memory:v1:"; returns to'* ]]
    [[ "$output" != *"stamp$TAB"* ]]
}

@test "a declaration's text is read as written, backslashes included" {
    # awk reads escapes in a -v assignment: a text with a backslash
    # would be looked for as another text.
    root=$(stamped_repo)
    mkdir -p "$root/backend/src/cache"
    printf '%s\n' 'pub(crate) const MEMORY\tV: &str = "source-memory:v1:";' \
        >"$root/backend/src/cache/families.rs"
    printf 'declares\tbackend/src/cache/families.rs\t%s\n' 'pub(crate) const MEMORY\tV:' \
        >>"$root/$LEDGER"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 1 ]
    [[ "$output" == *"stamp$TAB"*'MEMORY\tV: &str = "source-memory:v1:";'* ]]
    append_printed_stamp "$root"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}
