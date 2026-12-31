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
# Architectural invariant: a file the backend keeps is saved through
# `backend/src/whole_file.rs`.
#
# That module replaces a file whole: the bytes go to a sidecar, the
# sidecar is synced and renamed over the file, and a sidecar a crash
# left behind is removed before the next write. A file opened for
# writing anywhere else gets none of that, and writing one that way
# is how a read-only temporary file a crash left behind came to
# refuse saves.
#
# The rule is fixed strings, per the AGENTS.md rule on how these
# checks may read source. These texts can open a file for writing:
#
#     fs::write(   File::create   File::options(   OpenOptions::new(
#
# `File::create` is matched without its parenthesis, so that every
# constructor named after it counts: `create(`, `create_new(` and
# `create_buffered(`, and one std adds later under the same name. The
# two builders open files for reading too, and a read-only use of
# them is counted like any other: the text does not say which it is.
# Each is matched anywhere in a line, code, comment or string, and
# inside a longer path: `std::fs::write(` and `tokio::fs::write(` both
# carry `fs::write(`, and the std and tokio forms of the others carry
# them whole. A line is counted once however many it holds.
#
# Where the rule reads: every `.rs` file under `backend/src`, except
#   - `backend/src/whole_file.rs`, the writer itself, and
#   - the files named `*_test.rs`. They are this repository's test
#     modules kept beside their code (`#[cfg(test)] #[path =
#     "…_test.rs"] mod …;`), which is also how the cache registry's
#     test guard tells a case from the app (`cache/families_guard.rs`).
#     Their writes are fixtures in temporary folders, not files the
#     app keeps.
# `backend/tests`, `backend/examples` and `backend/benches` are not
# read, for the same reason: they are test and tool targets, never
# part of the app.
#
# Inline `#[cfg(test)]` modules inside a file the rule reads are
# counted like the rest of that file. A grep cannot tell where such a
# module starts or ends, and this check does not try to: a file whose
# inline cases write fixtures carries them in its count, and moving
# those cases into a `*_test.rs` file lowers it.
#
# Outside the writer, a file names one of the texts only if it is on
# the list (`tests/arch/file_writers.allow`), on exactly as many
# lines as its entry says. The list only shrinks. It was seeded with
# every file that named one when the rule was written, and an entry
# is an exact count: one line more fails, and one fewer fails until
# the entry is lowered, so a count cannot drift down and creep back
# up. An entry for the writer, for a `*_test.rs` file or for a file
# that is not there fails as needless.
#
# Before anything is searched, the tree is read whole. A file or a
# directory under it that cannot be read fails the run there, as does
# a path with a tab or a line break in it, which the check would take
# for another path. Every grep keeps its exit status, and one above 1
# stops the run as a search that failed.
#
# Deliberately not covered, and said so:
#   - a writer reached under another name: `use std::fs::write;` and
#     a bare `write(…)`, `use std::fs::OpenOptions as Opts`, a type
#     alias for `File`, a helper of another crate's (`tempfile`);
#   - other ways a file comes to hold bytes: `fs::copy`, `fs::rename`
#     of a file written elsewhere, `std::io::copy` into a handle
#     passed in, a program the backend spawns, SQLite writing its own
#     database;
#   - whether a listed file's writes are ones the writer should make.
#     A lock, a name claimed with create-new or a download appended to
#     as it arrives is not a file replaced whole, and telling those
#     from a save done by hand is review's job;
#   - that the list was not raised. This check reads one tree and
#     cannot see the tree before it. An entry added or a count raised
#     shows in the diff of `file_writers.allow`, and refusing it is
#     review's job;
#   - a file under `backend/src` with another extension than `.rs`,
#     and a `*_test.rs` file compiled into the app: the name is taken
#     for what the repository's convention says it is.
# A green run means that no Rust file under `backend/src` outside the
# writer and the test files names one of the texts above, except the files on the list as committed.

set -eu

REPO_ROOT="${ARCH_REPO_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$REPO_ROOT"

TREE=backend/src
WRITER=backend/src/whole_file.rs
ALLOW=tests/arch/file_writers.allow

failed=0
fail() {
    printf 'arch/file_writers FAIL: %s\n' "$1" >&2
    failed=1
}

# --- what is searched can be read ----------------------------------

if [ ! -d "$TREE" ]; then
    fail "$TREE is missing or cannot be reached: the check would pass about nothing there"
    exit 1
fi
if [ ! -f "$WRITER" ]; then
    fail "$WRITER is missing: the rule sends every save there, and without it the list says nothing"
    exit 1
fi
if [ ! -f "$ALLOW" ] || [ ! -r "$ALLOW" ]; then
    fail "$ALLOW is missing or cannot be read: it lists the files that named a way to open a file for writing before the rule"
    exit 1
fi
# A search says what a tree holds only if all of it was read. `find`
# fails on a directory it cannot open and `cat` on a file it cannot
# read.
if ! unread=$(find "$TREE" -type f -exec cat {} + 2>&1 >/dev/null); then
    fail "not every file under $TREE can be read, so a search of it would not say what it holds:"
    printf '%s\n' "$unread" | sed 's/^/  /' >&2
    exit 1
fi
tab=$(printf '\t')
nl='
'
if [ -n "$(find "$TREE" -name "*[$tab$nl]*")" ]; then
    fail "a path under $TREE carries a tab or a line break. The check reads paths a line at a time and splits the list on tabs, so it would take the path for another"
    exit 1
fi

# --- what the tree holds -------------------------------------------

# Whether the rule reads `$1`.
read_by_rule() {
    case "$1" in
        "$WRITER") return 1 ;;
        *_test.rs) return 1 ;;
        *.rs) return 0 ;;
        *) return 1 ;;
    esac
}

# The searches run inside command substitutions, which cannot stop
# the run. One whose grep failed says so on a line of its own,
# `!failed<TAB>where`, and the run stops on that line below. No
# counted line starts with `!`: each starts with a count.
status=0
files=$(grep -rlF -e 'fs::write(' -e 'File::create' -e 'File::options(' \
    -e 'OpenOptions::new(' "$TREE") || status=$?
if [ "$status" -gt 1 ]; then
    fail "a search failed, so what this run found is not all there is: under $TREE (grep status $status)"
    exit 1
fi
observed=$(
    printf '%s\n' "$files" |
        while IFS= read -r file; do
            [ -n "$file" ] || continue
            read_by_rule "$file" || continue
            status=0
            lines=$(grep -cF -e 'fs::write(' -e 'File::create' -e 'File::options(' \
                -e 'OpenOptions::new(' "$file") || status=$?
            if [ "$status" -gt 1 ]; then
                printf '!failed\tin %s (grep status %s)\n' "$file" "$status"
                continue
            fi
            printf '%s\t%s\n' "$lines" "$file"
        done | sort
)
broken=$(printf '%s\n' "$observed" | awk -F '\t' '$1 == "!failed" { print $2 }')
if [ -n "$broken" ]; then
    fail 'a search failed, so what this run found is not all there is:'
    printf '%s\n' "$broken" | sed 's/^/  /' >&2
    exit 1
fi

# The entries the rule does not read, as `!needless<TAB>path`: the
# writer, a test file, or a path that is not a file the rule reads.
needless=$(
    while IFS=$tab read -r count path || [ -n "$count" ]; do
        case "$count" in '' | '#'*) continue ;; *) ;; esac
        [ -n "$path" ] || continue
        if ! read_by_rule "$path"; then
            printf '!needless\t%s\n' "$path"
        elif [ ! -f "$path" ]; then
            printf '!gone\t%s\n' "$path"
        fi
    done <"$ALLOW"
)

# The list against what was found, one line per difference. The list
# has a declared format, `lines<TAB>path`, with `#` comments and blank
# lines, so splitting it on tabs is reading it.
differences=$(
    printf '%s\n%s\n' "$needless" "$observed" |
        awk -F '\t' -v allow="$ALLOW" '
            BEGIN {
                while ((getline line < allow) > 0) {
                    if (line == "" || substr(line, 1, 1) == "#") continue
                    fields = split(line, f, "\t")
                    if (fields != 2 || f[1] !~ /^[1-9][0-9]*$/) {
                        printf "  an entry is not \"lines<TAB>path\": %s\n", line
                        continue
                    }
                    if (f[2] in allowed) {
                        printf "  %s is on the list twice\n", f[2]
                        continue
                    }
                    allowed[f[2]] = f[1]
                }
            }
            $0 == "" { next }
            $1 == "!needless" { spare[$2] = "needless"; next }
            $1 == "!gone" { spare[$2] = "gone"; next }
            {
                seen[$2] = 1
                if (!($2 in allowed))
                    printf "  %s names a way to open a file for writing on %d line(s) and is not on the list\n", $2, $1
                else if ($1 + 0 > allowed[$2] + 0)
                    printf "  %s names a way to open a file for writing on %d line(s) and its entry allows %d: the list only shrinks\n", $2, $1, allowed[$2]
                else if ($1 + 0 < allowed[$2] + 0)
                    printf "  %s names a way to open a file for writing on %d line(s) and its entry still says %d: lower the entry to %d\n", $2, $1, allowed[$2], $1
            }
            END {
                for (path in allowed) {
                    if (path in seen) continue
                    if (spare[path] == "needless")
                        printf "  %s is not read by the rule (the writer, a test file, or not Rust): remove its entry\n", path
                    else if (spare[path] == "gone")
                        printf "  %s is not there: remove its entry\n", path
                    else
                        printf "  %s no longer names a way to open a file for writing: remove its entry\n", path
                }
            }
        ' | sort
)
if [ -n "$differences" ]; then
    fail "a file under $TREE names a way to open a file for writing outside $WRITER, or $ALLOW no longer says what the tree holds:"
    printf '%s\n' "$differences" >&2
    printf '  Save a file the app keeps through whole_file::replace or replace_async.\n' >&2
    printf '  An entry is lowered or removed when its file names fewer. It is never raised and none is added.\n' >&2
fi

if [ "$failed" -ne 0 ]; then
    exit 1
fi
printf 'arch/file_writers: ok (%s entries on the list)\n' \
    "$(awk '$0 != "" && substr($0, 1, 1) != "#" { n++ } END { print n + 0 }' "$ALLOW")"
exit 0
