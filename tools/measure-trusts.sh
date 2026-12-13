#!/bin/sh
# The re-measure of the trusts.
#
#     tools/measure-trusts.sh
#
# Runs the backend example `measure_trusts` over the fixed list of
# shows in `backend/examples/measure_trusts/shows.tsv`: megaplay's sub
# and dub of episode 1 of each, and zokoanime's dub of the six shows of
# the positive control, asked through the app's own clients at the
# study's pace, one request every two seconds. It prints each show as
# it finishes, then the counts, whether the run renews the trusts,
# makes megaplay's dub `checked`, or writes nothing and why, the lines
# to paste into the three places a trust is recorded, and how many
# requests it sent and how long it took. docs/sources.md, "The
# re-measure", says how to read it.
#
# It is run by hand from a home connection, never in CI: it refuses to
# start when CI or GITHUB_ACTIONS is set at all, empty included. It
# takes no arguments. The day its lines are dated is today in Japan
# Standard Time, the zone the listing is written in.
#
# It needs the impersonating transport the packaging stages, since the
# sites answer a plain curl with their interstitial:
# `pnpm --dir electron run fetch:linux-deps` stages it in
# electron/build-resources/linux/bin, and, under Git Bash on Windows,
# `pnpm --dir electron run fetch:win-deps` in
# electron/build-resources/win/bin. It refuses to start without it, or
# without cargo on PATH.
#
# tests/bash/arch/measure_trusts.bats runs it with cargo, uname and date
# stood in.

set -eu

refuse() {
    printf 'measure-trusts: %s\n' "$1" >&2
    exit 1
}

[ "$#" -eq 0 ] || refuse 'it takes no arguments: tools/measure-trusts.sh'

if [ -n "${CI+set}" ] || [ -n "${GITHUB_ACTIONS+set}" ]; then
    refuse 'refused under CI (CI or GITHUB_ACTIONS is set): the re-measure asks the sites themselves, and is run by hand from a home connection'
fi

root=$(cd "$(dirname "$0")/.." && pwd)

case $(uname -s) in
    MINGW* | MSYS* | CYGWIN*)
        platform=win
        ;;
    *)
        platform=linux
        ;;
esac
bin="$root/electron/build-resources/$platform/bin"
[ -d "$bin" ] ||
    refuse "no transport staged in $bin: run pnpm --dir electron run fetch:$platform-deps first"

command -v cargo >/dev/null 2>&1 ||
    refuse 'cargo is not on PATH'

day=$(date -u -d '+9 hours' +%F) ||
    refuse 'date could not say what day it is in Japan Standard Time'

exec cargo run --locked --quiet \
    --manifest-path "$root/backend/Cargo.toml" \
    --example measure_trusts -- \
    --shows "$root/backend/examples/measure_trusts/shows.tsv" \
    --transport "$bin" \
    --day "$day"
