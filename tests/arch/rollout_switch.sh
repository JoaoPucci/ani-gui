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
# Architectural invariant: the video sources' rollout switch is read
# in one place.
#
# The app finds video one of two ways, and one flag chooses between
# them. `backend/src/offer/mode.rs` declares that flag and holds the
# one function that turns it into the mode a request runs in. An
# entry point asks that function and branches on what it is handed.
# If an entry point read the flag itself, two places would decide the
# mode, and one request could run half the released way and half the
# new one. So the switch stays named where it is declared, listed and
# tested, and nowhere else.
#
# Every rule is a fixed string that a grep finds or does not, per the
# AGENTS.md rule on how these checks may read source. A text is
# matched as it is written, upper and lower case told apart, anywhere
# in a line: code, comment, string or part of a longer word.
#
#   1. `backend/src/offer/mode.rs` exists, carries the text
#      `pub const VIDEO_SOURCES: FlagDecl` on exactly one line, and
#      carries the text `name: "video_sources"`. Without that the
#      rules below would look for two texts no file holds, and every
#      tree would pass.
#   2. Under `backend/src`, the text `VIDEO_SOURCES` appears only in
#        - `backend/src/offer/mode.rs`, and the files named
#          `mode_*.rs` in the same directory and no deeper, where its
#          tests sit,
#        - `backend/src/flags/mod.rs`, whose list of declared flags
#          has to name every flag,
#        - `backend/src/flags/matrix.rs`, whose cases hold each
#          declared flag to a test at each value.
#      Test files are held like any other file: a test elsewhere
#      takes its flags from the helper the mode file gives it.
#   3. Under `backend/src`, the text `video_sources`, the name the
#      flags file spells the switch by, appears only in the files of
#      rule 2 and in test files (`*_test.rs`), which pin what the
#      flags file and the window carry.
#
# Before anything is searched, `backend/src` is read whole. A tree
# that is missing, or one with a file or a directory under it that
# cannot be read, fails the run there: what a search of it found
# would not be all it holds. So does a path under it with a line
# break, a tab or a colon in it. The check reads the lines a search
# prints, each starting with its path and a colon. A line break in a
# path would be read as another line, and a path with a colon would
# be cut at it: `offer/mode.rs:x/play.rs` would be taken for the mode
# file, and `a_test.rs:b.rs` for a test. A tab is refused with them
# so that this check refuses every path `tests/arch/provider_names.sh`
# does. Every grep the check runs keeps its exit status, and one
# that exits above 1 stops the run as a search that failed.
#
# Rules 2 and 3 err on the strict side. Their texts are refused in a
# comment as in code, and inside any longer word: a function or a
# module named `video_sources` in shipped code fails rule 3 without
# reading anything.
#
# Deliberately not covered, and said so:
#   - whether an entry point asks for its mode at all, or asks once.
#     This says where the switch is named, not that anything branches
#     on the mode. Each entry point's own tests hold its two branches;
#   - what the two flags files do with the constant. The list and the
#     matrix are excused whole, so a function in either that read the
#     switch would pass. They are two short files, and that is
#     review's;
#   - a file named `mode_*.rs` beside the mode file that is not one of
#     its tests. The name excuses it whatever it holds, so shipped
#     code that read the switch from a file named that way would
#     pass;
#   - the switch reached under another name: an alias
#     (`use crate::offer::mode::VIDEO_SOURCES as S`) written in an
#     excused file and used from elsewhere, a re-export of the mode
#     file's constant under a new name, or a name assembled at run
#     time and handed to `Resolved::get`;
#   - a test that reads the switch by its name. Rule 3 lets every
#     `*_test.rs` spell it, because the tests of the flags route have
#     to. A test that goes on to branch on it is review's;
#   - anything outside `backend/src`: the integration tests under
#     `backend/tests`, the Electron shell, and `frontend/src`, where a
#     page reads the switch through `flagOn` by its name and no
#     constant exists to hold it to;
#   - a symbolic link. GNU grep does not follow one under
#     `backend/src`, and the reading before the searches does not
#     either. `backend/src` itself, where it is a link, is followed
#     by both;
#   - what follows a NUL byte on its own line. A file grep would take
#     for binary is read as text, and a grep may still stop reading a
#     line at that byte.
# A green run means the mode file declares the switch, and no file
# under `backend/src` outside the ones above names it.

set -eu

REPO_ROOT="${ARCH_REPO_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$REPO_ROOT"

TREE=backend/src
MODE=backend/src/offer/mode.rs
LIST=backend/src/flags/mod.rs
MATRIX=backend/src/flags/matrix.rs
CONSTANT=VIDEO_SOURCES
NAME=video_sources
DECLARATION="pub const $CONSTANT: FlagDecl"
NAMED="name: \"$NAME\""

failed=0
fail() {
    printf 'arch/rollout_switch FAIL: %s\n' "$1" >&2
    failed=1
}

# --- what is searched can be read ----------------------------------

# A search says what a tree holds only if all of it was read. Reading
# every file once, here, is how that is known: `find` fails on a
# directory it cannot open and `cat` on a file it cannot read. A
# grep's exit status does not always carry that.
if [ ! -d "$TREE" ]; then
    fail "$TREE is missing or cannot be reached: the check would pass about nothing there"
    exit 1
fi
# `-H`: a tree that is itself a symbolic link is read, as a grep that
# is handed it searches it.
if ! unread=$(find -H "$TREE" -type f -exec cat {} + 2>&1 >/dev/null); then
    fail "not every file under $TREE can be read, so a search of it would not say what it holds:"
    printf '%s\n' "$unread" | sed 's/^/  /' >&2
    exit 1
fi
tab=$(printf '\t')
nl='
'
if [ -n "$(find -H "$TREE" -name "*[$tab$nl:]*")" ]; then
    fail "a path under $TREE carries a line break, a tab or a colon. The check reads the lines a search prints, each starting with its path and a colon, so a path that carries a line break would be read as another line and one that carries a colon would be cut at it, and a tab is refused as tests/arch/provider_names.sh refuses it"
    exit 1
fi

# --- 1. the mode file declares the switch --------------------------

if [ ! -f "$MODE" ]; then
    fail "$MODE is missing or cannot be reached: it declares the switch and holds the one function that reads it"
    exit 1
fi

# How many lines of the mode file carry the text `$1`, or `error`
# when the search failed.
lines_in_mode() {
    count=0
    count=$(grep -acF -e "$1" "$MODE") || [ "$?" -eq 1 ] || count=error
    printf '%s\n' "$count"
}

declared=$(lines_in_mode "$DECLARATION")
named=$(lines_in_mode "$NAMED")
if [ "$declared" = error ] || [ "$named" = error ]; then
    fail 'a search failed, so what this run found is not all there is:'
    printf '  of %s\n' "$MODE" >&2
    exit 1
fi
if [ "$declared" != 1 ]; then
    fail "$MODE does not declare the switch: the text \"$DECLARATION\" is on $declared line(s), and one is what makes it the switch's one declaration"
    exit 1
fi
if [ "$named" = 0 ]; then
    fail "$MODE does not give the switch the name \"$NAME\": the text '$NAMED' is not in it, so the name this check looks for elsewhere is one no file spells"
    exit 1
fi

# --- 2 and 3: where the switch may be named ------------------------

# Whether `$1` is a path the constant may be named in.
excused() {
    case "$1" in
        "$MODE" | "$LIST" | "$MATRIX") return 0 ;;
        backend/src/offer/mode_*.rs)
            # The mode's test files, in its directory and no deeper:
            # the pattern alone would also take a file under a
            # directory whose name starts the same way.
            case "${1#backend/src/offer/}" in
                */*) ;;
                *) return 0 ;;
            esac
            ;;
        *) ;;
    esac
    return 1
}

# The lines under the tree that carry the text `$1`, each as
# `path:line:text`, leaving out the files the constant may be named
# in and, when `$2` is `tests`, every test file. A grep that failed
# is one line, `!failed<TAB>status`, which no found line starts
# with. `-a`: a file grep takes for binary is read as text all the
# same, or none of its lines would be printed.
named_elsewhere() {
    status=0
    found=$(grep -arnF -e "$1" "$TREE") || status=$?
    if [ "$status" -gt 1 ]; then
        printf '!failed\t%s\n' "$status"
        return 0
    fi
    printf '%s\n' "$found" |
        while IFS= read -r line; do
            [ -n "$line" ] || continue
            path=${line%%:*}
            excused "$path" && continue
            if [ "$2" = tests ]; then
                case "$path" in
                    *_test.rs) continue ;;
                    *) ;;
                esac
            fi
            printf '  %s\n' "$line"
        done
}

# Stop the run on a search that failed.
stop_if_the_search_failed() {
    case "$1" in
        '!failed'*)
            fail 'a search failed, so what this run found is not all there is:'
            printf '  under %s (grep status %s)\n' "$TREE" "${1#*"$tab"}" >&2
            exit 1
            ;;
        *) ;;
    esac
}

by_constant=$(named_elsewhere "$CONSTANT" all)
stop_if_the_search_failed "$by_constant"
if [ -n "$by_constant" ]; then
    fail "the rollout switch ($CONSTANT) is named outside $MODE, the mode_*.rs files beside it, $LIST and $MATRIX:"
    printf '%s\n' "$by_constant" >&2
    printf '  An entry point asks offer::mode::of for its mode and branches on that. A test takes its flags from the helper in %s.\n' "$MODE" >&2
fi

by_name=$(named_elsewhere "$NAME" tests)
stop_if_the_search_failed "$by_name"
if [ -n "$by_name" ]; then
    fail "shipped code spells the rollout switch by the name the flags file spells it (\"$NAME\"), outside the files that may name it:"
    printf '%s\n' "$by_name" >&2
    printf '  Only a test (*_test.rs) pins that name. Shipped code reads the mode from offer::mode::of.\n' >&2
fi

if [ "$failed" -ne 0 ]; then
    exit 1
fi
printf 'arch/rollout_switch: ok\n'
exit 0
