#!/bin/sh
# The release gate on stale trust evidence.
#
#     tools/trust-evidence-gate.sh FILE TODAY
#
# FILE is the trust listing, `backend/src/sources/trusts.tsv`: one line
# per trust, six fields separated by tabs (source, check, `checked` or
# `trusted`, study, what it found, the day it was measured, written
# YYYY-MM-DD in Japan Standard Time). Its format is declared by
# `backend/src/sources/trusts/listing.rs`, which writes it, and held by
# `tests/arch/source_trusts.sh`. TODAY is the day the release is
# checked, YYYY-MM-DD, in Japan Standard Time as the dates are. It is
# an argument and nothing else: no clock and no variable of the
# environment is read, so the same file and the same day give the same
# answer anywhere.
#
# A `trusted` line is a check the app skips on a source's files because
# a measurement said it could. Such a line is stale, and the gate fails
# naming it, once its measurement is more than three calendar months
# old on TODAY:
#
#   - the line is good through the date three months after the day it
#     was measured: the same day of the month, three months on;
#   - where that month has no such day, it is good through the month's
#     last day: measured on 30 November, good through 28 February, or
#     29 February in a leap year; measured on 31 August, good through
#     30 November;
#   - TODAY passes on the last good day and fails from the day after.
#     Measured on 2026-12-06, a release checked on 2027-03-06 passes
#     and one checked on 2027-03-07 fails.
#
# Cutting a day the month lacks to its last day, rather than carrying
# it into the next month, is the earlier of the two readings, and a
# gate errs early. A `checked` line is not judged by its age: the check
# runs, and needs no evidence to stay fresh.
#
# It fails closed, exit 1, on: anything but exactly two arguments; a
# TODAY that is not a day of the calendar; a FILE that is missing, not
# a regular file, unreadable or empty; a line without exactly six
# fields, with an empty source or check, or with a standing other than
# the two; a trusted line whose date is not a day of the calendar
# (2027-02-29, 2026-04-31), or is after TODAY, since a date in the
# future keeps a trust fresh for as long as it is wrong. Every bad
# line is named by its number. On success it exits 0 and says which
# trusted line runs out first.
#
# What it cannot detect: whether the measurement behind a date was
# really taken (a date can be edited by hand: this is a reminder with
# teeth, not proof); whether a trust is still true inside its three
# months; and a release it is not run for. docs/sources.md, "Stale
# evidence blocks a release", says where it runs.
#
# tests/bash/arch/trust_evidence_gate.bats runs it over listings built
# for each edge, and compares its arithmetic with Python's calendar;
# tests/arch/release_gate.sh runs it over the committed listing.

set -eu

LISTING_FORMAT='six tab-separated fields: source, check, checked|trusted, study, what was found, YYYY-MM-DD'

fail() {
    printf 'trust-evidence-gate FAIL: %s\n' "$1" >&2
    exit 1
}

if [ "$#" -ne 2 ]; then
    fail 'usage: trust-evidence-gate.sh FILE TODAY (TODAY is YYYY-MM-DD, in Japan Standard Time)'
fi
file=$1
today=$2

# TODAY's shape is held here, before awk sees it: `awk -v` turns
# escapes into characters, so "2026\05512\05507" would arrive as a
# day. Only digits and two hyphens pass, which carry no escape; awk
# then holds the calendar.
case $today in
    [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) ;;
    *)
        # As the message shows it: a carriage return written as \r, so
        # a day carrying one does not look like a good one.
        as_written=$(printf '%s' "$today" | awk '
            {
                v = $0
                out = ""
                while ((i = index(v, "\r")) > 0) {
                    out = out substr(v, 1, i - 1) "\\r"
                    v = substr(v, i + 1)
                }
                printf "%s%s%s", (NR > 1 ? "\\n" : ""), out, v
            }
        ')
        fail "the day of the run, \"$as_written\", is not a day of the calendar written YYYY-MM-DD"
        ;;
esac

if [ ! -e "$file" ]; then
    fail "$file does not exist: it is the trust listing, backend/src/sources/trusts.tsv"
fi
if [ ! -f "$file" ]; then
    fail "$file is not a regular file"
fi
if [ ! -r "$file" ]; then
    fail "$file cannot be read"
fi
if [ ! -s "$file" ]; then
    fail "$file is empty: a listing with sources declares at least one trust"
fi

# Everything the gate decides is decided here, from the file and
# TODAY alone. Each finding is one line out: a kind, a tab, the line
# number and a tab, then the words. The kinds are `today` (TODAY is no
# day), `bad` (a line not in the format, or with a date that is no
# day), `future`, `stale`, and one `ok` line carrying the count of
# trusted lines and the earliest date one runs out.
#
# Dates are compared as text: written YYYY-MM-DD with four-digit
# years, text order is calendar order. The one date that could need a
# fifth digit, three months after a day in October to December 9999,
# is cut to 9999-12-31, the earlier reading again.
findings=$(
    awk -F '\t' -v today="$today" '
        function leap(y) {
            return (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
        }
        function days_in(y, m) {
            if (m == 2) return leap(y) ? 29 : 28
            if (m == 4 || m == 6 || m == 9 || m == 11) return 30
            return 31
        }
        # Whether `d` is YYYY-MM-DD and a day of the calendar.
        function is_day(d,    y, m, dd) {
            if (d !~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]$/) return 0
            y = substr(d, 1, 4) + 0
            m = substr(d, 6, 2) + 0
            dd = substr(d, 9, 2) + 0
            return m >= 1 && m <= 12 && dd >= 1 && dd <= days_in(y, m)
        }
        # A value as a message shows it, a carriage return as \r.
        function shown(v,    out, i) {
            out = ""
            while ((i = index(v, "\r")) > 0) {
                out = out substr(v, 1, i - 1) "\\r"
                v = substr(v, i + 1)
            }
            return out v
        }
        # The last day a measurement taken on `d` is good through.
        function good_through(d,    y, m, dd) {
            y = substr(d, 1, 4) + 0
            m = substr(d, 6, 2) + 3
            dd = substr(d, 9, 2) + 0
            if (m > 12) {
                m -= 12
                y += 1
            }
            if (y > 9999) return "9999-12-31"
            if (dd > days_in(y, m)) dd = days_in(y, m)
            return sprintf("%04d-%02d-%02d", y, m, dd)
        }
        BEGIN {
            if (!is_day(today)) {
                printf "today\t0\t\"%s\", is not a day of the calendar written YYYY-MM-DD\n", today
                exit
            }
            trusted = 0
            first = ""
        }
        NF != 6 {
            printf "bad\t%d\thas %d fields, not six\n", NR, NF
            next
        }
        $1 == "" || $2 == "" {
            printf "bad\t%d\thas an empty source or check\n", NR
            next
        }
        $3 == "checked" { next }
        $3 != "trusted" {
            printf "bad\t%d\t%s %s: the standing is \"%s\", neither checked nor trusted\n", NR, shown($1), shown($2), shown($3)
            next
        }
        !is_day($6) {
            printf "bad\t%d\t%s %s: \"%s\" is not a day of the calendar written YYYY-MM-DD\n", NR, shown($1), shown($2), shown($6)
            next
        }
        $6 > today {
            printf "future\t%d\t%s %s: measured on %s, after %s\n", NR, shown($1), shown($2), $6, today
            next
        }
        {
            trusted++
            through = good_through($6)
            if (through < today)
                printf "stale\t%d\t%s %s, measured on %s, good through %s\n", NR, shown($1), shown($2), $6, through
            else if (first == "" || through < first)
                first = through
        }
        END {
            if (is_day(today)) printf "ok\t0\t%d\t%s\n", trusted, first
        }
    ' "$file"
) || fail "$file could not be read through"

# The lines of one kind, as the report prints them.
of_kind() {
    printf '%s\n' "$findings" |
        awk -F '\t' -v kind="$1" '$1 == kind { printf "  line %d: %s\n", $2, $3 }'
}

wrong_today=$(printf '%s\n' "$findings" | awk -F '\t' '$1 == "today" { print $3 }')
if [ -n "$wrong_today" ]; then
    fail "the day of the run, $wrong_today"
fi

bad=$(of_kind bad)
future=$(of_kind future)
stale=$(of_kind stale)

if [ -n "$bad" ]; then
    printf 'trust-evidence-gate FAIL: %s is not in its declared format (%s), so its evidence cannot be dated:\n%s\n' \
        "$file" "$LISTING_FORMAT" "$bad" >&2
fi
if [ -n "$future" ]; then
    printf 'trust-evidence-gate FAIL: these trusted lines are dated after the day of the run, %s, which would keep them fresh for as long as the date is wrong:\n%s\n' \
        "$today" "$future" >&2
fi
if [ -n "$stale" ]; then
    printf 'trust-evidence-gate FAIL: on %s these trusted lines rest on evidence more than three calendar months old:\n%s\n' \
        "$today" "$stale" >&2
    cat >&2 <<'EOF'
Re-measure with tools/measure-trusts.sh, by hand from a home
connection, never in CI (docs/sources.md, "The re-measure"). It
re-measures megaplay's dub trust and the order's, and prints the lines
to paste into the listing, the table in docs/sources.md and the
trusts.rs that declares each ("Changing a trust" there). A trusted line
it does not re-measure has to be measured again by its own study. A
measurement that finds the fault the trust was granted against does not
move the date: it makes the trust `checked`, and the command prints the
lines that do.
EOF
fi
if [ -n "$bad" ] || [ -n "$future" ] || [ -n "$stale" ]; then
    exit 1
fi

count=$(printf '%s\n' "$findings" | awk -F '\t' '$1 == "ok" { print $3 }')
first=$(printf '%s\n' "$findings" | awk -F '\t' '$1 == "ok" { print $4 }')
if [ "$count" = 0 ]; then
    printf 'trust-evidence-gate: ok on %s: no trusted line, so nothing can go stale\n' "$today"
else
    printf 'trust-evidence-gate: ok on %s: %s trusted line(s); the first to run out is good through %s\n' \
        "$today" "$count" "$first"
fi
