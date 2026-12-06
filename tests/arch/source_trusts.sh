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
#      written YYYY-MM-DD. No two lines share their first two fields:
#      a source's check is listed once.
#   2. `docs/sources.md` has each of the two markers once, on a line
#      of its own, the begin marker above the end marker, and the
#      lines between them are the table built
#      from the listing: the header, the rule, and one row per line,
#      `| a | b | c | d | e | f |`, in the listing's order, with
#      nothing before, between or among them. Blank lines just above
#      the end marker are let through.
#   3. No trust file (`backend/src/sources/*/trusts.rs`) contains two
#      dots in a row, which is how the struct-update shorthand is
#      written, and neither does `backend/src/sources/trusts.rs`,
#      which defines the types. At least one trust file exists.
#   4. The texts `Trusts {`, `Trust::Checked {` and `Trust::Trusted {`
#      appear in `backend/src` only in the files rule 3 looks at and
#      in test files (`*_test.rs`). So a set of trusts, or a single
#      trust, is written out in shipped code only where the shorthand
#      is refused.
#
# Deliberately not covered, and said so:
#   - whether a row's words are true. This proves that the page shows
#     what the listing says, not that the measurement happened or
#     says what the row claims;
#   - whether the listing matches the declarations in code. The
#     listing test in `backend/src/sources/trusts_test.rs` does that,
#     by running the registry;
#   - how the page renders. The lines are read, not the page: markers
#     and a table inside a fenced block, a comment or hidden markup
#     satisfy rule 2 and show a reader something else;
#   - the rest of the page. A second table outside the markers, or
#     prose that contradicts a row, is not read;
#   - whether a date is a day, and how old it is. Rule 1 holds the
#     shape, so 0000-00-00 passes here. The registry's tests
#     (`backend/src/sources/registry_test.rs`) refuse a declared
#     trust whose month or day is out of range;
#   - a trust built without the texts of rule 4: through an alias of
#     a type, after `use Trust::*`, or as `Self {` or `Self::Trusted {`
#     inside an `impl` of the types, in whatever file that is written;
#   - the texts written another way. They are matched as rustfmt
#     writes them, so `Trusts{` with no space is not found. The
#     formatting check holds that spacing, not this one;
#   - the evidence inside a trust. A trust file may name evidence
#     built in another file, shorthand and all. What it comes to is
#     on the listing either way, word for word;
#   - test files, which may build any trust any way: nothing a test
#     builds is a source's declaration;
#   - a symbolic link. Rule 3 does not list a trust file that is
#     one, though it reads the file that defines the types through
#     one, and for rule 4 GNU grep does not follow one under
#     `backend/src`. The reading before the searches does not follow
#     one either. `backend/src` itself, where it is a link, is
#     followed by both;
#   - what follows a NUL byte on its own line. Rules 2 and 3 read a
#     file grep would take for binary as text, and a grep may still
#     stop reading a line at that byte;
#   - a `Default` or a `Clone` for the types. A guard in
#     `trusts_test.rs` stops compiling if either appears;
#   - a source taking another source's whole declaration by name.
#     `tests/arch/provider_names.sh` refuses the plain ways of
#     writing that, as one source reaching into another's module, and
#     its header says which ways get past it. A borrowed trust is
#     still a line of the listing under the borrower's name.
# Rules 3 and 4 are fixed strings, and err on the strict side. Rule
# 3 also refuses two dots in a comment or a range in those files.
# Rule 4 also refuses its texts where no trust is being written: a
# function that returns `&Trusts {`, or a `match` arm on
# `Trust::Checked {`, outside those files. Code elsewhere reads a
# trust through its accessors.
# Before anything is searched, `backend/src` is read whole. A file or
# a directory under it that cannot be read fails the run there: what
# a search of it found would not be all it holds. So does a path
# under it with a line break in it, which rule 4 would read as two
# paths. A tab does this check no harm and is refused with it, so
# that this check and `tests/arch/provider_names.sh` refuse the same
# paths. The page is not read that way: it is one file, and one that
# cannot be read fails the run as that. The greps that count the
# page's markers, find their lines, search a trust file and search
# the backend keep their exit status, and one that fails stops the
# run as a search that failed. The two that pick out which rows
# differ run only once rule 2 has failed the run, and are not held:
# a failure of theirs changes which rows are named, not the result.
# A green run means the lines between the markers are the listing's
# table and that no file rule 3 looks at carries the shorthand.

set -eu

REPO_ROOT="${ARCH_REPO_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$REPO_ROOT"

LISTING=backend/src/sources/trusts.tsv
PAGE=docs/sources.md
DEFINITION=backend/src/sources/trusts.rs
BEGIN='<!-- trusts:begin -->'
END='<!-- trusts:end -->'
HEAD_ROW='| Source | Check | Standing | Measurement | What was found | Measured on |'
RULE_ROW='|---|---|---|---|---|---|'

failed=0
fail() {
    printf 'arch/source_trusts FAIL: %s\n' "$1" >&2
    failed=1
}

# --- what is searched can be read ----------------------------------

# A search says what a tree holds only if all of it was read. Reading
# every file once, here, is how that is known: `find` fails on a
# directory it cannot open and `cat` on a file it cannot read. A
# grep's exit status does not always carry that. GNU grep's does, and
# busybox's does not for a directory. What the two tools said names
# the path.
if [ -d backend/src ]; then
    # `-H`: a `backend/src` that is itself a symbolic link is read,
    # as a grep that is handed it searches it.
    if ! unread=$(find -H backend/src -type f -exec cat {} + 2>&1 >/dev/null); then
        fail 'not every file under backend/src can be read, so a search of it would not say what it holds:'
        printf '%s\n' "$unread" | sed 's/^/  /' >&2
        exit 1
    fi
    # Rule 4 reads the paths a search lists a line at a time, so a
    # path with a line break in it would be read as two. A tab is
    # refused with it, as the names check refuses both.
    nl='
'
    if [ -n "$(find -H backend/src -name "*[$(printf '\t')$nl]*")" ]; then
        fail 'a path under backend/src carries a tab or a line break. The check reads paths a line at a time, so a line break would split the path, and a tab is refused as tests/arch/provider_names.sh refuses it'
        exit 1
    fi
fi

# --- 1. the listing ------------------------------------------------

if [ ! -f "$LISTING" ]; then
    fail "$LISTING is missing or cannot be reached: the trusts every source declares are listed there"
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

# A source's check listed twice: one complaint per repeat, naming
# both lines.
twice=$(
    awk -F '\t' '
        NF != 6 { next }
        {
            key = $1 "\t" $2
            if (key in first)
                printf "%s'"'"'s %s twice (lines %d and %d)\n", $1, $2, first[key], NR
            else
                first[key] = NR
        }
    ' "$LISTING"
)
if [ -n "$twice" ]; then
    printf '%s\n' "$twice" |
        while IFS= read -r repeat; do
            printf 'arch/source_trusts FAIL: %s lists %s: a trust is listed once\n' "$LISTING" "$repeat" >&2
        done
    failed=1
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
    fail "$PAGE is missing or cannot be reached: it carries the table of declared trusts"
elif [ ! -r "$PAGE" ]; then
    fail "$PAGE cannot be read"
else
    begins=$(whole_lines "$BEGIN")
    ends=$(whole_lines "$END")
    if [ "$begins" = error ] || [ "$ends" = error ]; then
        fail 'a search failed, so what this run found is not all there is:'
        printf '  for the markers in %s\n' "$PAGE" >&2
        exit 1
    fi
    if [ "$begins" != 1 ] || [ "$ends" != 1 ]; then
        fail "$PAGE must carry \"$BEGIN\" and \"$END\" once each, each on a line of its own (found $begins and $ends)"
    else
        # The markers in order. With the end marker first, the lines
        # read below are everything after the begin marker, which on
        # a page that ends with its table is the table.
        # `-a`: a page grep takes for binary is read as text all the
        # same, or neither line would be printed.
        # Each marker was counted once above, so a search that does
        # not find it here has failed.
        status=0
        begin_at=$(grep -anFx -e "$BEGIN" "$PAGE") || status=$?
        end_at=$(grep -anFx -e "$END" "$PAGE") || status=$?
        if [ "$status" -ne 0 ]; then
            fail 'a search failed, so what this run found is not all there is:'
            printf '  for the markers in %s (grep status %s)\n' "$PAGE" "$status" >&2
            exit 1
        fi
        begin_at=${begin_at%%:*}
        end_at=${end_at%%:*}
        if [ "$end_at" -lt "$begin_at" ]; then
            fail "the end marker is above the begin marker in $PAGE (lines $end_at and $begin_at)"
        fi
        # The lines after the begin marker, up to the end marker.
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
            if [ -z "$missing" ] && [ -z "$unexpected" ] && [ -z "$twice" ]; then
                printf '  the rows are the same and their order is not: the table follows the listing line for line\n' >&2
            fi
        fi
    fi
fi

# --- 3. no shorthand where a trust is written ----------------------

trust_files=$(find backend/src/sources -mindepth 2 -type f -name trusts.rs | sort)
if [ -z "$trust_files" ]; then
    fail 'no trust file (backend/src/sources/*/trusts.rs) exists: the check would pass about nothing'
fi
# The search runs inside a command substitution, which cannot stop
# the run. A grep that failed is a line `!failed<TAB>where` in what
# it gives back, and the run stops on that line below. No line that
# was found starts that way.
shorthand=$(
    {
        printf '%s\n' "$trust_files"
        [ ! -f "$DEFINITION" ] || printf '%s\n' "$DEFINITION"
    } |
        while IFS= read -r file; do
            [ -n "$file" ] || continue
            status=0
            # `-a`: a file grep takes for binary is read as text all
            # the same, or none of its lines would be printed.
            hits=$(grep -anF -e '..' "$file") || status=$?
            if [ "$status" -gt 1 ]; then
                printf '!failed\t%s (grep status %s)\n' "$file" "$status"
            elif [ -n "$hits" ]; then
                printf '%s\n' "$hits" |
                    while IFS= read -r hit; do
                        printf '  %s:%s\n' "$file" "$hit"
                    done
            fi
        done
)
broken=$(printf '%s\n' "$shorthand" | awk -F '\t' '$1 == "!failed" { print $2 }')
if [ -n "$broken" ]; then
    fail 'a search failed, so what this run found is not all there is:'
    printf '%s\n' "$broken" | sed 's/^/  /' >&2
    exit 1
fi
if [ -n "$shorthand" ]; then
    fail 'a file that may write a trust carries two dots in a row. A trust writes every field: no struct-update shorthand, and no range or ellipsis either, so that a fixed string can hold the rule:'
    printf '%s\n' "$shorthand" >&2
fi

# --- 4. a trust is written out only where rule 3 looks -------------

status=0
named=$(grep -rlF -e 'Trusts {' -e 'Trust::Checked {' -e 'Trust::Trusted {' backend/src) || status=$?
if [ "$status" -gt 1 ]; then
    fail 'a search failed, so what this run found is not all there is:'
    printf '  under backend/src (grep status %s)\n' "$status" >&2
    exit 1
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
    fail 'a trust ("Trusts {", "Trust::Checked {" or "Trust::Trusted {") is written outside a trust file (backend/src/sources/*/trusts.rs), where the no-shorthand rule does not look:'
    printf '%s\n' "$elsewhere" >&2
fi

if [ "$failed" -ne 0 ]; then
    exit 1
fi
printf 'arch/source_trusts: ok\n'
exit 0
