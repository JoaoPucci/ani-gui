#!/usr/bin/env bats
#
# What the source-trusts check holds: the table of declared trusts in
# `docs/sources.md` is the listing `backend/src/sources/trusts.tsv`
# gives, row for row, and a set of trusts is written out in full, in
# a trust file and nowhere else.
#
# Each case runs the real check against a repository it builds,
# through the ARCH_REPO_ROOT seam every check in tests/arch/ takes.

load '../helpers/loader'

setup() {
    CHECK="$REPO_ROOT/tests/arch/source_trusts.sh"
}

# The page around a table: prose, the two markers, and `$1` between
# them.
page_with() {
    printf '# Sources\n\nSome prose.\n\n<!-- trusts:begin -->\n%s\n<!-- trusts:end -->\n\nMore prose.\n' "$1"
}

HEAD='| Source | Check | Standing | Measurement | What was found | Measured on |
|---|---|---|---|---|---|'
ROW_ONE='| alpha | length | checked | a count | 1 of 42 slots | 2026-12-06 |'
ROW_TWO='| alpha | dub_same_as_sub | trusted | another count | 0 of 106 pages | 2026-12-06 |'

# A synthetic repository with one source, two trusts, consistent.
planted_repo() {
    root=$(mktemp -d "$BATS_TEST_TMPDIR/repo-XXXXXX")
    mkdir -p "$root/backend/src/sources/alpha" "$root/docs"
    printf 'alpha\tlength\tchecked\ta count\t1 of 42 slots\t2026-12-06\n' \
        >"$root/backend/src/sources/trusts.tsv"
    printf 'alpha\tdub_same_as_sub\ttrusted\tanother count\t0 of 106 pages\t2026-12-06\n' \
        >>"$root/backend/src/sources/trusts.tsv"
    page_with "$HEAD
$ROW_ONE
$ROW_TWO" >"$root/docs/sources.md"
    printf 'pub struct Trusts {\n    pub length: Trust,\n}\n' \
        >"$root/backend/src/sources/trusts.rs"
    printf 'pub const TRUSTS: Trusts = Trusts {\n    length: CHECKED,\n};\n' \
        >"$root/backend/src/sources/alpha/trusts.rs"
    printf '%s\n' "$root"
}

@test "a consistent tree passes" {
    root=$(planted_repo)
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "this repository passes" {
    run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "a tree with no listing fails rather than passing about nothing" {
    root=$(planted_repo)
    rm "$root/backend/src/sources/trusts.tsv"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/source_trusts FAIL"* ]]
    [[ "$output" == *"trusts.tsv is missing"* ]]
}

@test "an empty listing fails" {
    root=$(planted_repo)
    : >"$root/backend/src/sources/trusts.tsv"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"trusts.tsv is empty"* ]]
}

@test "a line short of a field is caught, and the line is named" {
    root=$(planted_repo)
    printf 'alpha\tlength\tchecked\ta count\t2026-12-06\n' \
        >>"$root/backend/src/sources/trusts.tsv"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"line 3 has 5 fields, not six"* ]]
}

@test "an empty field is caught" {
    root=$(planted_repo)
    printf 'alpha\tlength\tchecked\t\t1 of 42 slots\t2026-12-06\n' \
        >"$root/backend/src/sources/trusts.tsv"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"line 1: field 4 is empty"* ]]
}

@test "a table bar inside a field is caught, since it would split the row" {
    root=$(planted_repo)
    printf 'alpha\tlength\tchecked\ta count\t1 | 42\t2026-12-06\n' \
        >"$root/backend/src/sources/trusts.tsv"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"line 1: field 5 carries a table bar"* ]]
}

@test "a standing that is neither checked nor trusted is caught" {
    root=$(planted_repo)
    printf 'alpha\tlength\tbelieved\ta count\t1 of 42 slots\t2026-12-06\n' \
        >"$root/backend/src/sources/trusts.tsv"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *'the standing is "believed"'* ]]
}

@test "a trusted line with no date is caught" {
    root=$(planted_repo)
    for day in 'last week' '2026-12-6' '06-12-2026' '2026-12-06 '; do
        printf 'alpha\tlength\ttrusted\ta count\t1 of 42 slots\t%s\n' "$day" \
            >"$root/backend/src/sources/trusts.tsv"
        ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
        [[ "$output" == *"a trusted line has no YYYY-MM-DD date"* ]]
    done
}

@test "a tree with no page fails" {
    root=$(planted_repo)
    rm "$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"docs/sources.md is missing"* ]]
}

@test "a page missing a marker fails" {
    root=$(planted_repo)
    printf '# Sources\n\n<!-- trusts:begin -->\n%s\n%s\n%s\n' "$HEAD" "$ROW_ONE" "$ROW_TWO" \
        >"$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"once each"* ]]
    [[ "$output" == *"found 1 and 0"* ]]
}

@test "a marker that is not on a line of its own is not a marker" {
    # Indented, a marker sits in a code block; after other text, it is
    # part of a sentence. Neither starts the table.
    root=$(planted_repo)
    printf '# Sources\n\n    <!-- trusts:begin -->\n%s\n%s\n%s\n<!-- trusts:end -->\n' \
        "$HEAD" "$ROW_ONE" "$ROW_TWO" >"$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"found 0 and 1"* ]]
}

@test "a second table between a second pair of markers fails" {
    # Two tables could each carry half the rows, or one could be stale.
    root=$(planted_repo)
    page_with "$HEAD
$ROW_ONE
$ROW_TWO" >>"$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"found 2 and 2"* ]]
}

@test "a trust with no row on the page is caught, and the row is named" {
    root=$(planted_repo)
    page_with "$HEAD
$ROW_ONE" >"$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"missing row: $ROW_TWO"* ]]
}

@test "a row whose words differ from the listing by one is caught" {
    root=$(planted_repo)
    page_with "$HEAD
$ROW_ONE
| alpha | dub_same_as_sub | trusted | another count | 0 of 107 pages | 2026-12-06 |" \
        >"$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"missing row: $ROW_TWO"* ]]
    [[ "$output" == *"row the listing does not give: | alpha | dub_same_as_sub | trusted | another count | 0 of 107 pages"* ]]
}

@test "a row the listing no longer gives is caught" {
    # A source removed from the build leaves its row behind unless
    # something compares in this direction too.
    root=$(planted_repo)
    page_with "$HEAD
$ROW_ONE
$ROW_TWO
| beta | length | trusted | a count | 0 of 9 | 2026-01-01 |" >"$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"row the listing does not give: | beta | length | trusted"* ]]
}

@test "rows in another order than the listing's are caught" {
    root=$(planted_repo)
    page_with "$HEAD
$ROW_TWO
$ROW_ONE" >"$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"their order is not"* ]]
}

@test "a table without its header is caught" {
    root=$(planted_repo)
    page_with "$ROW_ONE
$ROW_TWO" >"$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"missing row: | Source | Check | Standing"* ]]
}

@test "an end marker above the begin marker leaves no table" {
    root=$(planted_repo)
    printf '<!-- trusts:end -->\n%s\n%s\n%s\n<!-- trusts:begin -->\n' "$HEAD" "$ROW_ONE" "$ROW_TWO" \
        >"$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"is not the one"* ]]
}

@test "an end marker above the begin marker fails even when the table runs to the end of the page" {
    # Everything after the begin marker would otherwise be read as
    # the table, and a page ending on its last row would pass with
    # its markers the wrong way round.
    root=$(planted_repo)
    printf '# Sources\n\n<!-- trusts:end -->\n\n<!-- trusts:begin -->\n%s\n%s\n%s\n' "$HEAD" "$ROW_ONE" "$ROW_TWO" \
        >"$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"the end marker is above the begin marker"* ]]
}

@test "the heading of the fifth column says found, not counted" {
    # Not every cell is a count: one is what a list served, and a
    # check kept on with no fault found says why. The old heading on
    # the page is a table the listing does not give.
    root=$(planted_repo)
    page_with "| Source | Check | Standing | Measurement | What was counted | Measured on |
|---|---|---|---|---|---|
$ROW_ONE
$ROW_TWO" >"$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"missing row: | Source | Check | Standing | Measurement | What was found | Measured on |"* ]]
}

@test "a trust file using the struct-update shorthand is caught, with its line" {
    root=$(planted_repo)
    printf 'pub const TRUSTS: Trusts = Trusts {\n    length: CHECKED,\n    ..other::TRUSTS\n};\n' \
        >"$root/backend/src/sources/alpha/trusts.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"two dots in a row"* ]]
    [[ "$output" == *"backend/src/sources/alpha/trusts.rs:3:"* ]]
}

@test "two dots anywhere in a trust file are refused, a comment included" {
    # The rule is a fixed string, so it cannot tell a comment from
    # code and does not try.
    root=$(planted_repo)
    printf '// see the other trusts..\npub const TRUSTS: Trusts = Trusts {\n    length: CHECKED,\n};\n' \
        >"$root/backend/src/sources/alpha/trusts.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/sources/alpha/trusts.rs:1:"* ]]
}

@test "a tree with no trust file fails rather than passing about nothing" {
    root=$(planted_repo)
    rm "$root/backend/src/sources/alpha/trusts.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"no trust file"* ]]
}

@test "a set of trusts written outside a trust file is caught" {
    # Where the no-shorthand rule does not look, a set of trusts may
    # not be written at all.
    root=$(planted_repo)
    printf 'pub static DESCRIPTOR: Descriptor = Descriptor {\n    trusts: Trusts {\n        length: CHECKED,\n    },\n};\n' \
        >"$root/backend/src/sources/alpha/mod.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"outside a trust file"* ]]
    [[ "$output" == *"backend/src/sources/alpha/mod.rs"* ]]
}

@test "a set of trusts written elsewhere in the backend is caught too" {
    root=$(planted_repo)
    mkdir -p "$root/backend/src/offer"
    printf 'fn lenient() -> Trusts {\n    Trusts { length: TRUSTED }\n}\n' \
        >"$root/backend/src/offer/plan.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer/plan.rs"* ]]
}

@test "a test file may build a set of trusts" {
    root=$(planted_repo)
    printf 'fn fake() -> Trusts {\n    Trusts { length: CHECKED }\n}\n' \
        >"$root/backend/src/sources/trusts_test.rs"
    printf 'const A: Trusts = Trusts { ..B };\n' \
        >"$root/backend/src/sources/alpha/descriptor_test.rs"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "the file that defines the types may not use the shorthand either" {
    # A set of trusts may be written there, so the no-shorthand rule
    # looks there too: a second set completed from a source's is the
    # borrowed declaration the rule exists to refuse.
    root=$(planted_repo)
    printf 'pub const LENIENT: Trusts = Trusts { ..alpha::TRUSTS };\n' \
        >>"$root/backend/src/sources/trusts.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"two dots in a row"* ]]
    [[ "$output" == *"backend/src/sources/trusts.rs:4:"* ]]
}

@test "a single trust written outside a trust file is caught" {
    # The order's own trust is one trust and no set. Written where the
    # no-shorthand rule does not look, its evidence could be completed
    # from another's.
    root=$(planted_repo)
    mkdir -p "$root/backend/src/offer"
    printf 'static FIRST: Trust = Trust::Trusted {\n    because: Evidence { study: "x", ..OTHER },\n};\n' \
        >"$root/backend/src/offer/plan.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"outside a trust file"* ]]
    [[ "$output" == *"backend/src/offer/plan.rs"* ]]
}

@test "a single checked trust written in a source's other files is caught" {
    root=$(planted_repo)
    printf 'static LENGTH: Trust = Trust::Checked {\n    because: MEASURED,\n};\n' \
        >"$root/backend/src/sources/alpha/mod.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"outside a trust file"* ]]
    [[ "$output" == *"backend/src/sources/alpha/mod.rs"* ]]
}

@test "a test file may build a single trust" {
    root=$(planted_repo)
    printf 'fn fake() -> Trust {\n    Trust::Trusted { because: EVIDENCE }\n}\n' \
        >"$root/backend/src/sources/trusts_test.rs"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "a trust listed twice is caught and named, whatever the page shows" {
    # The page carrying the line once is a second finding. The first
    # is the listing's, and it is the one a reader can act on.
    root=$(planted_repo)
    printf 'alpha\tlength\tchecked\ta count\t1 of 42 slots\t2026-12-06\n' \
        >>"$root/backend/src/sources/trusts.tsv"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"lists alpha's length twice (lines 1 and 3)"* ]]
}

@test "a trust listed twice with two standings is caught when the page agrees" {
    root=$(planted_repo)
    printf 'alpha\tlength\ttrusted\ta count\t1 of 42 slots\t2026-12-06\n' \
        >>"$root/backend/src/sources/trusts.tsv"
    page_with "$HEAD
$ROW_ONE
$ROW_TWO
| alpha | length | trusted | a count | 1 of 42 slots | 2026-12-06 |" >"$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"lists alpha's length twice (lines 1 and 3)"* ]]
}

# A backend tree the check cannot read whole is not searched: what a
# search of it found would not be all there is.
TREE_UNREAD='not every file under backend/src can be read'

@test "a listing that cannot be read is reported as that" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a file whatever its mode"
    root=$(planted_repo)
    chmod 000 "$root/backend/src/sources/trusts.tsv"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 644 "$root/backend/src/sources/trusts.tsv"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/source_trusts FAIL: $TREE_UNREAD"* ]]
    [[ "$output" == *"backend/src/sources/trusts.tsv"* ]]
    [[ "$output" != *"a search failed"* ]]
}

@test "a listing that cannot be reached is not called missing and nothing more" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a directory whatever its mode"
    root=$(planted_repo)
    chmod 000 "$root/backend"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 755 "$root/backend"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/source_trusts FAIL: backend/src/sources/trusts.tsv is missing or cannot be reached"* ]]
}

@test "a page that cannot be read is reported as that, not as missing its markers" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a file whatever its mode"
    root=$(planted_repo)
    chmod 000 "$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 644 "$root/docs/sources.md"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/source_trusts FAIL: docs/sources.md cannot be read"* ]]
    [[ "$output" != *"must carry"* ]]
}

@test "a page that cannot be reached is not called missing and nothing more" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a directory whatever its mode"
    root=$(planted_repo)
    chmod 000 "$root/docs"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 755 "$root/docs"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/source_trusts FAIL: docs/sources.md is missing or cannot be reached"* ]]
}

@test "a trust file that cannot be read is reported as that, not as carrying two dots" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a file whatever its mode"
    root=$(planted_repo)
    chmod 000 "$root/backend/src/sources/alpha/trusts.rs"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 644 "$root/backend/src/sources/alpha/trusts.rs"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/source_trusts FAIL: $TREE_UNREAD"* ]]
    [[ "$output" != *"two dots"* ]]
    [[ "$output" != *"could not run"* ]]
}

@test "a backend file that cannot be read is reported as that, and not as a trust written elsewhere" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a file whatever its mode"
    root=$(planted_repo)
    mkdir -p "$root/backend/src/commands"
    printf 'fn play() {}\n' >"$root/backend/src/commands/locked.rs"
    chmod 000 "$root/backend/src/commands/locked.rs"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 644 "$root/backend/src/commands/locked.rs"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/source_trusts FAIL: $TREE_UNREAD"* ]]
    [[ "$output" != *"is written outside a trust file"* ]]
    [[ "$output" != *"could not run"* ]]
}

@test "a backend directory that cannot be read stops the check the same way" {
    # Not every grep's exit status says it passed over a directory it
    # could not open. busybox's does not, and a set of trusts written
    # inside the directory would then pass.
    [ "$(id -u)" -ne 0 ] || skip "root reads a directory whatever its mode"
    root=$(planted_repo)
    mkdir -p "$root/backend/src/commands"
    printf 'const T: Trusts = Trusts {\n};\n' >"$root/backend/src/commands/play.rs"
    chmod 000 "$root/backend/src/commands"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 755 "$root/backend/src/commands"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/source_trusts FAIL: $TREE_UNREAD"* ]]
}

@test "markers out of order are caught on a page with a NUL byte" {
    # A grep that takes the page for binary prints no line of it, and
    # the order of the markers would go unread.
    root=$(planted_repo)
    printf 'Some\0prose.\n\n<!-- trusts:end -->\n\n<!-- trusts:begin -->\n%s\n%s\n%s\n' \
        "$HEAD" "$ROW_ONE" "$ROW_TWO" >"$root/docs/sources.md"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"the end marker is above the begin marker"* ]]
}

# A `grep` that fails when one of its arguments is exactly
# `$STUB_FAILS_ON`, with status 2 or with `$STUB_STATUS`, and is the
# real one otherwise. It stands first on the PATH of the run that
# wants a search to fail.
failing_grep() {
    real=$(type -P grep)
    mkdir -p "$BATS_TEST_TMPDIR/stub"
    # The stand-in's own `$@` and `$arg`, written out as they are.
    # shellcheck disable=SC2016
    printf '#!/bin/sh\nfor arg in "$@"; do\n    [ "$arg" != "$STUB_FAILS_ON" ] || exit "${STUB_STATUS:-2}"\ndone\nexec %s "$@"\n' "$real" \
        >"$BATS_TEST_TMPDIR/stub/grep"
    chmod +x "$BATS_TEST_TMPDIR/stub/grep"
    printf '%s\n' "$BATS_TEST_TMPDIR/stub"
}

@test "a search of a trust file that fails stops the run" {
    root=$(planted_repo)
    stub=$(failing_grep)
    STUB_FAILS_ON=.. PATH="$stub:$PATH" ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/source_trusts FAIL: a search failed"* ]]
    [[ "$output" == *"  backend/src/sources/alpha/trusts.rs (grep status 2)"* ]]
    [[ "$output" != *"two dots"* ]]
}

@test "a search for the page's markers that fails stops the run" {
    # With no line number for a marker, their order cannot be told,
    # and markers out of order would pass.
    root=$(planted_repo)
    printf 'Some prose.\n\n<!-- trusts:end -->\n\n<!-- trusts:begin -->\n%s\n%s\n%s\n' \
        "$HEAD" "$ROW_ONE" "$ROW_TWO" >"$root/docs/sources.md"
    stub=$(failing_grep)
    STUB_FAILS_ON=-anFx PATH="$stub:$PATH" ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/source_trusts FAIL: a search failed"* ]]
    [[ "$output" == *"  for the markers in docs/sources.md"* ]]
}

@test "a count of the page's markers that fails stops the run" {
    root=$(planted_repo)
    stub=$(failing_grep)
    STUB_FAILS_ON=-cFx PATH="$stub:$PATH" ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/source_trusts FAIL: a search failed"* ]]
    [[ "$output" == *"  for the markers in docs/sources.md"* ]]
    [[ "$output" != *"must carry"* ]]
}

@test "a search for the page's markers that finds none after they were counted stops the run" {
    # Each marker was counted once, so a search that then finds no
    # line for one has failed, whatever status it gives.
    root=$(planted_repo)
    printf 'Some prose.\n\n<!-- trusts:end -->\n\n<!-- trusts:begin -->\n%s\n%s\n%s\n' \
        "$HEAD" "$ROW_ONE" "$ROW_TWO" >"$root/docs/sources.md"
    stub=$(failing_grep)
    STUB_STATUS=1 STUB_FAILS_ON=-anFx PATH="$stub:$PATH" ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/source_trusts FAIL: a search failed"* ]]
    [[ "$output" == *"  for the markers in docs/sources.md (grep status 1)"* ]]
}

@test "a tree reached through a symbolic link is read whole first like any other" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a file whatever its mode"
    root=$(planted_repo)
    mv "$root/backend/src" "$root/backend/real"
    ln -s real "$root/backend/src"
    chmod 000 "$root/backend/real/sources/alpha/trusts.rs"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 644 "$root/backend/real/sources/alpha/trusts.rs"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/source_trusts FAIL: $TREE_UNREAD"* ]]
    [[ "$output" != *"a search failed"* ]]
}

@test "a path with a tab in it is refused as the names check refuses it" {
    # A tab does this check no harm. It is refused so that the two
    # checks refuse the same paths.
    root=$(planted_repo)
    mkdir -p "$root/backend/src/commands"
    printf 'fn play() {}\n' >"$root/backend/src/commands/$(printf 'play\tx.rs')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/source_trusts FAIL: a path under backend/src carries a tab or a line break"* ]]
}

@test "a path with a line break in it is refused, since the check reads paths a line at a time" {
    # Read a line at a time, the file below is two paths, and each is
    # one where a trust may be written.
    root=$(planted_repo)
    mkdir -p "$root/backend/src/a_test.rs
backend/src/sources/x"
    printf 'const T: Trusts = Trusts {\n    ..OTHER\n};\n' >"$root/backend/src/a_test.rs
backend/src/sources/x/trusts.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/source_trusts FAIL: a path under backend/src carries a tab or a line break"* ]]
}

@test "a search of the backend that fails stops the run" {
    root=$(planted_repo)
    stub=$(failing_grep)
    STUB_FAILS_ON=-rlF PATH="$stub:$PATH" ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/source_trusts FAIL: a search failed"* ]]
    [[ "$output" == *"  under backend/src (grep status 2)"* ]]
}

@test "the shorthand in a trust file with a NUL byte is caught" {
    # A grep that takes such a file for binary prints no line of it.
    root=$(planted_repo)
    printf '// a\0b\npub const TRUSTS: Trusts = Trusts {\n    ..OTHER\n};\n' \
        >"$root/backend/src/sources/alpha/trusts.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/sources/alpha/trusts.rs:3:"* ]]
}
