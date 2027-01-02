# Testing

This project is **strictly TDD**. Every code change starts with a failing test.

## The pyramid

```
         ┌─────────────────────┐
         │   Mutation (deferred)│  cargo-mutants + stryker, nightly,
         └─────────────────────┘  not gating
       ┌───────────────────────────┐
       │ Architectural invariants  │  tests/arch/*.sh + their bats
       └───────────────────────────┘  harness — i18n, deps, deferrals
     ┌─────────────────────────────────┐
     │           Property              │  proptest (Rust),
     └─────────────────────────────────┘  fast-check (TS)
   ┌──────────────────────────────────────┐
   │              End-to-end              │  Playwright + Electron,
   └──────────────────────────────────────┘  ≤5 hermetic scenarios
 ┌──────────────────────────────────────────┐
 │              Acceptance                  │  cargo integration,
 └──────────────────────────────────────────┘  vitest + MSW
┌──────────────────────────────────────────────┐
│                  Unit                        │  cargo test, vitest,
└──────────────────────────────────────────────┘  colocated *.test.ts
```

## Test layout

```
tests/
├── bash/                  # bats harness for the arch checks
│   ├── helpers/           # loader, vendored-bats runner
│   └── arch/              # drives tests/arch/ through its cases
├── fixtures/              # shared goldens (bash + rust + ts)
│   ├── kitsu/             # JSON:API responses
│   ├── history/           # watch-history samples
│   ├── hls/               # transport streams as base64 text, a master playlist
│   └── arch/              # stand-in checks the bats harness drives
├── picker-oracle/         # the season picker's checks (README inside)
│   ├── oracle.py          # model of docs/title-resolution.md, and the comparison
│   ├── fuzz.py            # the differential fuzzer's grammar of titles
│   ├── cases/             # hand-written pools with the docs' answers
│   ├── allowlist.json     # accepted disagreements, each with its reason
│   └── fixtures-golden.json  # every recorded picker fixture's outcome
├── tracker-map-oracle/    # the episode map's checks (README inside)
│   ├── oracle.py          # model of the tracker-entry rules, and the comparison
│   ├── allowlist.json     # accepted disagreements, each with its reason
│   └── fixtures-golden.json  # every recorded tracker case's map
├── steps-oracle/          # v0.19.0's Previous/Next/Continue rules over a closed grid (README inside)
│   ├── oracle.py          # the transcribed rules, and the grid of cases
│   └── test_oracle.py     # the model against v0.19.0's own unit tests
└── arch/                  # cross-cutting architectural invariants
    ├── i18n.sh
    ├── deferral_record.sh
    ├── linux_deps.sh / windows_deps.sh
    └── run-all.sh         # executes every check

backend/
├── src/                   # #[cfg(test)] mod tests inline
├── tests/                 # cargo integration tests (acceptance)
└── proptests/             # proptest-only suites

frontend/
├── src/                   # *.test.ts colocated with units
├── tests/acceptance/      # vitest + MSW
├── tests/acceptance-guard/ # the acceptance guard over fixture scenarios; runs in `pnpm test`
└── (e2e lives in electron/e2e/, see below)
```

## Running tests locally

```sh
# Every line runs from the repository root.
# Bash (the arch harness)
tests/bash/helpers/install-bats.sh    # one-time, pins bats-core + plugins
tests/bash/helpers/run-suite.sh

# Rust backend (on Linux and Windows it needs yt-dlp, ffmpeg and
# ffprobe on PATH: a few cases download through the real yt-dlp and
# ffmpeg and read the file with ffprobe,
# backend/src/commands/download_audio_real_tools_test.rs. CI runs the
# yt-dlp the packages bundle, from the pin in DEPS in
# electron/scripts/fetch-linux-deps.mjs and fetch-windows-deps.mjs,
# through .github/actions/bundled-ytdlp; its Windows leg runs the
# installer's ffmpeg, the zip pinned in INSTALL_TIME_DEPS in
# electron/scripts/fetch-windows-deps.mjs)
(cd backend && cargo test --workspace)
(cd backend && cargo test --test proptests)
# ... with the yt-dlp the packages bundle, as CI runs it (x86_64 Linux):
# the Linux fetcher stages it beside the packages' other tools, so it
# goes on PATH alone rather than with that folder
(cd electron && pnpm run fetch:linux-deps)
mkdir -p /tmp/ani-gui-ytdlp
ln -sf "$PWD/electron/build-resources/linux/bin/yt-dlp" /tmp/ani-gui-ytdlp/yt-dlp
(cd backend && PATH="/tmp/ani-gui-ytdlp:$PATH" cargo test --workspace)
# ... and as CI's Unix legs run it, under a temporary directory whose
# name a shell, a TOML string or a printf format reads specially
(cd backend && TMPDIR="$(sh ../tools/hostile-tmpdir.sh "${TMPDIR:-/tmp}")" cargo test --workspace)
# ... and as CI runs it, offline: every request that honours the proxy
# variables goes to a proxy that refuses it and records it, and the run
# fails if one headed off this machine, even with every test green.
# tools/offline-run/src/lib.rs says what goes around it. Add
# `-- --test-threads=1` to see each request beside the test that sent it.
# The guard is run as its binary: `cargo run` would hand the suite its
# package variables, and cargo rebuilds crates whose build scripts watch
# them, ring among them
(cd backend && cargo fetch --locked && cargo build --manifest-path ../tools/offline-run/Cargo.toml && CARGO_NET_OFFLINE=true "${CARGO_TARGET_DIR:-../tools/offline-run/target}/debug/offline-run" cargo test --workspace --all-features)

# Frontend
(cd frontend && pnpm test)
(cd frontend && pnpm test:acceptance)

# Electron main-process helpers (node:test over electron/lib/*.test.cjs)
(cd electron && pnpm test)

# Architectural invariants (always fast; ci_caches.sh, flag_overrides.sh,
# test_run_key.sh and electron_unit.sh, and the bats
# workflow-certification self-test, parse CI config with PyYAML —
# python3-yaml on Debian/Ubuntu — and fail without it)
bash tests/arch/run-all.sh

# The season picker against the model of its docs (tests/picker-oracle/README.md)
python3 -I -m unittest discover -s tests/picker-oracle -p 'test_*.py'
```

The integration tests under `backend/tests/` that start the real
backend binary keep it off your own profile on every platform:
`backend/tests/common` sets `ANI_GUI_TEST_PROFILE_ROOT` to each test's
temporary folder, and the backend then keeps its config, cache
(`metadata.sqlite`, images, the flags cache), state (history, offsets),
logs and default download folder under that one folder, ahead of the
XDG variables, `HOME` and the platform's folder APIs. Without it,
Windows would hand the binary the machine's own profile (`ani-gui-dev`
for a debug build, `ani-gui` for `--release`): it resolves those
folders through the known-folder API, which no other variable
redirects. On Linux and macOS `HOME` and the XDG variables would
redirect them, but under a layout that differs between the two; under
the root it is one layout everywhere. The variable is for the
backend's test harness only: nothing in the app sets it, and
`tests/arch/test_profile_root.sh` keeps its name to the module that
reads it, the backend's tests and these docs.
`backend/tests/profile_root.rs` starts a backend with it and with every
home and folder variable pointed at a sentinel folder, has it boot,
write its settings and its history, and checks that everything it
reports and writes is under the root and that the sentinel stays
empty. The sentinel proves something on Linux and macOS only, where
those variables are where a stray path would come from.

## End-to-end (Playwright + Electron)

The suite under `electron/e2e/` drives the packaged app: the e2e
package (`pnpm run package:e2e`, in `electron/dist-e2e/linux-unpacked/`),
which is the release's Linux package with a backend built for test
runs, so a flags file signed by the fixture test-run key can turn a
flag on. Every declared flag has a spec under `electron/e2e/flags/`
that runs it off and on ([Remote flags](./development.md#remote-flags)).
The e2e workflow also builds the release-shaped package in a job of
its own, checks its backend, and drives it with the three specs that
hold what a release must not have (`flag-overrides-release.spec.ts`,
`video-sites-release.spec.ts`, `anilist-release.spec.ts`), and those
alone; in the e2e suite's own run they skip, saying so. Every
spec launches the e2e package through
`electron/e2e/launch.ts`, which mutes it and refuses to open it on a
display someone may be looking at (`electron/lib/e2e-display.cjs`).
A spec that has to own what the app's stdout and stderr lead to — a
pipe it closes, a terminal it hangs up (`terminal-closed.spec.ts`) —
launches it with `spawnPackagedApp` from the same helper, as a plain
child process rather than through Playwright's driver, with the same
switches, display check, environment (a flags file the shell left set
dropped, `electron/lib/e2e-launch-env.cjs`) and policy guard (over the
app's output alone, since Playwright is not attached to its pages).

The same helper keeps the app off the network. A spec can set its
stubs only once the app is up, by which time the first page has
already made its requests. Every launch therefore points the app at a
local proxy that refuses every connection and records it
(`outboundAttempts`). The backend gets the proxy through the proxy
variables. Chromium gets it on its command line too, because on a
desktop whose proxy settings it reads (GNOME, KDE and the desktops
built on them) Chromium follows those settings instead of the
variables (`proxySwitches` in `electron/lib/e2e-launch-env.cjs`).
Loopback is exempt, so a spec's own local servers still answer.
`smoke.spec.ts` checks that a request only GitHub could answer ends up
at that proxy instead. `chromium-proxy.spec.ts` checks the same for a
request the main process's session makes. It launches the app on a
KDE desktop of its own, set to use no proxy, so it fails without the
switch on CI and on a developer's machine alike. Its second case
starts `spawnPackagedApp` under a program that prints the command line
it was handed in the app's place, and requires the switch there,
naming the proxy the environment names. A spec whose page should run
on stubs alone does four things: it finds the app's window with
`appWindow` before setting any route, sets `refuseUnstubbed`
(which takes that window) before its stubs, mounts the page again with
`remountFirstPage`, and asserts that no request was left unanswered.
`smoke.spec.ts` and `keyring-unresponsive.spec.ts` do. The window comes
first because when every route is set while the window is still being
attached, none of them reaches it.

With the video sources switched on, a play asks megaplay, zokoanime
and hianime, which that proxy refuses. A spec that wants such a play to
succeed stands the three sites in on this machine
(`electron/e2e/video-sites.ts`): a server per site, megaplay's
serving its pages recorded in `tests/fixtures/direct/`, zokoanime's its
recorded not-found card and a player page written as the host writes
one, both over the suite's own media, and hianime's answering as the
spec says,
named to the launch through `launchPackagedApp`'s `videoSites`, which
sets `ANI_GUI_TEST_VIDEO_SITES`. Only a test run of the e2e package's
backend reads that variable (at launch, in
`backend/src/sources/registry/launch.rs`, which `stand_in.rs` beside it
parses); a release's backend is built without the code. Every release-shaped
job, Linux and Windows, searches its backend for the name, and the
Linux release-shaped package is also run under
`video-sites-release.spec.ts`. AniList is stood in the same way, for a
spec that watches what the backend asks it and when
(`flags/video_sources_home_anilist_order.spec.ts`):
`electron/e2e/anilist-stand-in.ts` serves one origin that records every request and holds its answers,
named through `launchPackagedApp`'s `anilist`, which sets
`ANI_GUI_TEST_ANILIST`, read at launch by a test run of the e2e
package's backend alone (`backend/src/meta/anilist_stand_in.rs`).
The same release-shaped jobs search for that name, and
`anilist-release.spec.ts` runs the Linux one. The catalogue's rows that place a show
for such a play, and hianime's memory of a show with a recap, are
seeded from fixtures the backend's tests hold to what it reads
(`electron/lib/e2e-catalogue.cjs`). `electron/e2e/sources-play.ts`
launches and plays that way, and the specs under `electron/e2e/flags/`
named `video_sources_*` that use it run plays, checks, the show page
and a range download against the stand-ins. The download needs ffmpeg
on PATH, as a Linux install has it: yt-dlp's own HLS download leaves the
file's container repair to ffmpeg and warns without it, which the
backend reads as ffmpeg missing, so the app asks for ffmpeg in place of
downloading. The spec refuses to start without it.

`appWindow` hands the window over only once the app's router is
listening for link clicks. SvelteKit starts its router only after a
document's first navigation has finished. A link clicked before then
is the browser's to follow, and the browser loads the page from
scratch, which replaces the document and everything a spec had put on
it. The app's document marks the moment: the root layout's
`afterNavigate`, on the first navigation, queues a task that sets
`data-router-ready` on `<html>`. The callback itself runs just before
the router starts, and the task just after
(`frontend/src/lib/router-ready.ts`). Nothing in the app reads the
mark. The page `appWindow` returns waits for it in `goto`, `reload`,
`goBack` and `goForward` as well, whenever the document they leave it
on is the app's, since each of them can load a document from scratch
and resolves before the router starts. A document the app loads by
itself is not waited for: a locale change reloads the page, and so
does a spec's `location.assign` or `window.location.href`. Before
following a link after one of those, a spec calls `routerReady` from
the same helper. `router-ready.spec.ts` follows a link at the earliest
moment each path allows and checks that the document survived.

A stub answers through `answer` in `electron/e2e/stubs.ts`, never in
place inside Playwright. `answer` holds what the stub says at a local
stub server (`electron/lib/e2e-stub-server.cjs`) and sends the request
on to it, so the answer comes back over real HTTP through Chromium's
network stack, as the backend's does. The stub server answers an API
request as the backend would: the gate in front (the launch's secret as
the header, on every route; an empty 403 otherwise) and the
backend's CORS rules on the answer. A preflight never reaches it:
Playwright answers preflights itself, for any origin, so the CORS a
spec meets is the answer's own. An answer to the request made in place
loses its status and headers once the main process has a webRequest
listener on the window's session, as it has to add the secret header
(`electron/lib/secret-header.cjs`): every stubbed page then reads its
data as unreachable. `tests/arch/e2e_stub_server.sh` keeps
Playwright's in-place answer out of `electron/`.

Every spec takes `test` and `expect` from `electron/e2e/policy-guard.ts`,
not from `@playwright/test`, and `tests/arch/e2e_policy_guard.sh`
checks that each spec imports from it. The launch helper guards every
app it starts: it reads the app's output for content security policy
violations and for errors the renderer did not catch (a line the shell
relays as `[renderer:error] Uncaught …`), and for Svelte's
`derived_inert` warning, which says a page read a `$derived` whose
component, or a block in it, was already destroyed or on its way out,
and got its last value back (the packaged build writes only the
warning's address, `https://svelte.dev/e/derived_inert`). It reads
them on the first page too, and, for a launch through Playwright's
driver, in the page's console and its `pageerror` events as well. The
guard's `test` then fails a test on any such line it did not declare
with `expectViolation`. An error the renderer catches and logs itself
is not one of them, and no other Svelte warning is.

The helper reads the app's stdout and stderr from the moment the app is
spawned, for the guard and for the record a failing test reports of
what each app said and how it ended. Playwright's driver hands the
app's process over only once its launch has resolved, and the launch
waits until every page the app has open has finished attaching. A boot that
stalls holds the launch for as long as it stalls, two minutes on CI
before the boot's own deadline failed it, and everything the app wrote
meanwhile used to go unread, including the line saying why the boot
failed. The driver runs in the test's own process and spawns the app
through Node's `child_process.spawn`, so the helper replaces that
function and starts reading the streams as the spawn returns. If a
later Playwright starts the app some other way, the spawn goes unseen
and the app is read from the moment its launch resolved. The record
says so, and `app-output.spec.ts` fails.

That stall has one known shape, seen only on CI runners, in about one
Playwright run in sixty: the backend logs ready and the splash gets
through its first two steps, then nothing renders. The splash never
paints, the first page never commits, and at 120 s the app's
first-show deadline fails the boot. Sixteen seconds in, the splash has
already gone stuck without having painted, which no healthy launch
does. While Playwright's launch is pending, the helper watches the
app's output for that signature (`isBootStall` in
`electron/lib/cold-launch.cjs`, tested on recorded CI output). When it
appears, the helper kills that app outright through its own process
group, waits for its backend to stop and restores the profile as the
spec left it. It never asks the app to quit: a quit lets Playwright's
pending launch go on against a main process on its way out, and
Playwright's own listener then fails in a way nothing can catch, which
fails the test and tears it down under the relaunch. Then it launches
once more. A second stall fails the test, as does a stall in a launch
that names no `profile`. A stall in a launch whose test has already
been torn down (`tornDown` in `electron/e2e/policy-guard.ts`) fails
that launch with no relaunch, the test having failed already. Any
other failure propagates as it came. The relaunch is written to the
test's stderr with the abandoned launch's output, which the CI log
shows even when the test passes, and is attached to the test's
report. As soon as the
stall is seen, the test's timeout grows by the time the stalled launch
has taken and the most stopping it can take. A launch started less
than about 16 s before its test's timeout is not rescued: the timeout
comes before the stall can be seen.
`boot-stall.spec.ts` makes the stall in the packaged app with
Chromium's `--renderer-startup-dialog`, which pauses every renderer as
it starts, and runs the relaunch, a second stall, a launch without a
profile, and a stall whose test is torn down during the abandon.

A spec that plays a stream starts it as a viewer does, by clicking the
home page's Continue card (`electron/e2e/real-play.ts`), and the play
runs through the backend: its play route, its session and its stream
proxy. The one step it cannot take is the provider walk, since the
backend is kept off the network. Instead the spec's profile turns on
replaying resolved plays (`cache_resolutions`), and when the renderer's
play request arrives, the spec writes the row that play reads into the
backend's resolution cache, naming a stream the spec serves, before
letting the request through (`electron/lib/e2e-replay.cjs`).
`lanes.spec.ts`, whose subject is the connections each lane holds,
writes the row itself and asks the play route directly, before it
holds the resolve lane that route travels on. The row
is written with Node's built-in `node:sqlite` module, so the suite and
the Electron helper tests (`electron/lib/*.test.cjs`) need Node 22.13 or
later (CI runs them on Node 22). On Linux, the AppImage launcher's
tests (`apprun-sandbox.test.cjs`) also need `python3` (3.9 or
later): they run AppRun, and its stop handler on its own, under a
small subreaper written in Python, which stands in for a container
PID 1 that never reaps orphans, so the suite itself leaves none
behind there. For each launch it counts the children the launch ended
without waiting for. The launch's binary there is a stub that leaves
no process behind, so the count covers AppRun's own children, not
Chromium's helper processes. The row's key prefix,
insert statement, lifetime and fields are kept in
`electron/e2e/fixtures/replay-row.json`, and the backend's tests check
that file against what the cache reads
(`play_resolution_cache_e2e_row_test.rs`), so a change to the cache's
schema fails there, by name, and not as a play that times out. A
hand-off to an external player or Syncplay is never passed to the
backend, because with replays on it would launch the configured
program. The stub answers as the backend does when that program will
not start.

Each launch runs on a scratch profile the spec makes under the
system's temporary directory. The spec passes that directory to
`launchPackagedApp` as `profile`. The helper removes that path, and
nothing else, once the app has exited. Because the backend can go on
writing there briefly while it stops, the helper removes the path
again once the backend has had time to stop, or as the test worker
exits if that comes first. A launch that never starts has its profile
removed at once. `smoke.spec.ts` checks that the profile is gone after
the app quits. Two specs manage their profile themselves, removing it
in their own teardown and, if the launch fails, through the helper's
`removeAfterExit`: the keyring spec, whose profile also holds its
session bus, and the splash-stuck spec, whose restarted app outlives
the launch. Their teardown removes the profile once the process groups
it recorded for each app have emptied (`removeWhenGone` in
`electron/e2e/launch.ts`): the group the app's main process leads,
which its Chromium helpers share, and the group its backend leads.
Both outlive the main process, and a recursive removal that races one
of them fails with `ENOTEMPTY`. The ids are read while the main
process runs (`profileWriters`), and only waited on; a group still
occupied after the backend's bound to stop fails the test and leaves
the profile in place. `terminal-closed.spec.ts` launches through
`spawnPackagedApp`, which takes no profile: the spec looks at the
profile after the app has exited (for the single-instance lock) and
only then hands it to the helper's `removeAfterExit`. Two more launch
through the helper with `keepProfile`, which keeps the profile when the
app exits and when the launch never starts, and remove it themselves
with `removeAfterExit`: `settings-close.spec.ts`, which reads the
config the app saved as it closed, and
`flags/video_sources_relaunch.spec.ts`, which launches the app four
times on one profile, flipping the signed flags file between launches,
and removes the profile once the process groups of its last app have
emptied (`groupsLeft`). A worker that is killed before its app exits
leaves the profile behind.

The Node tests that make temporary directories (`electron/lib/`,
`tests/tools/`, `tests/complexity/`) remove them in their own
teardown.

Locally, the suite runs on Wayland, inside a private headless GNOME
Shell session that `tools/headless-wayland.sh` starts and tears down:

```sh
cd electron
pnpm run package:e2e  # when main, preload or the backend changed
../tools/headless-wayland.sh pnpm run e2e:fast
```

The session has its own runtime directory, D-Bus session, HOME and XDG
directories, and no `DISPLAY`, so the app's windows open on a
compositor nobody can see, and a setting changed on the desktop does
not reach it. It needs `gnome-shell`, `dbus-run-session`,
`dbus-update-activation-environment`, `setsid`, and systemd 254 or later
(`systemd-run`, `systemctl`) with a user service manager running: the
whole session runs in a transient scope of its own (the tool prints its
name, `ani-gui-wl-<suffix>.scope`), and what is still
running in it at the end — a service that daemonized, a process that
made a session of its own — is stopped by stopping that one scope. The command
runs without a terminal, so the tool is for the suite, not for an
interactive shell. The compositor keeps the desktop's system bus, which
it cannot start without; its settings forbid it to lock, since a lock
would reach the desktop's login session through that bus. Outside CI, a launch without the session — from a
desktop shell, or under `xvfb-run`, where the packaged launcher still
picked the desktop's Wayland compositor — throws before any window
opens, saying how to run the suite.

A spec stops the app it launched through `stopApp` in
`electron/e2e/launch.ts`, and nothing else but the exceptions
below. Playwright starts the app
in a process group of its own; `electron/lib/own-group.cjs` sends
SIGTERM to the app's main process alone, then SIGKILL to its group if
the app is still there, and only while the group is provably the app's:
its main process not yet reaped, leading the group, running the binary
it was launched from. (The abandon of a stalled launch, above, is the
one stop that sends no SIGTERM and kills the group at once.) SIGTERM to
the whole group would kill Chromium's
helpers in the same instant as the main process, and the app would
usually end by that signal instead of quitting
(`electron/lib/termination-signals.cjs`, which keeps Chromium from
aborting as it quits without its GPU process, a SIGTRAP the host's
crash reporter is called for, when it sees the GPU process die
first). An app that ends by a signal the stop did not send
crashed as it quit, or, before the stop, crashed or was killed from
outside it, and `stopApp` throws, failing the spec; the cold-launch retry's cleanup (`stopDeadApp`) discards that
error, as it does any other from stopping the launch it gives up on. What the app leaves in its group as it exits is killed in the
turn its exit is reported; after that nothing is signalled, since an
emptied group's id can be handed to someone else. The backend runs
outside that group and stops itself when the app's end of its stdin
closes. No test or tool picks a process out of the process table — by
name, path, command line, environment, or parent: a test that walked
from a relaunched app to its parent once signalled the user's service
manager and ended the desktop session. One reading comes close and is
the exception: the backend is found as the child of an app process the
test launched or verified as its own, running the backend binary,
while that process runs (`backendOf` in `electron/e2e/launch.ts`, and
`desktop-env.spec.ts`), and is only waited on or read, never
signalled. `tests/arch/own_processes.sh`
catches the usual spellings of such a selection (the selecting tools,
the parent-pid field's name, listings of `/proc`); its header lists
what it cannot see.

The suite's `test` (`electron/e2e/policy-guard.ts`) holds every spec
to the `stopApp` rule. A test that ends with an app it launched
through `launchPackagedApp` never handed to `stopApp` fails. If the
app is still running then — left running, or the app of a test that
timed out before its own stop had run — its teardown stops it, through
`stopApp`; an app that had already ended some other way, such as
Playwright's own `app.close()`, is reported and nothing is signalled.
`app.close()` waits for the app to quit with no bound of its own, does
not kill what the app left in its group and says nothing of a crash as
it quits. A spec may still call `app.close()` to watch the app quit by
itself (`keyring-unresponsive.spec.ts`), as long as `stopApp` follows.
The teardown also waits for any stop still under way, such as one the
cold-launch retry stopped waiting for, so the next test does not start
beside it. It waits, too, for a launch the test left under way, for up
to 20 s, and stops what that launch hands over; one still pending then
fails the test, named. Once the teardown has begun, the launch helper
starts no launch for that test while it is Playwright's current one:
the body of a test the worker stopped on an unhandled error goes on
running, and its app would be recorded after the teardown had stopped
the test's apps (`torn-down.spec.ts`, `torn-down-launch.spec.ts`).
`stop-app-guard.spec.ts` runs the guard's check. The guard runs the
specs rather than reading them: whether a `.close()` ends the app
depends on what its receiver is, which a `grep` cannot tell. It
does not see `spawnPackagedApp`'s children, which
`terminal-closed.spec.ts` stops itself and `chromium-proxy.spec.ts`
waits out (its child is a program that exits on its own), nor an app launched in a
`beforeAll`, outside any test; no spec launches one there.

CI runs the same suite on X11, under Xvfb (`xvfb-run`): GitHub's
runners have no Wayland. Wayland behaviour is covered by local runs
only. The launch helper accepts Xvfb only on a GitHub Actions runner
(`GITHUB_ACTIONS=true`), and refuses any Wayland session there.
`smoke.spec.ts` checks that the app landed on Wayland in the headless
session and on X11 in CI.

`terminal-closed.spec.ts` stops its apps itself, under the same
rules. The app it starts on a pipe is its own child, leading a group of
its own: it is stopped with `own-group.cjs`'s `stopOwnGroup` directly,
since it is not a Playwright launch, and `spawnPackagedApp` kills what
it leaves in its group in the turn its exit is reported, or the whole
group if the test worker exits while it is still unreaped. On a
terminal, the launcher it starts is the child of the terminal fixture
(`electron/e2e/fixtures/terminal/on-a-terminal.py`, which needs
`python3`): the fixture signals the launcher's group only before it
has reaped the launcher, kills what is left in the group once the
launcher has exited and before reaping it, and kills the whole group
if the spec's end of its stdin closes first, as it does when the test
worker exits. The app itself is the launcher's child, in a session of
its own outside that group (`electron/lib/linux-launcher.cjs`): a
killed launcher leaves it a SIGTERM where `setpriv` supports
`--pdeathsig`, and an app that does not quit on it outlives the test.
So do the launcher's two output relays (`cat`, each in a session of its
own) until the app and its helpers have closed their pipes.

`electron/lib/linux-launcher.test.cjs` runs the launcher with a
stand-in for the app's binary (`electron/lib/fixtures/app-stub.py`),
on that terminal fixture too, so it also needs `python3`; it is
skipped off Linux. Every process it signals is the launcher it
started, by pid or group, or the stand-in, by the pid the stand-in
recorded. Its AppImage cases start the launcher behind a stand-in for
the AppImage runtime (`electron/lib/fixtures/appimage-runtime.py`),
which deletes the packed binary, as an unmount would, once nothing
holds the pipe end it passed on fd 3; its watcher runs in a session of
its own and exits by itself once that has happened, or after 60 s.

One defect is visible only on Wayland. Under native Wayland with
software compositing (a virtual machine, a GPU that failed or is
blocklisted, `--disable-gpu`) a window that is not on screen gets no
animation frames, and the app's window is made hidden and revealed once
its page has drawn two of them. `reveal-without-frames.spec.ts` launches
the app with `--disable-gpu` (the launch helper's `switches`) and checks
that the boot completes and the splash hands over to the window. In the
headless GNOME Shell session the hidden window usually gets no frames,
so the spec fails there if nothing maps the window, and it also checks
that the wake mapped it (`electron/lib/app-window.cjs`). Not every
launch there needs the wake: in some, the page's rendered word arrives
before the wake is due. The spec then launches the app again, five
launches in all at most, and fails if none of them needed the wake. On
CI's Xvfb, X11 keeps hidden windows ticking with or without a GPU, so
the same spec passes there whether the wake works or not: CI cannot see
this defect, and only the local run of the packaged suite covers it.

One process is not launched by the helper: the app the splash's Restart
starts again (`splash-stuck.spec.ts`). It is outside the test's process
tree and group, reparented to the session's subreaper when its parent
exits, so `stopApp` cannot reach it and nothing may walk to it. The
spec takes its pid from what the app writes into the spec's own
temporary profile (the single-instance lock, a symlink to
`<host>-<pid>`), and signals that one pid only after `/proc/<pid>/exe`
shows it running the spec's own copy of the binary.
`splash-stuck.spec.ts` runs a hard-linked copy of
`dist-e2e/linux-unpacked/` whose `resources/frontend/build` holds a fixture
page (`electron/e2e/fixtures/first-page/`), so the late first page is
real and nothing in the app reads a test switch.

## Coverage targets

Layer-specific. CI fails on regression below the baseline in `coverage-baseline.json`, not on absolute floors.

The CRAP ceilings (`crap.*` in `coverage-baseline.json`) are a separate, firm gate. A PR that would push a file's CRAP score above `max_le`, or push the count of high-risk files above `high_risk_le`, must refactor (split files, extract helpers, cover more) to bring the code under the ceiling — raising the ceiling to fit new code is not allowed. The tool deliberately leaves `crap.*` untouched on `--update` so the policy is enforced mechanically, not just by reading discipline. A separate `--update-crap` opt-in lets a deliberate cleanup *tighten* the CRAP ceilings (it refuses to write any value looser than the current baseline).

The complexity side of CRAP comes from a parser per language: `tools/rust-ccn` (on `syn`) for `backend/src` and `tools/ts-ccn.mjs` (on the TypeScript compiler) for `frontend/src`. Each counts every function its parser finds — closures in Rust and arrow functions in TypeScript included, each a unit of its own, while a Rust async block is charged to the function that evaluates it — at 1 plus one per decision — `if`, `for`, `while`, `&&`, `||` in both languages; `match`, `where` and `?` in Rust; `case`, `catch`, the conditional `? :`, `&&=` and `||=` in TypeScript — and fails the job on a file it cannot parse, or on a root that does not exist or holds nothing to measure. What they do not measure, they print in the job log: Rust functions written inside an item-position macro such as `proptest!` are counted as that macro's block rather than one by one, and a closure written inside macro input (`assert!`, `tokio::select!`) counts for the unit around it, since macro input is not parsed (there the pipes of an empty closure still read as a `||` decision); decisions outside every function (the `for` of `impl Trait for Type`, module-scope code) are counted and charged to no file. Every file under a root is measured, listed as not measured, or fails the job. `ts-ccn` measures every script kind the compiler reads (`.ts`, `.mts`, `.cts`, `.tsx`, `.js`, `.mjs`, `.cjs`, `.jsx`); the coverage run instruments only `src/lib/**/*.ts`, so a measured production file outside that glob scores at zero coverage (test files are left out of the ranking). It lists `.svelte` components, declaration files, and `.html` (without an inline `<script>`), `.css` and `.json` as not measured, and counts the generated Paraglide output it skips (`src/lib/paraglide`, the compiler's output directory, and nothing else). `rust-ccn` measures `.rs` and lists `.sql`, `.json`, `.toml`, `.txt`, `.md` and `.tsv` as holding no Rust. A file of any other kind fails the job until its kind is measured or declared in the tool. To reproduce a run locally, generate both lcov files (`sh tools/rust-lcov.sh` from the repository root, which writes `backend/lcov.info`, and `pnpm run test:coverage` in `frontend/`), then run the commands of the "Compute CRAP" step in `.github/workflows/crap.yml` from the repository root. Both coverage runs generate the same property inputs every time: `tools/rust-lcov.sh` pins proptest's seed (`PROPTEST_RNG_SEED`), and the frontend's coverage run hands fast-check a fixed seed (`FAST_CHECK_SEED`, from `vite.config.ts`, applied by `tests/property-seed.ts`), so a file's coverage, and with it whether it crosses the high-risk bar, does not change with the property seed (inputs that depend on something else, such as a HashMap's iteration order, the clock or a test that reaches the network, can still move it); `tests/arch/coverage_seed.sh` keeps the pins in place. The ordinary test runs keep a fresh seed. The toolchain is the one `rust-toolchain.toml` pins, for CI's coverage jobs as for a local run: the workflows install stable, and rustup takes the pinned toolchain over it in the repository. The scorer's table lists the worst files and every file within five of the high-risk bar, so the ones a sliver of coverage would tip over are read from there, in the build log or locally, rather than kept anywhere by hand.

The percentage baselines (`rust.*`, `frontend.*`) are tighten-only by the same mechanism: `node tools/check-coverage-baseline.mjs --update` will *raise* a floor when the measurement is higher than the baseline, but refuses to lower it. A PR that drops coverage has to restore it (or write the missing tests at a different layer) rather than re-baseline. The CRAP rule says "you can't loosen the ceiling for new code"; this is the symmetric rule for the floor.

| Layer | Tool | Line | Branch |
|---|---|---|---|
| Rust core (proxy, cache, scraper, history) | `cargo llvm-cov` | 85% | 75% |
| Rust glue (HTTP API handlers) | `cargo llvm-cov` | 60% | — |
| Frontend lib/stores | vitest + c8 | 80% | — |
| Frontend components | vitest + c8 | 50% | — |
| E2E | scenario count | ≥5 | — |

## CI gates

Every PR runs all gating workflows; merge blocks until they're green:

| Workflow | Triggers | Gating |
|---|---|---|
| `bash.yml` | PR touches `tests/bash/**`, `tests/arch/**`, a script the suites execute, a workflow, or a composite action under `.github/actions/` | yes |
| `rust.yml` | PR touches `backend/**`, `tests/fixtures/**`, `rust-toolchain.toml`, `tests/picker-oracle/fixtures-golden.json`, `tests/picker-oracle/cases/**`, `tests/tracker-map-oracle/fixtures-golden.json`, `tests/steps-oracle/**`, `tools/hostile-tmpdir.sh`, `tools/rust-lcov.sh`, `tools/offline-run/**`, `.github/actions/apt-install/` or the workflow — decided by `tools/rust-workflow-filter.sh`, which `tests/bash/arch/rust_workflow_filter.bats` runs | yes |
| `rust.yml`, job `picker oracle agreement` | PR touches `backend/**`, `tests/fixtures/hianime/picker/**`, `tests/picker-oracle/**`, `docs/title-resolution.md`, `tools/alongside.sh` or the workflow — the same script | yes |
| `rust.yml`, job `picker oracle fuzz` | the same changes as `picker oracle agreement`; draws 20000 pools from the run number as its seed and prints the seed | yes |
| `rust.yml`, job `episode map oracle agreement` | PR touches `backend/**`, `tests/fixtures/tracker-map/**`, `tests/tracker-map-oracle/**`, `docs/title-resolution.md` or the workflow — the same script | yes |
| `rust.yml`, job `steps oracle agreement` | the same changes as the Rust pipeline; puts the grid `tests/steps-oracle/oracle.py` generates to the steps route in both switch states | its job always reports; whether it is required is the repository's ruleset |
| `frontend.yml` | PR touches `frontend/**` | yes |
| `e2e.yml` | always fires; its jobs do the work when the PR touches `backend/`, `frontend/`, `electron/`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `package.json`, `.github/actions/{apt,pnpm}-install/` or the workflow, and otherwise report a no-op (the e2e shards are skipped instead) | yes, its `Playwright + _electron` and `Electron helper tests (windows-latest)` jobs; `Playwright + _electron` passes only when the e2e package build and its four shards did ([below](#the-e2e-suite-in-ci-in-four-shards)); the build, the shards, and the release-shaped package and Windows backend jobs report without being required checks themselves |
| `arch.yml` | always | yes |
| `mutation.yml` | nightly cron + manual dispatch | no (informational) |
| `release-gate.yml` | every PR; the gate on stale trust evidence (`tools/trust-evidence-gate.sh`, which `tests/bash/arch/trust_evidence_gate.bats` runs) runs only when the PR changes the version in `electron/package.json`, as a release or a hotfix does — decided by `tools/release-filter.sh`, which `tests/bash/arch/release_filter.bats` runs, from the PR's own changes since it branched | its `release gate (trust evidence)` job always reports, passing when the gate passed or was not needed; whether it is required is the repository's ruleset |
| `packages.yml` | every PR; the builds run only when the PR touches `electron/package.json`, `electron/build-resources/**`, `electron/scripts/fetch-{windows,linux}-deps.mjs`, `electron/scripts/repack-appimage.mjs`, `electron/lib/{dep-staging,linux-launcher,appimage-tree,sandbox-probe}.cjs`, an `electron/electron-builder.*` config, an `.npmrc` (root or `electron/`), `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `package.json`, `backend/.cargo/**`, `rust-toolchain.toml`, `.github/actions/{pnpm,apt}-install/`, its filter, `tools/package-shape.sh`, `tools/appimage-catalog-check.sh` or the workflow — decided by `tools/packages-filter.sh`, which `tests/bash/arch/packages_filter.bats` runs, from the PR's own changes since it branched; also started by hand | yes, its `packages-build` job, which passes when the builds and the AppImage start-up check passed or were not needed |

### The e2e suite in CI, in four shards

`e2e.yml` builds the e2e package once, in its `e2e package build` job,
which also runs the Electron helper tests and lists every test in the
suite (`playwright test --list`). It hands the package to the four
`e2e shard (N)` jobs as one tarball and records the tarball's
checksum; each shard checks its copy against that checksum before
unpacking it, so all four test the same build. Each shard runs its
part with `playwright test --shard=N/4`, on a runner of its own.
Playwright deals out whole spec files, in order, by test count rather
than by time, so a long spec file stays whole in one shard and the
slowest shard sets how long the suite takes. Files are dealt in path
order, so where a file falls depends on its name and on how many tests
come before it. The focus-ring walks are four spec files
(`app-pages-`, `franchise-`, `home-` and `player-focus-rings.spec.ts`,
sharing `focus-rings.ts`) because as one file they took about eight
minutes of one shard. A shard runs under the
configuration the whole suite ran under: one worker, so one app at a
time on the shard's own Xvfb display, and no retries. What differs is
that each shard starts on a fresh runner, and a spec file may follow
other files than it did in one run of the whole suite. On CI the
config also forbids `test.only`, which would narrow both the run and
the list it is counted against to what it focuses.

The required check `Playwright + _electron` is a job of its own that
waits for the filter, the build and the shards, and reports however
they ended. It passes in two cases. When the filter sent the pull
request nowhere, the build reports its no-op and the shards are
skipped. Otherwise the build and all four shards have to succeed, and
between them the shards have to have run every test the build listed,
each exactly once. On CI the config writes a JSON report beside the
list and HTML ones (`electron/test-results/e2e-results.json`), and the
check reads each shard's: a listed test no shard ran, a test two
shards ran, a test with other than one result, a test the list does
not have, or a shard whose downloaded tarball, hashed again after its
run, has another checksum fails it. This part runs whenever the build
succeeded, a failed shard included, and its log gives each shard's
passed, failed, flaky and skipped counts beside the list's total. A
failing shard uploads its HTML report as `playwright-report-shard-N`.

### The Electron helper tests in CI

The main process's helper tests (`pnpm test` in `electron/`, node:test
over `electron/lib/*.test.cjs`) run twice in `e2e.yml`: as a step of
the `e2e package build` job on `ubuntu-latest`, and as the job
`Electron helper tests (windows-latest)`. Much of the main process
branches on the platform it runs on, and the Windows job is what runs
those branches under Windows' own path module, file system and process
model. A case whose subject is Linux's alone (for instance the
AppImage, its launcher and its tree's file modes, the `.deb` scripts,
the session watcher, process groups read from `/proc`, a POSIX shell)
skips there through node:test's `skip`, giving its reason, so the
run's report lists what it did not run and why; every other case runs
on both.
`tests/arch/electron_unit.sh` holds that both jobs run the suite. The
Windows job is a required check; the build job is not one itself, but
the required `Playwright + _electron` fails unless it passed.

### Packages built in CI

`packages.yml` builds the Windows NSIS installer on `windows-latest`
with `pnpm run package:win`, and the AppImage and the `.deb` on
`ubuntu-24.04` with `pnpm run package:release`, the commands a release
host runs, on a pull request, a tag or any commit a tag points at. A run
started by hand on a commit no tag points at builds test packages
instead, with `pnpm run package:win:branch` and `pnpm run
package:branch`, whose backend keeps the Debug page's flag overrides
(`tools/package-shape.sh` decides, and
`tests/bash/arch/package_shape.bats` runs it); each job then checks the
backend it built has the overrides route exactly when the shape says
so. The Ubuntu runner is pinned so a new runner image never
changes a release build unannounced. Nothing in the Linux packages
links against the runner's C library (the backend is static musl, which
the job asserts, and Electron, the AppImage runtime and the bundled
tools arrive prebuilt); the job's summary reports the newest glibc any
packaged binary needs.

Every AppImage it builds is then started the way the AppImageHub
catalog's test starts the released one: on an `ubuntu-22.04` runner
(glibc 2.35), in Xvfb at 800x600 with icewm, under `firejail
--noprofile --net=none --appimage`, with no network. The job, "AppImage
starts on the catalog's system", runs `tools/appimage-catalog-check.sh`,
which fails unless a window of the app's own class appears within 30
seconds and is still there 20 seconds later, the app's log shows its
backend ready and its first page rendered, and no startup failure is
logged; the catalog itself asks only for a visible window, which the
splash or the failed-startup dialog would give it. When the check
fails, the job keeps the app's log and a screenshot as the
`catalog-check-failure` artifact. A
release whose AppImage needs a newer glibc than the catalog's, as
v0.14.1's did, fails here rather than in the catalog. The firejail is
Ubuntu 22.04's own (0.9.66), where the catalog installs a 2023 build of
its own over it, so a failure particular to either firejail build
would show in one and not the other.
`tests/bash/arch/appimage_catalog_check.bats` holds the script's
verdicts against stand-ins for the X server, the window manager,
firejail and the app.

On a pull request it publishes no package: the AppImage goes to the
start-up check as a one-day artifact named `catalog-check-appimage`,
and nothing else is uploaded. Its `packages-build` job always
reports, so it is the one name the master ruleset requires: a
required name from a workflow-level path filter would wait forever on
every pull request the filter skipped. A Windows runner that GitHub
cancels fails that job and blocks the merge until the run is re-run,
as with the macOS leg of `rust.yml`.

A release run started by hand first runs the gate on stale trust
evidence, in the filter job, over the built commit's own trust listing:
when it refuses, nothing is built (`docs/sources.md`, "Stale evidence
blocks a release"). Started by hand it uploads the packages. They are
unsigned, as the hand-built release packages are. Beyond the AppImage's
start-up check nothing in CI installs a package or runs the app from
one, so the Windows installer and the `.deb` are still checked by hand
on a real machine. To build a branch, tag or commit:

1. On GitHub, open the repository's **Actions** tab and choose
   **Packages** in the list of workflows on the left.
2. Click **Run workflow** (top right of the run list). Choose the branch
   under "Use workflow from", or type a branch, tag or commit hash in
   the `ref` box, then click the green **Run workflow** button. Both
   builds use the one commit that ref named as the run began building.
3. Open the new run once it finishes (the Windows build is the slow
   one). Its summary page lists four artifacts
   under **Artifacts**, each named after the ref and the commit:
   `ani-gui-windows-installer-…`, `ani-gui-appimage-…`, `ani-gui-deb-…`
   and `ani-gui-sha256sums-…`; a run that built test packages (a commit
   no tag points at) ends each name in `-branch`, and its summary says
   which shape it built. Clicking one downloads it as a zip
   holding the one file. They are kept for thirty days (GitHub's default
   is ninety; a run's packages come to some 380 MB).
4. Unzip them into one folder and run
   `sha256sum -c --ignore-missing SHA256SUMS` there to check them
   against the hashes the build recorded (`--ignore-missing` lets a
   folder hold only some of them). On Windows,
   `Get-FileHash <file> -Algorithm SHA256` in PowerShell prints the
   hash to compare with the file's line (in capitals; the comparison
   ignores case). The Windows installer is
   unsigned, so SmartScreen warns before it runs: More info, then Run
   anyway.

For a release, run it on the release tag (a run on the tagged commit
builds the same release shape) and upload the three packages to the
GitHub release. Packages from a run on any other commit carry the flag
overrides and are never release files.

## The season picker

The picker that chooses a provider listing for a Kitsu entry is checked
two ways, both under `tests/picker-oracle/` (its README has the
commands): every recorded pool under `tests/fixtures/hianime/picker/`
must pick as `fixtures-golden.json` records, an ordinary `cargo test`;
and the picker must agree with `oracle.py`, a model of the decision
tables in `docs/title-resolution.md`, on every pool the model writes
out, unless `allowlist.json` carries the disagreement with a reason.
A differential fuzzer beside it (`oracle.py fuzz`) draws further pools
from a grammar of the docs' vocabulary, seeded, and holds the picker to
the model's prediction on each; every shape it has found is pinned in
`tests/picker-oracle/cases/fuzz-found.json`.

The rule for a reported mispick: it becomes a recorded fixture under
`tests/fixtures/hianime/picker/` — with a `MANIFEST.json` entry and an
expectation in the fixture test's table — in the PR that fixes it. A
shape the fuzzer finds on a synthetic pool is no reported mispick and
has no provider response to record: it is pinned as a case in
`tests/picker-oracle/cases/fuzz-found.json`. Neither replaces the
other; the oracle's README has the full rule. The
golden and the allowlist change only in a PR that changes the picker,
with the reason in the commit body. The model follows the docs: when
the model and the docs disagree, fix whichever is wrong and say which;
it is never bent to the picker.

## The episode map

The rules that file a Kitsu episode under a tracker's entry are checked
the same two ways, under `tests/tracker-map-oracle/` (its README has
the commands): every recorded case under `tests/fixtures/tracker-map/`
must map to the shape it names and as `fixtures-golden.json` records,
an ordinary `cargo test`; and the rules must agree with `oracle.py`, a
model of "Kitsu's episodes on a tracker's entries" in
`docs/title-resolution.md`, on every generated and recorded case,
unless `allowlist.json` carries the disagreement with a reason.

The rule for a reported tracker mismatch — progress on the wrong
entry, under the wrong number, or a completion at the wrong episode:
it becomes a recorded case in `tests/fixtures/tracker-map/anilist.json`
or `mal.json`, the evidence as the app's readers return it with the
shape the docs answer, in the PR that fixes it. The golden and the
allowlist change only in a PR that changes the rules, with the reason
in the commit body.

## The watch order's records

The watch order's decisions are the backend's (`backend/src/watch_order/`),
and two records hold what they answer:

- `tests/fixtures/watch-order/parity.json`: every decision for the fixture
  franchises (`runs.json`), the walk's served corpus and a fixed set of
  generated payloads, with the inputs each came from. The renderer's
  modules were held to it while they lived, which is how the port showed
  it decided as they did; now `parity_test.rs` holds the backend to it, so
  a change to a rule shows up as a changed record in its PR. Rewritten by
  `cargo test --lib write_the_parity_record -- --ignored`.
- `tests/fixtures/watch-order/scenarios/<suite>.json`: the inputs of each
  watch-order acceptance scenario (a franchise payload, the rows the
  history resumes, the order, the day, the episode) and the answer the
  route gives for them. The acceptance tests stub the routes with these
  answers and assert on what the renderer draws; `scenarios_test.rs`
  checks every answer against the backend, and the `scenario_*_test.rs`
  files assert the decisions the scenarios used to assert in the
  renderer. The Electron focus-ring walks
  (`electron/e2e/focus-rings.ts`) also serve some of these answers,
  looked up by the case's name: a case renamed or dropped fails those
  walks. A scenario's new inputs are written by running it with
  `WATCH_ORDER_RECORD=1`, then
  `cargo test --lib write_the_scenario_answers -- --ignored`
  (`WATCH_ORDER_SUITE=<suite>` for one suite) fills in their answers.

## The wire contract

The renderer's types for what crosses the HTTP seam (`frontend/src/lib/api.ts`,
`account/types.ts` and the modules beside them) are written by hand; no
generator makes them from the backend's structs. Two tests keep the sides
saying the same thing:

- `backend/src/api/wire_contract_test.rs` builds `backend/wire-contract.json`
  from the backend's own types — a full and a minimal sample of each
  response type the renderer reads, the fields each request body reads and
  requires, every value of each enum the renderer names (and the names the
  launch announces each connection lane under), the error envelope
  of every variant, and the values the renderer keeps a copy of (the Watch
  Later bridge cap, the names of the secret and refill headers, and the
  proxy's media URL shape; the Electron main process's own copy of the
  secret header's name is not in the contract, and
  `electron/lib/secret-header.test.cjs` holds it to the backend's source
  instead) — and
  `cargo test` fails until the file says the same. A field added to a
  published type, or a variant to a published enum, does not compile until
  the samples carry it.
- `frontend/src/lib/wire-contract.test.ts` holds each renderer type to that
  file through a spec the compiler derives from the type, and names each
  field where they disagree: missing, extra, optional when always sent (or
  the reverse), or of another JSON kind.

A change to what the backend sends fails the first; replace the file with
the contents its message prints, and the second then names what the
renderer's types must change. Both test files' headers list what they do
not hold, among them answers that are not a struct, map values, request
value kinds, and URLs built as text.

The tests' fake backend is held to the same types, so a fake does not keep a
test green on an answer no backend sends. An MSW handler names the route's
type at the answer (`HttpResponse.json<KitsuAnimeRef[]>([...])`), which the
type check reads; stream event data goes through `wire<T>`; the unit
tests' `fetch` stubs (`mockFetchOnce<T>`) and the stand-ins for API
functions and injected dependencies (`vi.fn<typeof f>()`) take the type of
what they replace. `frontend/tests/answers.ts` carries the MSW side:
`errorAnswer` for an error and its envelope, and `malformedAnswer` for an
answer that is wrong on purpose, so it reads as deliberate. The builders
that fill the fields a test does not care about with values the backend
sends (`kitsuRefAnswer`, `sessionAnswer`, `configAnswer` and the rest), with
`wire` and `malformedAs`, live in `frontend/src/lib/testing/wire-answers.ts`,
where the unit tests can reach them (they import nothing from outside
`src/`; `tests/arch/dep_direction.sh` holds that), and `tests/answers.ts`
re-exports them. ESLint refuses an `HttpResponse.json` with no type, or one
that types nothing, and app code importing through a path segment named
`testing` (but not a path built at run time, or a glob that reaches it
through a wildcard);
`tests/lint/typed-answers.test.ts` lists what it does not see, such as a
`vi.fn()` left untyped, which only review catches. When a renderer type
changes, the type check names every typed fake that no longer matches it.

## Fixture management

`tests/fixtures/` is the single source of truth for golden data, shared across all test layers.

- Each directory of recorded or synthesized fixtures carries a `MANIFEST.json` recording every fixture's source and SHA-256; `tests/arch/fixture_manifests.sh` checks each manifest against the files beside it. The hand-written inputs (`history/`, `arch/`) carry none.
- Every fixture is small and committed as an ordinary file; git-LFS is not configured.
- There is no refresh target. A fixture is re-captured or regenerated by hand, and its manifest entry is updated in the same change; `tests/fixtures/MANIFEST.md` has the details.

## Property-based testing

Targets:

- **Rust**: `select_quality` invariants, m3u8 rewriter idempotency, URL token roundtrip, history file parse/serialize roundtrip, cache TTL monotonicity.
- **TypeScript**: episode range parser (`"5-7"`, `"-1"`, `"5 6"`), search query sanitizer idempotency, Paraglide message-key existence in every locale.

Four small state machines are held to a reference model written from their documentation, compared after every step:

- a video source's health, `backend/src/sources/health_model_test.rs`: every sequence of up to eleven events (answers, each kind of failure, time up to or short of the trial, the clock set back, a restart) walked exhaustively, then longer sampled runs through the cache, a restart reopening it, with the outcomes the app's own readings make of what the site did (a site's error, a play's cut, Settings' Check). That run records through the health module, not through a source: that a card's check, a play the app prepares or the quiet check beside a guessed card's play that the site fails rests nothing is held by the sources' own tests;
- a sign-in whose bearer a tracker refused, `frontend/src/lib/account/refused-bearer-model.test.ts`: refusals, a reader of the bearer renewing it, renewals landing or failing and their saves, a new sign-in, a disconnect and the clock, against the real account store;
- the Continue rows' checks, `frontend/src/lib/history/checked-rows-model.svelte.test.ts`: start, press, forget, give up, check, the page ending and each bound firing, with and without cancellable bounds and rows checked from what was kept;
- the notices of tracker writes, `frontend/src/lib/account/write-notices.prop.test.ts`: progress and status writes for one show on two trackers and two accounts starting, held back by a rate limit, dropping, giving up after every try dropped, landing and being refused, and the viewer closing any notice, against the real toast stack. Every run of the file also goes through a few fixed interleavings besides the sampled ones.

The three frontend ones are fast-check `fc.commands` runs.

## Architectural invariants

Cheap grep / AST tests under `tests/arch/`. They fail loudly when boundaries erode.

| Invariant | Tool |
|---|---|
| No hardcoded English in `.svelte` files, or in `.ts` modules under `frontend/src/` (must go through `m.<key>()`) | custom ESLint rule `no-hardcoded-strings`, `i18n-ignore` escape; `tests/arch/frontend_i18n.sh` (grep for sentence-like template text in `src/routes/` and `src/lib/components/`) |
| Crate dependency direction (`cache` doesn't depend on `reqwest`, etc.) | `tests/arch/dep_direction.sh` (grep) |
| Only the backend's test harness names the test-only profile root (`ANI_GUI_TEST_PROFILE_ROOT`) | `tests/arch/test_profile_root.sh` (grep) |
| Every declared trust of a video source is listed once and has its row in `docs/sources.md`, and a trust is written out in full, in a trust file | `tests/arch/source_trusts.sh` (fixed strings over `backend/src/sources/trusts.tsv`) |
| A video source is named only in its own directory, the registry, the trust files, its site client, the trusts' re-measure example and a list that only shrinks (`tests/arch/provider_names.allow`), across every file under `backend/src`, `backend/examples` and `backend/tests` (and benches and a build script once there are any); under `frontend/src` and `frontend/tests` only a file on that list names one | `tests/arch/provider_names.sh` (grep) |
| No video source reaches into another source's module, and the offer (`backend/src/offer/`) names no source and nothing of the scraper | `tests/arch/provider_names.sh` (fixed strings) |
| A release is checked for stale trust evidence: `release-gate.yml` runs the filter and the gate on every pull request, `packages.yml` runs the gate before a release run started by hand builds anything, and the committed trust listing passes the gate on the day its newest trusted line was measured | `tests/arch/release_gate.sh` (PyYAML over the two workflows, each step's command compared whole; runs the gate) |
| The video sources' rollout switch is named only in the file that reads it (`backend/src/offer/mode.rs` and the `mode_*.rs` files beside it), the list of declared flags and the flag matrix; no other file under `backend/src` but a test spells its name | `tests/arch/rollout_switch.sh` (fixed strings) |
| The Electron main process opens with the warm-up of Node's lazy `performance` global (`electron/lib/warm-globals.cjs`), before anything can load fetch | `tests/arch/main_warm_up.sh` (grep); `electron/lib/warm-globals.test.cjs` runs the race the warm-up closes |
| The Electron helper tests run on Linux and on Windows: a `windows-latest` job and an `ubuntu-latest` job of `e2e.yml` each install the workspace and run `pnpm test` in `electron/` with no condition beyond the workflow's filter | `tests/arch/electron_unit.sh` (PyYAML) |
| The picker's recorded answers (`tests/picker-oracle/fixtures-golden.json`, `cases/`, `allowlist.json`, `tests/fixtures/hianime/picker/`) change only with the declaration lines of the versions its output is keyed under — the availability verdicts', the play rows', the reverse mappings' and the hianime memory's listing and rows — changed to text no earlier stamp held, and a stamp appended to `tests/picker-oracle/cache-stamp.tsv` | `tests/arch/picker_cache_stamp.sh` (git digests of the answers, each version's line read at column zero; `tests/bash/arch/picker_cache_stamp.bats` runs it); not seen: a picker change that moves no recorded answer (one pinned only by a Rust test beside the picker), a line changed without its value, a store filled by the pick and not declared, and the version a store joins the ledger at |
| Every cache key family the video sources keep is declared in `backend/src/cache/families.rs` and listed by `families::live()`, the registry the launch's reclaim reads: no Rust file under `backend/src/sources` but a `*_test.rs` file spells `:v<digit>` or `"source-`, and every family `families.rs` declares at column zero (`pub(crate) const NAME: …`, `pub(crate) fn NAME() -> String {`) is named on exactly one line of `live()`, and any other function at column zero is one the check names as declaring no family | `tests/arch/cache_families.sh` (fixed strings, lines at column zero); not seen: a prefix spelled in another shape or taken from another module, and whether a family should be read past its lifetime. The keys a case reaches are held to the registry at run time by `backend/src/cache/families_guard.rs` |
| No message for a show of one video (every message named `*_single` but the few whose suffix means something else) names an episode in its locale's words, which are the words each catalogue uses for one in the messages whose English names an episode, which the same file checks of those messages | `frontend/tests/copy/single-video-no-episode.test.ts` (vitest; `JSON.parse` over `frontend/messages/<locale>/*.json`); not seen: a film message not named `*_single`. `frontend/src/lib/play/single-video-copy.test.ts` holds the code to choosing those messages |
| No promise in app code under `frontend/src` is left floating without an explicit `void`: one is awaited, settled with a rejection handler, or discarded with `void`, and no promise-returning function goes to a callback typed to return nothing | `@typescript-eslint/no-floating-promises` and `no-misused-promises`, default options, over `.ts` and `.svelte` but the test files (`*.test.ts`, `*.spec.ts`) (`frontend/eslint.config.js`); a `void` is accepted by design, and that its promise settles itself is review's to check, not the linter's; not seen: a function a Svelte template hands over, to an element's event or to a component's prop, whatever the prop's type (`onclick={save}`, `onclick={() => save()}`, an `async` handler), as `no-misused-promises` does not read template attributes, while a promise dropped inside a handler's block body is seen by `no-floating-promises` |
| Every target a backend log call names with a string is one the default log keeps | `backend/src/logging_test.rs` (a `cargo test` that reads `target: "…"` as text and puts each to the subscriber the binary installs) |
| A file the backend keeps is saved through `backend/src/whole_file.rs`: outside it, no Rust file under `backend/src` but a `*_test.rs` file names a way to open one for writing (`fs::write(`, `File::create` and every constructor named after it, `File::options(`, `OpenOptions::new(`, std and tokio alike, a read-only use of the builders counted too) except a file on a list that only shrinks (`tests/arch/file_writers.allow`), on as many lines as its entry says | `tests/arch/file_writers.sh` (fixed strings); inline `#[cfg(test)]` cases are counted with their file; not seen: a writer under another name, and other ways a file gets written (`fs::copy`, a spawned program) |

## Mutation testing (deferred)

Trigger condition: CI green for 30 days with total CI duration under 8 minutes.

- **Rust**: `cargo-mutants` nightly, scoped to `proxy/`, `cache/`, `history/`, `scraper/`. Target survival rate < 15%.
- **TS**: `stryker-js` nightly, scoped to `lib/` (DOM mutation noise on components is too high).

## Asserting that something did not happen

A test that waits a fixed time and then asserts that no request went
out, no notice showed or no state changed cannot fail on a slow run:
the subject may not yet have reached the point where it would have
acted, and the negative passes without having checked anything. Wait
instead for a positive witness, something the subject does only once
it is past that point (the next request it sends, a state it reaches),
and assert the negative then. Where the action would begin before a
call returns, such as a click whose handler would send its request
straight away, count it where the request is made rather than where a
handler answers it, and the negative can be read as soon as the call
returns. Where the subject waits on a timer of its own before it
acts, as the topbar's live search waits for the typing to pause, the
witness is that timer's end: `frontend/tests/acceptance/scheduled-timers.ts`
follows the timers an action arms until each has fired or been
cleared, and what the subject asks on them is recorded as it asks.

A 0 ms timer is a sleep of the same kind wherever the page's requests
pass through MSW: one turn of the event loop is not known to carry
them to a handler. Where every stand-in lives in memory, as in the
unit tests and in acceptance cases built on a fake EventSource alone,
one turn drains every microtask and settles the question.

Motion in the acceptance tier has the same shape in both directions.
Under the tier's `element.animate()` stub a Svelte transition starts
its timed animation a task after the update that changed the DOM, an
element an outro holds stays in the DOM until that animation ends, and
a scripted scroll can wait a frame for layout. So the DOM change is no
witness for the motion it causes: read too early, "it moved" fails and
"nothing moved" passes without having looked. A motion scenario waits
for the recorder in `frontend/tests/acceptance/motion.ts` to report
`settled()` (no animation still running; the stub's
`animationsInFlight()` is the same count), or for the scroll to
appear in `scrolls`, and asserts then.

## Order and overlap against a mock server

A wiremock server records requests in the order its own thread reads
them. Two requests out at the same time, such as a lane's opener and
the page gathered behind it, can be recorded in either order on a
loaded runner, however far apart they were sent. Assert what such
requests asked for in any order
(`anilist_streaming_eps_fake_test::asked_in_any_order`). Where the
order is the point, read it from the AniList gate a test shares
(`share_for_tests`): `let_go()` lists the class of each request in the
order the gate let it go, `waiting()` counts the requests other than
retries and spare ones waiting for their turn, and `retries_waiting()`
counts the held-back fills whose retry ranks to go or runs.

A test that needs one request still out while another arrives holds
the first (`crate::held`) instead of delaying it and hoping the second
lands inside the delay. A test that needs a lookup inside a time
window, such as a pause's last second, takes it there on a paused
clock, which moves only from timer to timer, and lets the clock run
again once the requests are queued. Kitsu's mappings, cached first,
keep the network out of what that stretch waits for: a paused clock
jumps ahead while the runtime waits on a mock server's thread.

## Test-discipline expectations for AI agents

Every PR shows the red→green pair in `git log`:

```sh
git log --oneline --grep '^test(red)' | head -20
```

Reconstructing the spec from these commits should be readable. Tests are documentation of intent; commit messages are documentation of motion.
