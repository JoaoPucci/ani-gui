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
# Three stores hold what the season picker chose: the availability
# verdicts, the play rows and the reverse mappings. A row of any of
# them says nothing of which picker stamped it, so a change to which
# listing a title matches only reaches the rows written after it, and
# a viewer who updates goes on being served the picker before's
# answers for as long as each row lives — a show judged missing stays
# hidden for up to a week. The way out has always been to move the
# version each store is keyed under, and the file history of every
# version says so; the one change that forgot (0.20.0's three-digit
# counters) shipped with nothing going red.
#
# So the picker's recorded answers and the three versions are stamped
# together, in the ledger beside the answers
# (tests/picker-oracle/cache-stamp.tsv). Its `inputs` lines name the
# files that record what the picker answers; its `declares` lines name
# each version's declaration by the file it is in and the text its line
# starts with; each `stamp` line records a digest of the inputs and the
# whole declaration lines as they stood. The rules:
#
#   - the last stamp's digest is the inputs' digest now, and each of its
#     declaration lines is the line its file declares now: anything else
#     fails, and the failure prints the stamp line to append;
#   - two stamps whose digests differ differ in every declaration line:
#     a stamp cannot record changed answers without every store having
#     moved, so appending the printed line is refused, in effect, until
#     each version has been moved;
#   - every declaration is exactly one line starting at column zero
#     with its `declares` text, and every input exists.
#
# The digest runs git over the inputs as the index lists them — each
# tracked file's blob id and path, then git's id of that listing — so
# it is the same on every checkout of a commit, line endings included.
# Reading a declaration is a syntactic constraint: a line either starts
# at column zero with the declared text or it does not.
#
# What this does NOT check, and a green run does not mean:
#
#   - a change to the picker's source that moves no recorded answer.
#     The inputs are the picker's answers — the recorded shows' golden,
#     the hand-written cases, the allowlist, the recordings — not its
#     code, whose every edit would otherwise force a re-key. The
#     oracle's README makes a pinned case or a recording part of every
#     picker fix; a fix that skips them is not seen here.
#   - that a version moved for the right reason, or that the stores
#     named are all the picker's output. The hianime memory the video
#     sources keep is learned from the pick too, and is left out on
#     purpose: it is kept to play a show when hianime is gone, it is
#     replaced by the next read of hianime's listing for the entry, and
#     re-keyed on every picker change it would be lost exactly when it
#     cannot be learned again. The title matches are the Continue
#     guess's, over Kitsu's search, not the picker's.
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
tracked=$(git ls-files -- $inputs) || die 'git cannot list the inputs'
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
while IFS="$TAB" read -r _kind decl_path decl_start; do
    count=$((count + 1))
    [ -f "$decl_path" ] || die "$decl_path, which declares a version, is missing"
    found=$(awk -v start="$decl_start" 'index($0, start) == 1' "$decl_path")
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

# Every stamp recording other answers than the one before it moved
# every version.
chain=$(printf '%s\n' "$stamps" | awk -F "$TAB" -v n="$count" '
    NF != n + 2 { printf "a stamp has %d fields, not %d: %s\n", NF, n + 2, $0 }
    NR > 1 && $2 != digest {
        for (i = 3; i <= NF; i++)
            if ($i == before[i])
                printf "the stamp of %s records changed answers and leaves %s as it was\n", $2, $i
    }
    { digest = $2; for (i = 3; i <= NF; i++) before[i] = $i }
')
[ -z "$chain" ] || die "$chain"

last=$(printf '%s\n' "$stamps" | tail -n 1)
[ "$last" = "$expected" ] && {
    printf 'arch/picker_cache_stamp PASS\n'
    exit 0
}

last_digest=$(printf '%s\n' "$last" | cut -f 2)
if [ "$last_digest" != "$digest" ]; then
    unmoved=''
    i=0
    while [ "$i" -lt "$count" ]; do
        i=$((i + 1))
        now=$(printf '%s\n' "$current" | cut -f $((i + 1)))
        then_=$(printf '%s\n' "$last" | cut -f $((i + 2)))
        [ "$now" = "$then_" ] && unmoved="$unmoved
    $now"
    done
    [ -z "$unmoved" ] || die "the picker's recorded answers changed since the last stamp, and these still read as stamped:$unmoved
each keys rows stamped by the picker's output, which would go on serving the picker before's answers: move every one, and this check then prints the stamp to append"
    die "the picker's recorded answers and the versions moved since the last stamp; append this line to $LEDGER (fields are tab-separated):
$expected"
fi
die "a version moved since the last stamp; append this line to $LEDGER (fields are tab-separated):
$expected"
