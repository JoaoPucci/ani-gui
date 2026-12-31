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
# Architectural invariant: every key family the video sources keep in
# the cache is declared in `backend/src/cache/families.rs`, and the
# registry the launch's reclaim reads lists it.
#
# The reclaim (`backend/src/cache/reclaim.rs`) deletes, at every
# launch, each row whose key no family in `families::live()` holds. A
# family whose prefix is spelled where its rows are written, or
# declared in `families.rs` and left out of `live()`, is therefore
# kept for one session and deleted at the next launch: the video
# sources' health, their notes, the dub check's findings and a
# listing's memory are all cache rows of that kind.
#
# What held this before the check:
#   - `backend/src/cache/families_test.rs` asserts that a key from
#     each of a sample of builders is declared, that no family is
#     declared at two versions and that no family holds another's
#     keys;
#   - `backend/src/cache/families_guard.rs` makes every cache read
#     and write the app's own code makes in a test build fail when no
#     family declares its key.
# The guard sees only the writes a case reaches, and nothing asserted
# that a prefix declared in `families.rs` is one `live()` lists. This
# check is that half, and the other: that the sources take their
# prefixes from `families.rs` rather than spelling them.
#
# Every rule reads text, per the AGENTS.md rule on how these checks
# may read source: fixed strings, and lines at column zero in the
# shape rustfmt gives them.
#
#   1. Under `backend/src/sources`, in every `.rs` file but those
#      named `*_test.rs`, none of these texts appears: `:v` followed
#      by a digit, the version every versioned family's prefix
#      carries (`source-note:v1:`), and `"source-`, how a string
#      that names one of the sources' families opens. Each is matched
#      anywhere in a line, code, comment or string. The `*_test.rs`
#      files are the repository's test modules, which spell earlier
#      versions' keys on purpose to seed the rows the reclaim is for.
#      An inline `#[cfg(test)]` module is read like the rest of its
#      file: a grep cannot tell where one ends.
#   2. In `families.rs`, every family declared at column zero as
#      `pub(crate) const NAME: …` or as
#      `pub(crate) fn NAME() -> String {` is named, as a whole word,
#      on exactly one line of the body of `live()`: the lines after
#      the column-zero line `pub fn live() -> Vec<Family> {` up to the
#      next `}` at column zero. A `const` or a `static` declared at
#      column zero in another shape fails the run as one the check
#      cannot read, and so does any other function at column zero
#      (`pub fn NAME() -> String`, one returning `&'static str`, one
#      with an argument) unless the check's own list of functions
#      that declare no family names it: `title_match_at`, which
#      names earlier versions, and `live`, `fate` and `declared`, the
#      registry and its readers. A name on that list that is no
#      longer declared fails too.
#
# A file under the sources that cannot be read, a `families.rs` or a
# `live()` that is not there, and a grep that exits above 1 each stop
# the run: what was found would not be all there is.
#
# Deliberately not covered, and said so:
#   - a family of the sources spelled without a version and without
#     the `source-` opening, or assembled at run time
#     (`concat!("source", "-x:")`, a version formatted into the
#     text). Rule 1 refuses the two shapes every family of theirs has
#     had, not every way to write one;
#   - a prefix the sources take from another module than
#     `families.rs`, which spells it in its turn. Outside the sources
#     rule 1 does not read;
#   - that the line of `live()` which names a family puts it in the
#     list, rather than in a comment or a condition. Rustfmt lays the
#     list out one name to a line, and a word on a line is all the
#     check reads;
#   - whether the family is declared as read past its lifetime when a
#     reader takes its rows whatever their age. That is
#     `families.rs`'s own documentation and review's job;
#   - a family declared away from column zero, in an `impl` block or
#     a nested module: rule 2 reads column zero only.
# A green run means that no Rust file of the sources but a test file
# spells a versioned or `source-` key prefix, and that every family
# `families.rs` declares in the two shapes above is named once in
# `live()`.

set -eu

REPO_ROOT="${ARCH_REPO_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$REPO_ROOT"

SOURCES=backend/src/sources
FAMILIES=backend/src/cache/families.rs
LIVE_OPENS='pub fn live() -> Vec<Family> {'
# The functions at column zero in families.rs that declare no family:
# the registry itself and its readers, and the title matches at a
# version other than the current, which live() must not list.
NOT_FAMILIES='title_match_at live fate declared'

failed=0
fail() {
    printf 'arch/cache_families FAIL: %s\n' "$1" >&2
    failed=1
}

# --- what is searched can be read ----------------------------------

if [ ! -d "$SOURCES" ]; then
    fail "$SOURCES is missing or cannot be reached: rule 1 would pass about nothing there"
    exit 1
fi
if [ ! -f "$FAMILIES" ] || [ ! -r "$FAMILIES" ]; then
    fail "$FAMILIES is missing or cannot be read: it declares the families, and rule 2 reads it"
    exit 1
fi
if ! unread=$(find "$SOURCES" -type f -exec cat {} + 2>&1 >/dev/null); then
    fail "not every file under $SOURCES can be read, so a search of it would not say what it holds:"
    printf '%s\n' "$unread" | sed 's/^/  /' >&2
    exit 1
fi
nl='
'
if [ -n "$(find "$SOURCES" -name "*[$nl]*")" ]; then
    fail "a path under $SOURCES carries a line break. The check reads paths a line at a time, so it would take the path for another"
    exit 1
fi

# --- rule 1: the sources spell no key prefix -----------------------

TEXTS='-e :v0 -e :v1 -e :v2 -e :v3 -e :v4 -e :v5 -e :v6 -e :v7 -e :v8 -e :v9'
status=0
# shellcheck disable=SC2086 # TEXTS is split into its -e arguments on purpose
files=$(grep -rlF $TEXTS -e '"source-' "$SOURCES") || status=$?
if [ "$status" -gt 1 ]; then
    fail "a search failed, so what this run found is not all there is: under $SOURCES (grep status $status)"
    exit 1
fi
# Each file is judged by its path first and searched on its own after,
# so the text of a line is never read for a path.
spelled=$(
    printf '%s\n' "$files" |
        while IFS= read -r file; do
            case "$file" in
                '' | *_test.rs) continue ;;
                *.rs) ;;
                *) continue ;;
            esac
            status=0
            # shellcheck disable=SC2086 # as above
            lines=$(grep -nF $TEXTS -e '"source-' "$file") || status=$?
            if [ "$status" -gt 1 ]; then
                printf '!failed\tin %s (grep status %s)\n' "$file" "$status"
                continue
            fi
            printf '%s\n' "$lines" |
                while IFS= read -r line; do
                    printf '  %s:%s\n' "$file" "$line"
                done
        done
)
broken=$(printf '%s\n' "$spelled" | awk -F '\t' '$1 == "!failed" { print $2 }')
if [ -n "$broken" ]; then
    fail 'a search failed, so what this run found is not all there is:'
    printf '%s\n' "$broken" | sed 's/^/  /' >&2
    exit 1
fi
if [ -n "$spelled" ]; then
    fail "a video source spells a cache key prefix. Take it from $FAMILIES, as a const that families::live() lists:"
    printf '%s\n' "$spelled" >&2
fi

# --- rule 2: every family declared is listed -----------------------

status=0
opens=$(grep -cFx -e "$LIVE_OPENS" "$FAMILIES") || status=$?
if [ "$status" -gt 1 ]; then
    fail "a search failed, so what this run found is not all there is: in $FAMILIES (grep status $status)"
    exit 1
fi
if [ "$opens" -ne 1 ]; then
    fail "$FAMILIES opens live() on $opens line(s) as \`$LIVE_OPENS\`: rule 2 reads the body of exactly one"
    exit 1
fi
# The body: the lines after the opening line, up to the first `}` at
# column zero. The opening is compared whole, as a fixed string.
body=$(awk -v opens="$LIVE_OPENS" '
    inside && $0 == "}" { exit }
    inside { print }
    $0 == opens { inside = 1 }
' "$FAMILIES")
if [ -z "$body" ]; then
    fail "live() in $FAMILIES has no body the check can read: it ends at the first \`}\` at column zero"
    exit 1
fi

# The declarations, by the fixed text that opens each line. Anything
# else at column zero that declares a const or a static is refused:
# the check would not know its name.
declared=''
odd=''
seen_not_families=''
while IFS= read -r line || [ -n "$line" ]; do
    name=''
    case "$line" in
        'pub(crate) const '*)
            rest=${line#'pub(crate) const '}
            name=${rest%%:*}
            ;;
        'pub(crate) fn '*'() -> String {')
            rest=${line#'pub(crate) fn '}
            name=${rest%%'()'*}
            ;;
        'const '* | 'static '* | 'pub const '* | 'pub static '* | 'pub(crate) static '* | \
            'pub(super) const '* | 'pub(super) static '* | 'pub(self) const '* | 'pub(self) static '* | \
            'pub(in '*') const '* | 'pub(in '*') static '*)
            odd="$odd$nl  $line"
            continue
            ;;
        'fn '* | 'pub fn '* | 'pub('*') fn '* | 'pub('*') const fn '* | \
            'async fn '* | 'pub async fn '* | 'pub('*') async fn '* | 'unsafe fn '* | 'pub unsafe fn '* | \
            'pub('*') unsafe fn '*)
            # Any other function at column zero is one of the module's
            # own, named on the list, or refused: it may be a family
            # declared in a shape rule 2 does not read.
            rest=${line#*fn }
            fn_name=${rest%%[(<]*}
            case " $NOT_FAMILIES " in
                *" $fn_name "*) seen_not_families="$seen_not_families $fn_name" ;;
                *) odd="$odd$nl  $line" ;;
            esac
            continue
            ;;
        *) continue ;;
    esac
    case "$name" in
        '' | *[!A-Za-z0-9_]*)
            odd="$odd$nl  $line"
            continue
            ;;
        *) ;;
    esac
    declared="$declared$nl$name"
done <"$FAMILIES"
if [ -n "$odd" ]; then
    fail "$FAMILIES declares something at column zero in a shape the check cannot read a name from, or a function NOT_FAMILIES does not name:$odd"
fi
for name in $NOT_FAMILIES; do
    case " $seen_not_families " in
        *" $name "*) ;;
        *) fail "NOT_FAMILIES in this check names $name, which $FAMILIES no longer declares at column zero: take it off" ;;
    esac
done
if [ -z "$declared" ]; then
    fail "$FAMILIES declares no family in a shape the check reads, so rule 2 would pass about nothing"
    exit 1
fi

unlisted=''
for name in $declared; do
    status=0
    lines=$(printf '%s\n' "$body" | grep -cwF -e "$name") || status=$?
    if [ "$status" -gt 1 ]; then
        fail "a search failed, so what this run found is not all there is: for $name in live() (grep status $status)"
        exit 1
    fi
    if [ "$lines" -ne 1 ]; then
        unlisted="$unlisted$nl  $name is named on $lines line(s) of live()"
    fi
done
if [ -n "$unlisted" ]; then
    fail "a family $FAMILIES declares is not named exactly once in live(), so the launch's reclaim would delete its rows or the list says it twice:$unlisted"
fi

if [ "$failed" -ne 0 ]; then
    exit 1
fi
printf 'arch/cache_families: ok (%s families declared and listed)\n' \
    "$(printf '%s\n' "$declared" | awk 'NF { n++ } END { print n + 0 }')"
exit 0
