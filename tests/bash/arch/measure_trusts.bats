#!/usr/bin/env bats
#
# The re-measure command, run from a copy of the repository's layout
# built here, with cargo, uname and date stood in. Nothing reaches a
# site: the stand-in cargo records what it was asked to run and prints
# a line of its own.
#
# The command refuses to start under CI, with arguments, under Cygwin,
# without the staged transport's directory for its platform, without
# cargo, and without a day; otherwise it runs the example with the committed list of shows, the
# platform's staged transport and today's date in Japan Standard Time,
# and hands back what the example printed and how it exited.

load '../helpers/loader'

setup() {
    root=$(mktemp -d "$BATS_TEST_TMPDIR/repo-XXXXXX")
    mkdir -p "$root/tools" "$root/stubs"
    cp "$REPO_ROOT/tools/measure-trusts.sh" "$root/tools/"
    # The stand-ins. cargo writes its arguments, one a line, and exits
    # with CARGO_EXIT; uname says UNAME_S; date answers only the one
    # question the command asks.
    cat >"$root/stubs/cargo" <<'SH'
#!/bin/sh
printf '%s\n' "$@" >"$STUB_LOG"
printf 'outcome\trenew\n'
printf 'from the example\n' >&2
exit "${CARGO_EXIT:-0}"
SH
    cat >"$root/stubs/uname" <<'SH'
#!/bin/sh
[ "$1" = -s ] || exit 2
printf '%s\n' "${UNAME_S:-Linux}"
SH
    cat >"$root/stubs/date" <<'SH'
#!/bin/sh
[ "$*" = "-u -d +9 hours +%F" ] || exit 2
[ -z "${DATE_FAILS-}" ] || exit 1
printf '2027-02-20\n'
SH
    chmod +x "$root/stubs/cargo" "$root/stubs/uname" "$root/stubs/date"
    export STUB_LOG="$root/cargo.args"
}

# The command, with the stand-ins first on PATH and neither CI variable
# set: the runner that runs these sets both.
measure() {
    env -u CI -u GITHUB_ACTIONS PATH="$root/stubs:$PATH" "$@" sh "$root/tools/measure-trusts.sh"
}

staged() {
    mkdir -p "$root/electron/build-resources/$1/bin"
}

@test "it runs the example with the list, the staged transport and the day" {
    staged linux
    run --separate-stderr measure
    [ "$status" -eq 0 ]
    [ "$output" = "$(printf 'outcome\trenew')" ]
    [ "$stderr" = "from the example" ]
    expected="run
--locked
--quiet
--manifest-path
$root/backend/Cargo.toml
--example
measure_trusts
--
--shows
$root/backend/examples/measure_trusts/shows.tsv
--transport
$root/electron/build-resources/linux/bin
--day
2027-02-20"
    [ "$(cat "$STUB_LOG")" = "$expected" ]
}

@test "the example's exit status is the command's" {
    staged linux
    run measure CARGO_EXIT=3
    [ "$status" -eq 3 ]
}

@test "under Git Bash on Windows it takes the Windows transport" {
    staged win
    for name in MINGW64_NT-10.0-26100 MSYS_NT-10.0-26100; do
        rm -f "$STUB_LOG"
        run measure UNAME_S="$name"
        [ "$status" -eq 0 ]
        grep -qx -- "$root/electron/build-resources/win/bin" "$STUB_LOG"
    done
}

@test "it refuses to start under CI, set to anything or to nothing" {
    staged linux
    for setting in CI=true GITHUB_ACTIONS=true CI= GITHUB_ACTIONS=; do
        run --separate-stderr env -u CI -u GITHUB_ACTIONS PATH="$root/stubs:$PATH" "$setting" \
            sh "$root/tools/measure-trusts.sh"
        [ "$status" -eq 1 ]
        [[ "$stderr" == *"refused under CI"* ]]
        [ ! -e "$STUB_LOG" ]
    done
}

@test "under Cygwin it refuses, naming Git Bash" {
    # Cygwin hands a native cargo its own paths unconverted.
    staged win
    run --separate-stderr measure UNAME_S=CYGWIN_NT-10.0
    [ "$status" -eq 1 ]
    [[ "$stderr" == *"run it from Git Bash"* ]]
    [ ! -e "$STUB_LOG" ]
}

@test "it refuses arguments" {
    staged linux
    run --separate-stderr env -u CI -u GITHUB_ACTIONS PATH="$root/stubs:$PATH" \
        sh "$root/tools/measure-trusts.sh" --live
    [ "$status" -eq 1 ]
    [[ "$stderr" == *"it takes no arguments"* ]]
    [ ! -e "$STUB_LOG" ]
}

@test "without the staged transport it names the command that stages it" {
    run --separate-stderr measure
    [ "$status" -eq 1 ]
    [[ "$stderr" == *"no transport staged in $root/electron/build-resources/linux/bin"* ]]
    [[ "$stderr" == *"pnpm --dir electron run fetch:linux-deps"* ]]
    staged linux
    run --separate-stderr measure UNAME_S=MINGW64_NT-10.0-26100
    [ "$status" -eq 1 ]
    # From PowerShell: under Git Bash the fetcher finds Git's own tar,
    # which reads an archive's drive letter as a remote host.
    [[ "$stderr" == *"pnpm --dir electron run fetch:win-deps from PowerShell"* ]]
    [ ! -e "$STUB_LOG" ]
}

@test "without cargo on PATH it says so" {
    staged linux
    rm "$root/stubs/cargo"
    # PATH holds the stand-ins and dirname alone, so no cargo installed
    # on the machine is found either.
    ln -s "$(command -v dirname)" "$root/stubs/dirname"
    run --separate-stderr env -u CI -u GITHUB_ACTIONS PATH="$root/stubs" \
        "$(command -v sh)" "$root/tools/measure-trusts.sh"
    [ "$status" -eq 1 ]
    [ "$stderr" = "measure-trusts: cargo is not on PATH" ]
}

@test "a day it cannot tell stops it before the example runs" {
    staged linux
    run --separate-stderr measure DATE_FAILS=1
    [ "$status" -eq 1 ]
    [[ "$stderr" == *"date could not say what day it is"* ]]
    [ ! -e "$STUB_LOG" ]
}
