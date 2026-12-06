#!/bin/sh

# Advisories that `-o all` enables and that do not apply to a script
# whose job is to inspect this repository and report what it finds:
#
#   SC2310 — functions are called in `if` and `||` conditions on
#       purpose, so a failing check reports rather than aborting the run
#   SC2312 — command substitutions are read for their text, and a
#       failure arrives as an empty result that the assertion catches
#
# shellcheck disable=SC2310,SC2312
# Architectural invariant: every trust a video source declares is on
# the documented table, and a trust is only ever written out in full.
#
# A video source is checked or trusted for each check that can run on
# its files, and the choice carries the measurement it rests on
# (`backend/src/sources/trusts.rs`). The rule is that nobody is
# trusted by omission, and that a changed trust is something a
# reviewer reads. Three places carry a trust: the declaration in the
# source's own `trusts.rs`, its line in `backend/src/sources/trusts.tsv`,
# and its row in `docs/sources.md`. `cargo test` holds the first two
# to each other by rendering the declarations. This file holds the
# rest.
#
# What is asserted, each a constraint on a file with a declared
# format or a fixed string that is found or is not, per the AGENTS.md
# rule on how these checks may read source:
#
#   1. `trusts.tsv` exists and is not empty. Every line has six
#      fields separated by tabs, none empty and none carrying a table
#      bar; the third is `checked` or `trusted`; the sixth is a date
#      written YYYY-MM-DD.
#   2. `docs/sources.md` has each of the two markers once, on a line
#      of its own, and the lines between them are exactly the table
#      built from the listing: the header, the rule, and one row per
#      line, `| a | b | c | d | e | f |`, in the listing's order.
#   3. No trust file (`backend/src/sources/*/trusts.rs`) contains two
#      dots in a row, which is how the struct-update shorthand is
#      written. At least one trust file exists.
#   4. The text `Trusts {` appears in `backend/src` only in a trust
#      file, in `backend/src/sources/trusts.rs`, which defines the
#      type, and in test files (`*_test.rs`). So a set of trusts is
#      written out only where rule 3 looks.
#
# Deliberately not covered, and said so:
#   - whether a row's words are true. This proves that the page shows
#     what the listing says, not that the measurement happened or
#     says what the row claims;
#   - whether the listing matches the declarations in code. The
#     listing test in `backend/src/sources/trusts_test.rs` does that,
#     by running the registry;
#   - how old a date is;
#   - a set of trusts built without the text of rule 4: through an
#     alias of the type, or as `Self {` in a function added to the
#     type's own file. Rule 3 is a fixed string, so it also refuses
#     two dots in a comment or a range in a trust file, which is the
#     direction it is meant to err in;
#   - a `Default` or a `Clone` for the types. A guard in
#     `trusts_test.rs` stops compiling if either appears.
# A green run means the page's table is the listing and that no trust
# file uses the shorthand.

set -eu

REPO_ROOT="${ARCH_REPO_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$REPO_ROOT"

LISTING=backend/src/sources/trusts.tsv
PAGE=docs/sources.md
DEFINITION=backend/src/sources/trusts.rs
BEGIN='<!-- trusts:begin -->'
END='<!-- trusts:end -->'
HEAD_ROW='| Source | Check | Standing | Measurement | What was counted | Measured on |'
RULE_ROW='|---|---|---|---|---|---|'

failed=0
fail() {
    printf 'arch/source_trusts FAIL: %s\n' "$1" >&2
    failed=1
}

# --- 1. the listing ------------------------------------------------

if [ ! -f "$LISTING" ]; then
    fail "$LISTING is missing: the trusts every source declares are listed there"
    exit 1
fi
if [ ! -s "$LISTING" ]; then
    fail "$LISTING is empty: a build with sources declares at least one trust"
    exit 1
fi

# One complaint per malformed line, naming the line. The file's
# format is declared, so splitting it on tabs is reading it, not
# guessing at it.
malformed=$(
    awk -F '\t' '
        NF != 6 { printf "line %d has %d fields, not six\n", NR, NF; next }
        {
            for (i = 1; i <= 6; i++) {
                if ($i == "") printf "line %d: field %d is empty\n", NR, i
                if (index($i, "|") > 0) printf "line %d: field %d carries a table bar\n", NR, i
            }
            if ($3 != "checked" && $3 != "trusted")
                printf "line %d: the standing is \"%s\", neither checked nor trusted\n", NR, $3
            if ($6 !~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]$/)
                printf "line %d: a %s line has no YYYY-MM-DD date (\"%s\")\n", NR, $3, $6
        }
    ' "$LISTING"
)
if [ -n "$malformed" ]; then
    fail "$LISTING is not in its declared format:"
    printf '%s\n' "$malformed" >&2
fi

# --- 2. the documented table ---------------------------------------

expected=$(
    printf '%s\n%s\n' "$HEAD_ROW" "$RULE_ROW"
    awk -F '\t' 'NF == 6 { printf "| %s | %s | %s | %s | %s | %s |\n", $1, $2, $3, $4, $5, $6 }' "$LISTING"
)

# How many lines of the page are exactly `$1`.
whole_lines() {
    count=0
    count=$(grep -cFx -e "$1" "$PAGE") || [ "$?" -eq 1 ] || count=error
    printf '%s\n' "$count"
}

if [ ! -f "$PAGE" ]; then
    fail "$PAGE is missing: it carries the table of declared trusts"
else
    begins=$(whole_lines "$BEGIN")
    ends=$(whole_lines "$END")
    if [ "$begins" != 1 ] || [ "$ends" != 1 ]; then
        fail "$PAGE must carry \"$BEGIN\" and \"$END\" once each, each on a line of its own (found $begins and $ends)"
    else
        # The lines strictly between the two markers. An end marker
        # above the begin marker leaves this empty, which then fails
        # the comparison below.
        actual=$(
            awk -v begin="$BEGIN" -v end="$END" '
                $0 == end { inside = 0 }
                inside { print }
                $0 == begin { inside = 1 }
            ' "$PAGE"
        )
        if [ "$actual" != "$expected" ]; then
            fail "the table between the markers in $PAGE is not the one $LISTING gives"
            missing=$(
                printf '%s\n' "$expected" |
                    while IFS= read -r row; do
                        printf '%s\n' "$actual" | grep -qFx -e "$row" ||
                            printf '  missing row: %s\n' "$row"
                    done
            )
            unexpected=$(
                printf '%s\n' "$actual" |
                    while IFS= read -r row; do
                        printf '%s\n' "$expected" | grep -qFx -e "$row" ||
                            printf '  row the listing does not give: %s\n' "$row"
                    done
            )
            [ -z "$missing" ] || printf '%s\n' "$missing" >&2
            [ -z "$unexpected" ] || printf '%s\n' "$unexpected" >&2
            if [ -z "$missing" ] && [ -z "$unexpected" ]; then
                printf '  the rows are the same and their order is not: the table follows the listing line for line\n' >&2
            fi
        fi
    fi
fi

# --- 3. no shorthand in a trust file -------------------------------

trust_files=$(find backend/src/sources -mindepth 2 -type f -name trusts.rs | sort)
if [ -z "$trust_files" ]; then
    fail 'no trust file (backend/src/sources/*/trusts.rs) exists: the check would pass about nothing'
fi
shorthand=$(
    printf '%s\n' "$trust_files" |
        while IFS= read -r file; do
            [ -n "$file" ] || continue
            status=0
            hits=$(grep -nF -e '..' "$file") || status=$?
            if [ "$status" -gt 1 ]; then
                printf '  %s: grep could not run (status %s)\n' "$file" "$status"
            elif [ -n "$hits" ]; then
                printf '%s\n' "$hits" |
                    while IFS= read -r hit; do
                        printf '  %s:%s\n' "$file" "$hit"
                    done
            fi
        done
)
if [ -n "$shorthand" ]; then
    fail 'a trust file carries two dots in a row. A set of trusts writes every field: no struct-update shorthand, and no range or ellipsis either, so that a fixed string can hold the rule:'
    printf '%s\n' "$shorthand" >&2
fi

# --- 4. a set of trusts is written out only in a trust file --------

status=0
named=$(grep -rlF -e 'Trusts {' backend/src) || status=$?
if [ "$status" -gt 1 ]; then
    fail "grep could not run over backend/src (status $status)"
fi
elsewhere=$(
    printf '%s\n' "$named" |
        while IFS= read -r file; do
            case "$file" in
                '') ;;
                "$DEFINITION") ;;
                backend/src/sources/*/trusts.rs) ;;
                *_test.rs) ;;
                *) printf '  %s\n' "$file" ;;
            esac
        done
)
if [ -n "$elsewhere" ]; then
    fail 'a set of trusts ("Trusts {") is written outside a trust file (backend/src/sources/*/trusts.rs), where the no-shorthand rule does not look:'
    printf '%s\n' "$elsewhere" >&2
fi

if [ "$failed" -ne 0 ]; then
    exit 1
fi
printf 'arch/source_trusts: ok\n'
exit 0
