#!/usr/bin/env bats
#
# The release gate on stale trust evidence, run over listings built
# here.
#
# A `trusted` line of `backend/src/sources/trusts.tsv` is a check the
# app skips on a source's files because a measurement said it could.
# The gate refuses a release once that measurement is more than three
# calendar months old on the day the release is checked: the day
# passes through the date three months on, and fails from the day
# after. A month with fewer days than the measurement's day ends the
# three months on its last day. The cases below hold each edge of that
# rule, and one compares the whole rule with Python's calendar over
# every day around the edges.

load '../helpers/loader'

setup() {
    GATE="$REPO_ROOT/tools/trust-evidence-gate.sh"
    dir=$(mktemp -d "$BATS_TEST_TMPDIR/gate-XXXXXX")
    listing="$dir/trusts.tsv"
}

# One listing line: source, check, standing, measured on.
line() {
    printf '%s\t%s\t%s\ta study\twhat it found\t%s\n' "$1" "$2" "$3" "$4"
}

# A listing with one trusted line, measured on `$1`.
trusted_on() {
    line megaplay dub_same_as_sub trusted "$1" >"$listing"
}

gate() {
    sh "$GATE" "$@"
}

# The line numbers the gate named, one per line, from what it said.
named_lines() {
    printf '%s\n' "$1" | sed -n 's/^  line \([0-9][0-9]*\): .*/\1/p'
}

# Python's calendar, as the oracle: write to `$2` a listing with one
# trusted line for every day of the 200 before `$1` and `$1` itself,
# and print the numbers of the lines whose three months have run out
# by `$1` (the date three months on, its day cut to the length of that
# month, is before it).
calendar_says() {
    python3 -I - "$1" "$2" <<'PY'
import calendar, datetime, sys

today = datetime.date.fromisoformat(sys.argv[1])
lines, stale = [], []
for back in range(200, -1, -1):
    day = today - datetime.timedelta(days=back)
    year, month = divmod(day.month - 1 + 3, 12)
    year, month = day.year + year, month + 1
    last = calendar.monthrange(year, month)[1]
    through = datetime.date(year, month, min(day.day, last))
    lines.append(f"s{back}\tdub_same_as_sub\ttrusted\ta study\twhat it found\t{day.isoformat()}\n")
    if through < today:
        stale.append(str(len(lines)))
with open(sys.argv[2], "w", encoding="utf-8") as listing:
    listing.writelines(lines)
print("\n".join(stale))
PY
}

@test "evidence measured today passes" {
    trusted_on 2026-12-06
    run --separate-stderr gate "$listing" 2026-12-06
    [ "$status" -eq 0 ]
    [[ "$output" == *"good through 2027-03-06"* ]]
}

@test "each edge of the three months: the last good day passes, the day after fails" {
    # measured, last good day, first refused day
    while read -r measured last refused; do
        trusted_on "$measured"
        run --separate-stderr gate "$listing" "$last"
        [ "$status" -eq 0 ] || {
            echo "measured $measured: refused on $last, its last good day"
            echo "$stderr"
            return 1
        }
        run --separate-stderr gate "$listing" "$refused"
        [ "$status" -eq 1 ] || {
            echo "measured $measured: passed on $refused, the day after its last good day"
            return 1
        }
        [ "$(named_lines "$stderr")" = 1 ] || {
            echo "measured $measured: line 1 not named on $refused"
            echo "$stderr"
            return 1
        }
        [[ "$stderr" == *"measured on $measured, good through $last"* ]] || {
            echo "measured $measured: the expiry is not $last"
            echo "$stderr"
            return 1
        }
    done <<'EOF'
2026-12-06 2027-03-06 2027-03-07
2026-10-31 2027-01-31 2027-02-01
2026-08-31 2026-11-30 2026-12-01
2026-11-30 2027-02-28 2027-03-01
2026-11-29 2027-02-28 2027-03-01
2027-11-30 2028-02-29 2028-03-01
2028-02-29 2028-05-29 2028-05-30
2099-11-30 2100-02-28 2100-03-01
1999-11-30 2000-02-29 2000-03-01
2027-01-31 2027-04-30 2027-05-01
EOF
}

@test "the last three months the calendar can write end on 9999-12-31" {
    # Three months after 9999-10-01 is in a year of five digits, which
    # no YYYY-MM-DD day can be. The gate cuts it to the last day it can
    # write, the earlier reading, and does not refuse a release on the
    # last day of the year.
    trusted_on 9999-10-01
    run --separate-stderr gate "$listing" 9999-12-31
    [ "$status" -eq 0 ]
    [[ "$output" == *"good through 9999-12-31"* ]]
}

@test "the rule agrees with the calendar on every day around each edge" {
    # For each day the gate is run on, a listing holds one trusted line
    # for every day of the 200 before it and the day itself, and the
    # gate has to name exactly the lines the calendar says have run
    # out.
    for today in 2027-02-28 2027-03-01 2028-02-29 2028-03-01 2026-11-30 \
        2026-12-01 2027-01-31 2100-02-28 2100-03-01 2000-02-29 2000-03-01; do
        expected=$(calendar_says "$today" "$listing")
        [ -n "$expected" ]
        run --separate-stderr gate "$listing" "$today"
        [ "$status" -eq 1 ]
        [ "$(named_lines "$stderr")" = "$expected" ] || {
            echo "on $today the gate and the calendar disagree"
            diff <(printf '%s\n' "$expected") <(named_lines "$stderr") || true
            return 1
        }
    done
}

@test "every stale line is named and a fresh one is not" {
    {
        line megaplay dub_same_as_sub trusted 2026-12-06
        line megaplay length checked 2026-12-06
        line zokoanime dub_same_as_sub trusted 2027-02-01
        line registry megaplay_first trusted 2026-12-06
    } >"$listing"
    run --separate-stderr gate "$listing" 2027-03-07
    [ "$status" -eq 1 ]
    [ "$(named_lines "$stderr")" = "1
4" ]
    [[ "$stderr" == *"line 1: megaplay dub_same_as_sub, measured on 2026-12-06"* ]]
    [[ "$stderr" == *"line 4: registry megaplay_first, measured on 2026-12-06"* ]]
}

@test "a refusal names the command that re-measures, and where it is described" {
    trusted_on 2026-12-06
    run --separate-stderr gate "$listing" 2027-03-07
    [ "$status" -eq 1 ]
    [[ "$stderr" == *"tools/measure-trusts.sh"* ]]
    [[ "$stderr" == *'docs/sources.md, "The re-measure"'* ]]
    [[ "$stderr" != *"does not exist yet"* ]]
}

@test "a checked line is not judged by its age" {
    # A check that runs needs no evidence to stay fresh.
    {
        line megaplay length checked 2020-01-01
        line megaplay dub_same_as_sub trusted 2027-03-01
    } >"$listing"
    run --separate-stderr gate "$listing" 2027-03-07
    [ "$status" -eq 0 ]
}

@test "a listing with no trusted line passes and says so" {
    line megaplay length checked 2020-01-01 >"$listing"
    run --separate-stderr gate "$listing" 2027-03-07
    [ "$status" -eq 0 ]
    [[ "$output" == *"no trusted line"* ]]
}

@test "evidence dated after the day of the run is refused" {
    # A date in the future would keep a trust fresh for as long as it
    # is wrong.
    trusted_on 2027-03-08
    run --separate-stderr gate "$listing" 2027-03-07
    [ "$status" -eq 1 ]
    [ "$(named_lines "$stderr")" = 1 ]
    [[ "$stderr" == *"after"* ]]
}

@test "a trusted line whose date is not a day of the calendar is refused" {
    for day in 2027-02-29 2026-04-31 2026-13-01 2026-00-10 2026-12-00 \
        2026-12-6 26-12-06 2026/12/06 '2026-12-06 ' x; do
        trusted_on "$day"
        run --separate-stderr gate "$listing" 2026-12-07
        [ "$status" -eq 1 ] || {
            echo "\"$day\" was read as a date"
            return 1
        }
        [ "$(named_lines "$stderr")" = 1 ] || {
            echo "\"$day\": line 1 not named"
            echo "$stderr"
            return 1
        }
    done
}

@test "a line not in the declared format is refused" {
    # Five fields; seven; a standing that is neither; an empty source;
    # a blank line. Each is named by its line, and the good lines
    # around them are not.
    {
        line megaplay length checked 2026-12-06
        printf 'megaplay\tlength\tchecked\ta study\t2026-12-06\n'
        printf 'megaplay\tlength\tchecked\ta study\tfound\t2026-12-06\textra\n'
        line megaplay length unsure 2026-12-06
        line '' length trusted 2026-12-06
        printf '\n'
        line megaplay dub_same_as_sub trusted 2026-12-06
    } >"$listing"
    run --separate-stderr gate "$listing" 2026-12-07
    [ "$status" -eq 1 ]
    [ "$(named_lines "$stderr")" = "2
3
4
5
6" ]
}

@test "a carriage return is shown where it stands" {
    # A listing written with CRLF line ends carries a carriage return
    # at the end of every date. It is refused, and the refusal shows
    # it, or the date it quotes would look like a good one.
    printf 'megaplay\tdub_same_as_sub\ttrusted\ta study\tfound\t2026-12-06\r\n' >"$listing"
    run --separate-stderr gate "$listing" 2026-12-07
    [ "$status" -eq 1 ]
    [ "$(named_lines "$stderr")" = 1 ]
    [[ "$stderr" == *'"2026-12-06\r"'* ]]
    # And wherever else a refusal quotes a field: a standing.
    printf 'megaplay\tdub_same_as_sub\ttrusted\r\ta study\tfound\t2026-12-06\n' >"$listing"
    run --separate-stderr gate "$listing" 2026-12-07
    [ "$status" -eq 1 ]
    [[ "$stderr" == *'"trusted\r"'* ]]
    # A stale line and a line dated after the day name their source.
    printf 'mega\rplay\tdub_same_as_sub\ttrusted\ta study\tfound\t2026-12-06\n' >"$listing"
    run --separate-stderr gate "$listing" 2027-03-07
    [ "$status" -eq 1 ]
    [[ "$stderr" == *'line 1: mega\rplay dub_same_as_sub, measured on'* ]]
    run --separate-stderr gate "$listing" 2026-12-05
    [ "$status" -eq 1 ]
    [[ "$stderr" == *'line 1: mega\rplay dub_same_as_sub: measured on'* ]]
}

@test "a last line with no line feed is read" {
    printf 'megaplay\tdub_same_as_sub\ttrusted\ta study\tfound\t2026-12-06' >"$listing"
    run --separate-stderr gate "$listing" 2027-03-07
    [ "$status" -eq 1 ]
    [ "$(named_lines "$stderr")" = 1 ]
}

@test "an empty listing is refused" {
    : >"$listing"
    run --separate-stderr gate "$listing" 2026-12-07
    [ "$status" -eq 1 ]
    [[ "$stderr" == *empty* ]]
}

@test "a listing that is missing, a directory or unreadable is refused" {
    run --separate-stderr gate "$dir/missing.tsv" 2026-12-07
    [ "$status" -eq 1 ]
    run --separate-stderr gate "$dir" 2026-12-07
    [ "$status" -eq 1 ]
    trusted_on 2026-12-06
    chmod 000 "$listing"
    if [ -r "$listing" ]; then
        chmod 644 "$listing"
        skip 'running as a user who reads any file'
    fi
    run --separate-stderr gate "$listing" 2026-12-07
    chmod 644 "$listing"
    [ "$status" -eq 1 ]
}

@test "a day of the run that is not a day of the calendar is refused" {
    # Escapes included: the day is taken as written, so "\055" is not
    # a hyphen and a carriage return is not nothing.
    trusted_on 2026-12-06
    cr=$(printf '\r')
    for today in 2027-02-29 2026-12-32 2026-12-7 20261207 '' today \
        '2026\05512\05507' "2026-12-07$cr"; do
        run --separate-stderr gate "$listing" "$today"
        [ "$status" -eq 1 ] || {
            echo "\"$today\" was read as the day of the run"
            return 1
        }
        # One message, whichever reading refused it: the shape, here,
        # or the calendar, in the arithmetic.
        [[ "$stderr" == 'trust-evidence-gate FAIL: the day of the run, "'*'", is not a day of the calendar written YYYY-MM-DD' ]] || {
            echo "\"$today\": $stderr"
            return 1
        }
    done
}

@test "the gate is refused without both of its arguments" {
    trusted_on 2026-12-06
    run --separate-stderr gate
    [ "$status" -eq 1 ]
    run --separate-stderr gate "$listing"
    [ "$status" -eq 1 ]
    run --separate-stderr gate "$listing" 2026-12-07 extra
    [ "$status" -eq 1 ]
}

@test "the day of the run is its argument, never the environment's" {
    # The same listing and the same argument give the same answer under
    # any clock, zone or variable the run inherits.
    trusted_on 2026-12-06
    run --separate-stderr gate "$listing" 2027-03-07
    [ "$status" -eq 1 ]
    clean_out=$output
    clean_err=$stderr
    run --separate-stderr env TODAY=2026-12-06 TZ=Pacific/Kiritimati \
        SOURCE_DATE_EPOCH=0 LC_ALL=C sh "$GATE" "$listing" 2027-03-07
    [ "$status" -eq 1 ]
    [ "$output" = "$clean_out" ]
    [ "$stderr" = "$clean_err" ]
}
