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
# Architectural invariant: a video source is named only where it
# lives.
#
# The video sources are one kind of thing behind one contract
# (`backend/src/sources/`). That holds only while the code around
# them does not know which source it is talking to: a walk that
# branches on a source's name, or shared code that carries one
# source's quirk under its name, makes the next source a change to
# all of it. So a source's name stays in its own directory, the
# registry, the trust files, the example that re-measures the trusts
# and the docs.
#
# The names are the labels the listing of trusts files its lines
# under (`backend/src/sources/trusts.tsv`, first field, the
# registry's own name aside), which `cargo test` holds to the
# registry. A source added to the registry is therefore a name here
# without anyone remembering to add it.
#
# Every rule is a fixed string that a grep finds or does not, per the
# AGENTS.md rule on how these checks may read source. A name is
# matched without regard to case, anywhere in a line: code, comment,
# string or part of a longer word.
#
#   1. In the backend's Rust, a source's name appears only
#        - under its own directory, `backend/src/sources/<name>/`,
#        - in the registry: `backend/src/sources/registry.rs`, its
#          tests beside it and `backend/src/sources/registry/`,
#        - in the trust files: `backend/src/sources/trusts.tsv`,
#          `backend/src/sources/trusts_test.rs` and every
#          `backend/src/sources/*/trusts.rs`, which quote
#          measurements that name other sources,
#        - under the trusts' re-measure example,
#          `backend/examples/measure_trusts/`, which exists to pick
#          the sources it measures,
#        - under its site client: `backend/src/scraper/<name>/`, or
#          the one file `backend/src/scraper/<name>.rs` with the
#          files named `<name>_*.rs` in the same directory, and for
#          a source with neither directory nor file, under
#          `backend/src/scraper/direct/` and
#          `backend/src/scraper/embed_hosts/`, the two modules that
#          read megaplay's and zokoanime's pages,
#        - in a file on the list (`tests/arch/provider_names.allow`),
#          on exactly as many lines as its entry says.
#      The backend's Rust is every file under `backend/src`,
#      `backend/examples` and `backend/tests`, which the run
#      requires, and under `backend/benches` and in
#      `backend/build.rs`, which it reads once there are any: the
#      places Cargo takes a crate's targets from. A `backend/benches`
#      that is not a directory fails the run.
#      Every place above where a name is permitted with no entry sits
#      under `backend/src`, the re-measure example aside, so anywhere
#      else in the other trees only the list excuses one. Test files
#      are held like any other file.
#   2. Under a source's directory, no file reaches into another
#      source's module: the texts `::<other>` and `<other>::` do not
#      appear. The list cannot excuse this.
#   3. The offer names no source and nothing of the scraper. The
#      offer is `backend/src/offer/`, `backend/src/offer.rs` and the
#      files named `offer_*.rs` beside it, where its tests sit.
#      Beside rule 1, with no entry of the list allowed for it, the
#      texts `scraper::`, `crate::scraper` and `scraper/` do not
#      appear in it, in code or in a comment. While none of those
#      paths exists the rule has no subject, and the run says so.
#   4. Under `frontend/src` and `frontend/tests`, no file names a
#      source except a file on the list, held to its count like rule
#      1. A test is held like any other file: the renderer names no
#      source, and neither do the cases that describe it, so a row's
#      key in a case carries a label no source has.
#
# The list only shrinks. It was seeded with every file that named a
# source when the rule was written, and an entry is an exact count of
# matching lines: one more fails, and one fewer fails until the entry
# is lowered, so a count cannot drift down and creep back up. No
# entry may sit under `backend/src/sources/` or be for the offer:
# code written after the rule has no excuse. An entry for any other
# path where its source may be named anyway fails as needless.
#
# Before anything is searched, every tree is read whole. A tree the
# run requires that is missing, or any tree with a file or a
# directory under it that cannot be read, fails the run there: what a search of it found would not
# be all it holds, and nothing is then said about the list, the
# sources or the offer. So does a path with a tab or a line break in
# it, which the check would take for another path, and a list that
# cannot be read. Every grep the check runs keeps its exit status,
# and one that exits above 1 stops the run as a search that failed.
# The other tools it reads with (`cut`, `sort`, `awk`, `sed`) are not
# held that way.
#
# Rules 2 and 3 are fixed strings and err on the strict side. Their
# texts are refused in a comment as in code, and inside any longer
# word: a module whose name starts or ends with a source's label, a
# crate or module whose name ends in `scraper` or starts with it
# after `crate::`, an address with such a path in it.
#
# Deliberately not covered, and said so:
#   - whether shared code is shaped for one source's catalogue
#     without naming it. A grep cannot tell, and that stays review's
#     job;
#   - that the list was not raised. This check reads one tree and
#     cannot see the tree before it. An entry added or a count raised
#     shows in the diff of `provider_names.allow`, and refusing it is
#     review's job;
#   - rule 2 for a module reached through a grouped import
#     (`use super::{a, b}`) or an alias;
#   - rule 3 for the scraper reached under another name
#     (`use crate::{scraper as s}`), or for something of the
#     scraper's that another module re-exports and the offer takes
#     from there. The three texts refuse the scraper named by its
#     path. That the offer imports nothing else of the resolver's (it
#     reads the flags, the catalogue's own reads, the contract, the
#     registry and the health record) is not something a fixed string
#     decides;
#   - which sources the shared modules read. A source with no
#     directory or file named for it under `backend/src/scraper/` is
#     taken to be one of them. One whose client sits under another
#     name is therefore excused in the shared modules without being
#     read there;
#   - the shared modules written as single files. They are the two
#     directories, and a `direct.rs` in their place is not
#     recognised, which fails;
#   - a file reached through a symbolic link inside a directory that
#     is searched. The reading before the searches does not follow
#     one, and GNU grep does not either. A searched tree that is
#     itself a link is followed, by the reading and by the searches;
#   - what follows a NUL byte on its own line. Rules 2 and 3 read a
#     file grep would take for binary as text, and a grep may still
#     stop reading a line at that byte;
#   - a source referred to by another spelling than its label: an
#     abbreviation, or a name assembled at run time;
#   - how many times a line names a source. Lines are counted;
#   - a target `backend/Cargo.toml` declares at a path outside the
#     trees above. Cargo's own places are read; the manifest is not;
#   - anything else outside the backend's Rust, `frontend/src` and
#     `frontend/tests`: the end-to-end tests and fixtures under
#     `tests/`, tools, the Electron shell, workflows, and the docs,
#     where a source's name belongs.
# A green run means that no file under those trees names a source
# outside the places above and the list as committed.

set -eu

REPO_ROOT="${ARCH_REPO_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$REPO_ROOT"

LISTING=backend/src/sources/trusts.tsv
ALLOW=tests/arch/provider_names.allow
REGISTRY_NAME=registry
OFFER=backend/src/offer

failed=0
fail() {
    printf 'arch/provider_names FAIL: %s\n' "$1" >&2
    failed=1
}

# --- what is searched can be read ----------------------------------

# A search says what a tree holds only if all of it was read. Reading
# every file once, here, is how that is known: `find` fails on a
# directory it cannot open and `cat` on a file it cannot read. A
# grep's exit status does not always carry that. GNU grep's does, and
# busybox's does not for a directory. What the two tools said names
# the path.
tab=$(printf '\t')
nl='
'
# The backend's Rust, as rule 1 names it: the trees this crate has,
# then those Cargo would also take targets from, when they are there.
backend_rust='backend/src backend/examples backend/tests'
for place in backend/benches backend/build.rs; do
    [ ! -e "$place" ] || backend_rust="$backend_rust $place"
done
for tree in $backend_rust frontend/src frontend/tests; do
    # Every place is a directory but the build script. The places
    # read only once they are there are not missing when absent, and
    # one that is there as something else than a directory holds no
    # target Cargo would take.
    case "$tree" in
        backend/build.rs) ;;
        backend/benches)
            if [ ! -d "$tree" ]; then
                fail "$tree is not a directory: Cargo takes no bench from it"
                exit 1
            fi
            ;;
        *)
            if [ ! -d "$tree" ]; then
                fail "$tree is missing or cannot be reached: the check would pass about nothing there"
                exit 1
            fi
            ;;
    esac
    # `-H`: a tree that is itself a symbolic link is read, as a grep
    # that is handed it searches it.
    if ! unread=$(find -H "$tree" -type f -exec cat {} + 2>&1 >/dev/null); then
        fail "not every file under $tree can be read, so a search of it would not say what it holds:"
        printf '%s\n' "$unread" | sed 's/^/  /' >&2
        exit 1
    fi
    if [ -n "$(find -H "$tree" -name "*[$tab$nl]*")" ]; then
        fail "a path under $tree carries a tab or a line break. The check reads paths a line at a time and splits its lines on tabs, so it would take the path for another"
        exit 1
    fi
done

# --- the names -----------------------------------------------------

if [ ! -s "$LISTING" ]; then
    fail "$LISTING is missing or empty: the sources' names are read from it, and without them the check would pass about nothing"
    exit 1
fi
status=0
names=$(cut -f 1 "$LISTING" | sort -u | grep -vFx -e "$REGISTRY_NAME") || status=$?
if [ "$status" -gt 1 ]; then
    fail 'a search failed, so what this run found is not all there is:'
    printf '  of the names in %s (grep status %s)\n' "$LISTING" "$status" >&2
    exit 1
fi
if [ -z "$names" ]; then
    fail "$LISTING names no source"
    exit 1
fi
# A label is a word of lower-case letters, digits and hyphens. One
# that is not would be read as part of a pattern below.
status=0
odd=$(printf '%s\n' "$names" | grep -vE '^[a-z0-9-]+$') || status=$?
if [ "$status" -gt 1 ]; then
    fail 'a search failed, so what this run found is not all there is:'
    printf '  of the labels in %s (grep status %s)\n' "$LISTING" "$status" >&2
    exit 1
fi
if [ -n "$odd" ]; then
    fail "$LISTING files a line under a name that is not a source's label: $odd"
    exit 1
fi

if [ ! -f "$ALLOW" ]; then
    fail "$ALLOW is missing or cannot be reached: it lists the files that named a source before the rule"
    exit 1
fi
if [ ! -r "$ALLOW" ]; then
    fail "$ALLOW cannot be read"
    exit 1
fi

# --- rules 1 and 4: where a name may appear ------------------------

# Whether the source has a site client directory of its own. One that
# has none is read by the two shared modules rule 1 names.
has_own_client() {
    [ -d "backend/src/scraper/$1" ] || [ -f "backend/src/scraper/$1.rs" ]
}

# Whether `$2` is a path `$1` may be named under without an entry.
permitted() {
    case "$2" in
        "backend/src/sources/$1/"*) return 0 ;;
        backend/src/sources/registry.rs | backend/src/sources/registry/*) return 0 ;;
        backend/src/sources/registry_test.rs | backend/src/sources/registry_prop_test.rs) return 0 ;;
        backend/src/sources/trusts.tsv | backend/src/sources/trusts_test.rs) return 0 ;;
        backend/src/sources/*/trusts.rs) return 0 ;;
        backend/examples/measure_trusts/*) return 0 ;;
        "backend/src/scraper/$1/"* | "backend/src/scraper/$1.rs") return 0 ;;
        "backend/src/scraper/$1_"*.rs)
            # The one-file client's test files, in its directory and
            # no deeper: the pattern alone would also take a file
            # under a directory whose name starts the same way.
            case "${2#backend/src/scraper/}" in
                */*) ;;
                *) [ ! -f "backend/src/scraper/$1.rs" ] || return 0 ;;
            esac
            ;;
        *) ;;
    esac
    if ! has_own_client "$1"; then
        case "$2" in
            backend/src/scraper/direct/* | backend/src/scraper/embed_hosts/*) return 0 ;;
            *) ;;
        esac
    fi
    return 1
}

# The searches run inside command substitutions, which cannot stop
# the run. One whose grep failed says so on a line of its own,
# `!failed<TAB>where`, in what it gives back, and the run stops on
# that line here. The mark starts with a character no source's label
# and no searched path starts with, so a line that was found is never
# taken for it. With the trees read whole above, what is left to
# fail a grep is a fault of the grep's own.
stop_if_a_search_failed() {
    broken=$(printf '%s\n' "$1" | awk -F '\t' '$1 == "!failed" { print $2 }' | sort -u)
    [ -n "$broken" ] || return 0
    fail 'a search failed, so what this run found is not all there is:'
    printf '%s\n' "$broken" | sed 's/^/  /' >&2
    exit 1
}

# Every file under `$2` that names `$1` outside a permitted path, as
# `name<TAB>lines<TAB>path`.
occurrences() {
    status=0
    files=$(grep -rilF -e "$1" "$2") || status=$?
    if [ "$status" -gt 1 ]; then
        printf '!failed\tunder %s (grep status %s)\n' "$2" "$status"
        return 0
    fi
    printf '%s\n' "$files" |
        while IFS= read -r file; do
            [ -n "$file" ] || continue
            permitted "$1" "$file" && continue
            status=0
            lines=$(grep -ciF -e "$1" "$file") || status=$?
            if [ "$status" -gt 1 ]; then
                printf '!failed\tin %s (grep status %s)\n' "$file" "$status"
                continue
            fi
            printf '%s\t%s\t%s\n' "$1" "$lines" "$file"
        done
}

observed=$(
    for name in $names; do
        for tree in $backend_rust; do
            occurrences "$name" "$tree"
        done
        occurrences "$name" frontend/src
        occurrences "$name" frontend/tests
    done | sort
)
stop_if_a_search_failed "$observed"

# The names on one line, since a value handed to awk may not span
# lines in every awk.
names_on_a_line=$(printf '%s\n' "$names" | tr '\n' ' ')

# The entries of the list whose path is one where the source may be
# named with no entry, as `!needless<TAB>name<TAB>path`. Such a file is
# never among what was found, and its entry is reported for what it
# is.
needless=$(
    tab=$(printf '\t')
    while IFS=$tab read -r name _ path || [ -n "$name" ]; do
        case "$name" in '' | '#'*) continue ;; *) ;; esac
        [ -n "$path" ] || continue
        ! permitted "$name" "$path" || printf '!needless\t%s\t%s\n' "$name" "$path"
    done <"$ALLOW"
)

# The list against what was found, one line per difference. The list
# has a declared format, `name<TAB>lines<TAB>path`, with `#` comments
# and blank lines, so splitting it on tabs is reading it.
differences=$(
    printf '%s\n%s\n' "$needless" "$observed" |
        awk -F '\t' -v allow="$ALLOW" -v names="$names_on_a_line" '
            BEGIN {
                count = split(names, listed, " ")
                for (i = 1; i <= count; i++) known[listed[i]] = 1
                while ((getline line < allow) > 0) {
                    if (line == "" || substr(line, 1, 1) == "#") continue
                    fields = split(line, f, "\t")
                    if (fields != 3 || f[2] !~ /^[1-9][0-9]*$/) {
                        printf "  an entry is not \"name<TAB>lines<TAB>path\": %s\n", line
                        continue
                    }
                    if (!(f[1] in known)) {
                        printf "  an entry is for \"%s\", which is no source: %s\n", f[1], f[3]
                        continue
                    }
                    if (index(f[3], "backend/src/sources/") == 1 || index(f[3], "backend/src/offer/") == 1 || f[3] == "backend/src/offer.rs" || f[3] ~ /^backend\/src\/offer_[^\/]*\.rs$/) {
                        printf "  %s is on the list for %s: no entry may sit under the sources or the offer\n", f[3], f[1]
                        continue
                    }
                    key = f[1] "\t" f[3]
                    if (key in allowed) {
                        printf "  %s is on the list twice for %s\n", f[3], f[1]
                        continue
                    }
                    allowed[key] = f[2]
                }
            }
            $0 == "" { next }
            $1 == "!needless" { spare[$2 "\t" $3] = 1; next }
            {
                key = $1 "\t" $3
                seen[key] = 1
                if (!(key in allowed))
                    printf "  %s names %s on %d line(s) and is not on the list\n", $3, $1, $2
                else if ($2 + 0 > allowed[key] + 0)
                    printf "  %s names %s on %d line(s) and its entry allows %d: the list only shrinks\n", $3, $1, $2, allowed[key]
                else if ($2 + 0 < allowed[key] + 0)
                    printf "  %s names %s on %d line(s) and its entry still says %d: lower the entry to %d\n", $3, $1, $2, allowed[key], $2
            }
            END {
                for (key in allowed) {
                    if (key in seen) continue
                    split(key, part, "\t")
                    if (key in spare)
                        printf "  %s is where %s may be named with no entry: remove its entry\n", part[2], part[1]
                    else
                        printf "  %s no longer names %s: remove its entry\n", part[2], part[1]
                }
            }
        ' | sort
)
if [ -n "$differences" ]; then
    fail "a video source is named outside its own directory, the registry, the trust files, its site client and the trusts' re-measure example, or $ALLOW no longer says what the tree holds:"
    printf '%s\n' "$differences" >&2
    printf '  Move what needs the name into the source'"'"'s directory or the registry, or have the caller pass it in.\n' >&2
    printf '  An entry is lowered or removed when its file names the source less. It is never raised and none is added.\n' >&2
fi

# --- rule 2: no source reaches into another's module ---------------

# The lines grep finds for the texts in `$@` under the path that ends
# it, each with its file and line number, and a `!failed` line when
# the grep failed. The empty file is searched too, so
# that a single file is named as a directory's files are. `-a`: a
# file grep takes for binary is read as text all the same, or none of
# its lines would be printed.
lines_with() {
    for last in "$@"; do :; done
    status=0
    found=$(grep -arnF "$@" /dev/null) || status=$?
    [ -z "$found" ] || printf '%s\n' "$found"
    if [ "$status" -gt 1 ]; then
        printf '!failed\tunder %s (grep status %s)\n' "$last" "$status"
    fi
}

reaching=$(
    for own in $names; do
        [ -d "backend/src/sources/$own" ] || continue
        for other in $names; do
            [ "$other" != "$own" ] || continue
            lines_with -e "::$other" -e "$other::" "backend/src/sources/$own"
        done
    done
)
stop_if_a_search_failed "$reaching"
if [ -n "$reaching" ]; then
    fail 'a source reaches into another source'"'"'s module. Two sources meet only in their caller:'
    printf '%s\n' "$reaching" | sed 's/^/  /' >&2
fi

# --- rule 3: the offer names nothing of the scraper ----------------

# The offer's paths that exist: the directory, the one file, and the
# files beside it that carry its name.
offer_places=$(
    for place in "$OFFER" "$OFFER.rs" "$OFFER"_*.rs; do
        [ -e "$place" ] || continue
        printf '%s\n' "$place"
    done
)
if [ -n "$offer_places" ]; then
    clients=$(
        printf '%s\n' "$offer_places" |
            while IFS= read -r place; do
                lines_with -e 'scraper::' -e 'crate::scraper' -e 'scraper/' "$place"
            done
    )
    stop_if_a_search_failed "$clients"
    if [ -n "$clients" ]; then
        fail "$OFFER reaches a site client or the scraper around it. It asks sources through the contract and the registry:"
        printf '%s\n' "$clients" | sed 's/^/  /' >&2
    fi
else
    printf 'arch/provider_names: %s does not exist yet, so rule 3 has no subject\n' "$OFFER"
fi

if [ "$failed" -ne 0 ]; then
    exit 1
fi
printf 'arch/provider_names: ok (%s names, %s entries on the list)\n' \
    "$(printf '%s\n' "$names" | awk 'END { print NR }')" \
    "$(awk '$0 != "" && substr($0, 1, 1) != "#" { n++ } END { print n + 0 }' "$ALLOW")"
exit 0
