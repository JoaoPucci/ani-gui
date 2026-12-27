#!/bin/sh

# Advisories that `-o all` enables and that do not apply to a script
# whose job is to inspect this repository and report what it finds:
#
#   SC2312 — command substitutions are read for their text, and a
#       failure arrives as an empty result that the assertion catches
#
# shellcheck disable=SC2312
# Architectural invariant: the picker's recorded answers do not change
# without re-keying the caches stamped by its output.
#
# Four stores hold what the season picker chose: the availability
# verdicts, the play rows, the reverse mappings and, with the video
# sources switched on, the hianime memory (its listing and its episode
# rows, two declarations). A row of any of them says nothing of which
# picker stamped it, so a change to which listing a title matches only
# reaches the rows written after it, and a viewer who updates goes on
# being served the picker before's answers for as long as each row
# lives — a show judged missing stays hidden for up to a week, and the
# memory, which has no lifetime, plays a listing the picker now refuses
# until the show leaves the history, since a read that picks nothing
# teaches it nothing. The way out has always been to move the version
# each store is keyed under, and the file history of every version says
# so; the one change that forgot (the three-digit counters, merged
# after 0.19.0) landed with nothing going red.
#
# So the picker's recorded answers and the versions are stamped
# together, in the ledger beside the answers
# (tests/picker-oracle/cache-stamp.tsv). Its `inputs` lines name the
# files that record what the picker answers; its `declares` lines name
# each version's declaration by the file it is in and the text its line
# starts with; each `stamp` line records a digest of the inputs and the
# whole declaration lines as they stood, in the order declared. The
# rules:
#
#   - the last stamp's digest is the inputs' digest now, and each of its
#     declaration lines is the line its file declares now: anything else
#     fails, and the failure prints the stamp line to append;
#   - a stamp whose digest differs from the one before it differs from
#     it in every declaration line, and no stamp returns to a line an
#     earlier stamp left: a stamp cannot record changed answers without
#     every store having moved past every version stamped before, so
#     the check prints no stamp to append until each has;
#   - a store declared after stamps were written joins the ledger: it
#     is declared after the others, the stamps before it name no version
#     of it, and the stamp it joins in records the answers the stamp
#     before it recorded. From then on every stamp names it. Each
#     version a stamp names starts with its declaration's text, so a
#     store declared among the others rather than after them is refused;
#   - every declaration is exactly one line starting at column zero
#     with its `declares` text, and every input exists.
#
# The digest runs git over the inputs it tracks: the paths, unquoted
# past ASCII whatever the local core.quotePath, then each file's
# content hashed as git would store it, then git's id of the two — so
# it is the same on every checkout of a commit, line endings included.
# A file git does not track is no input.
# Reading a declaration is a syntactic constraint: a line either starts
# at column zero with the declared text or it does not.
#
# What this does NOT check, and a green run does not mean:
#
#   - a change to the picker's source that moves no recorded answer.
#     The inputs are the picker's answers — the recorded shows' golden,
#     the hand-written cases, the allowlist, the recordings — not its
#     code, whose every edit would otherwise force a re-key. The
#     oracle's README asks a recording of every reported mispick and a
#     case of every shape the fuzzer or the generated set finds, but
#     some rules are pinned only by Rust tests beside the picker (the
#     shapes its driver cannot express: a hit's genre or rating, a page
#     naming no year), and a fix pinned only that way is not seen here.
#   - that a version moved, as a value: "moved" is the declaration
#     line's text changing, so a comment added to the line, or the same
#     number written another way, reads as moved.
#   - that a version moved for the right reason, or that the stores
#     declared are all the picker's output: a store learned from the
#     pick and not declared is not seen. The title matches are the
#     Continue guess's, over Kitsu's search, not the picker's.
#   - that a store joins at the version it was keyed under: the stamps
#     before it name no version of it, so a version it had before the
#     one it joins at is guarded against return only if a stamp names
#     it. The memory joined at v1, the version it was kept under, and
#     moved to v2 in the next stamp, for the change it had missed.
#   - a stamp edited in place rather than appended: the ledger's
#     history is in git, and the diff shows it.
#
# A change to the inputs that moves no pick still re-keys. One re-probe
# per show is the price of a check that does not have to judge.
# Running the check is covered in tests/bash/arch/picker_cache_stamp.bats.

set -eu

REPO_ROOT="${ARCH_REPO_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$REPO_ROOT"
# The repository is the one at the root: a caller's git hook may export
# git's own pointers at another.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE

LEDGER=tests/picker-oracle/cache-stamp.tsv
TAB=$(printf '\t')

die() {
    printf 'arch/picker_cache_stamp FAIL: %s\n' "$1" >&2
    exit 1
}

[ -f "$LEDGER" ] || die "$LEDGER is missing"

# The ledger's own fields, by kind.
field_lines() {
    awk -F "$TAB" -v kind="$1" '$1 == kind' "$LEDGER"
}

inputs=$(field_lines inputs | cut -f 2)
[ -n "$inputs" ] || die "$LEDGER names no inputs"
set -f
for input in $inputs; do
    [ -e "$input" ] || die "$LEDGER names $input as an input, and it is not there"
done
# One argument per input: split on purpose, with globbing off.
# shellcheck disable=SC2086
tracked=$(git -c core.quotePath=false ls-files -- $inputs) ||
    die 'git cannot list the inputs'
set +f
listing=$(printf '%s\n' "$tracked" | LC_ALL=C sort)
[ -n "$tracked" ] || die 'git tracks no file under the inputs'
blobs=$(printf '%s\n' "$listing" | git hash-object --stdin-paths) ||
    die 'git cannot read an input'
digest=$(printf '%s\n%s\n' "$listing" "$blobs" | git hash-object --stdin)

# Each declaration as its file has it now, tab-joined in ledger order.
declares=$(field_lines declares)
[ -n "$declares" ] || die "$LEDGER declares no version"
count=0
current=''
starts=''
while IFS="$TAB" read -r _kind decl_path decl_start; do
    count=$((count + 1))
    starts="$starts$TAB$decl_start"
    [ -f "$decl_path" ] || die "$decl_path, which declares a version, is missing"
    # The text reaches awk through its environment: a -v assignment
    # reads backslash escapes, and the text is matched as written.
    found=$(START="$decl_start" awk 'index($0, ENVIRON["START"]) == 1' "$decl_path")
    lines=$(printf '%s' "$found" | awk 'END { print NR }')
    [ "$lines" -eq 1 ] ||
        die "$decl_path has $lines lines starting with '$decl_start'; the check reads exactly one"
    current="$current$TAB$found"
done <<EOF
$declares
EOF

expected="stamp$TAB$digest$current"
stamps=$(field_lines stamp)
[ -n "$stamps" ] || die "$LEDGER holds no stamp; append this line to it (fields are tab-separated):
$expected"

# What a sequence of stamps breaks of the ledger's rules: each version
# a stamp names is a line of the declaration in its place; a stamp names
# every declaration the one before it named, and one more only with the
# answers it recorded; a stamp recording other answers than the one
# before it moves every version; and no stamp returns to a version an
# earlier stamp left.
history() {
    STARTS="${starts#"$TAB"}" awk -F "$TAB" -v n="$count" '
        BEGIN { split(ENVIRON["STARTS"], start, "\t") }
        NF < 3 || NF > n + 2 {
            printf "a stamp has %d fields, not %d: %s\n", NF, n + 2, $0
            next
        }
        {
            for (i = 3; i <= NF; i++)
                if (index($i, start[i - 2]) != 1)
                    printf "the stamp of %s records %s where the ledger declares %s\n", $2, $i, start[i - 2]
        }
        NR > 1 && NF < fields {
            printf "a stamp has %d fields, not %d: %s\n", NF, fields, $0
        }
        NR > 1 && NF > fields && $2 != digest {
            printf "the stamp of %s adds a declaration and records changed answers: a declaration joins the ledger in a stamp of the answers the stamp before it recorded\n", $2
        }
        NR > 1 {
            for (i = 3; i <= NF && i <= fields; i++) {
                if ($i == before[i]) {
                    if ($2 != digest)
                        printf "the stamp of %s records changed answers and leaves %s as it was\n", $2, $i
                } else if ((i SUBSEP $i) in seen) {
                    printf "the stamp of %s: %s returns to a version an earlier stamp left\n", $2, $i
                }
            }
        }
        { digest = $2; fields = NF; for (i = 3; i <= NF; i++) { before[i] = $i; seen[i SUBSEP $i] = 1 } }
    '
}

broken=$(printf '%s\n' "$stamps" | history)
[ -z "$broken" ] || die "$broken"

last=$(printf '%s\n' "$stamps" | tail -n 1)
[ "$last" = "$expected" ] && {
    printf 'arch/picker_cache_stamp PASS\n'
    exit 0
}

# The stamp the tree needs, read against the ledger's history: refused,
# the versions it names have to move first.
broken=$(printf '%s\n%s\n' "$stamps" "$expected" | history)
[ -z "$broken" ] || die "the tree has moved since the last stamp, and the stamp it needs would break the ledger's rules:
$broken
each version keys rows the picker's output stamped, which a version kept or returned to would go on serving: move every one past every version stamped before, and this check then prints the stamp to append"
die "the tree has moved since the last stamp; append this line to $LEDGER (fields are tab-separated):
$expected"
