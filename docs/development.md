# Development

This page covers the dev environment, the build pipeline, and debugging tips. For architecture, read `architecture.md`. For test discipline, read `testing.md`.

## Prerequisites

| Tool | Version | Purpose |
|---|---|---|
| Rust | pinned in `rust-toolchain.toml` | Rust sidecar backend |
| Node | 22.13+ (20+ for the frontend alone) | renderer + Electron shell; the Electron helper tests and e2e suite need 22.13 |
| pnpm | 9+ | package manager |
| `bats-core`, `bats-mock`, `bats-assert`, `bats-file` | pinned in `tests/bash/helpers/install-bats.sh` | bash tests |
| `shellcheck`, `shfmt` | latest stable | bash linters |
| `mpv` | any | optional escape-hatch player |
| `ffmpeg`, `ffprobe` | the distribution's on Linux; on Windows the installer's build, pinned in `INSTALL_TIME_DEPS` in `electron/scripts/fetch-windows-deps.mjs` | a few `cargo test` cases download through the real ffmpeg and read the file with ffprobe, on Linux and Windows, and fail naming the tool without them |
| `yt-dlp` | CI runs the build the packages bundle, pinned in `DEPS` in `electron/scripts/fetch-linux-deps.mjs` and `fetch-windows-deps.mjs`; locally any recent one on PATH | the cases among them that download through the real yt-dlp fail naming it without one |

## First-time setup

### Ubuntu / Debian (copy-paste)

Group these by what subsystem you intend to work on. You only need a group's tools when you're building or testing in that subsystem.

```sh
# Bash subsystem (the arch checks + their bats harness)
sudo apt install -y shellcheck python3-yaml
# shfmt is not in 24.04 apt; install the static binary:
sudo curl -sSL -o /usr/local/bin/shfmt \
  https://github.com/mvdan/sh/releases/download/v3.10.0/shfmt_v3.10.0_linux_amd64 \
  && sudo chmod +x /usr/local/bin/shfmt
```

```sh
# Rust sidecar backend
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
sudo apt install -y build-essential libssl-dev pkg-config
# On Linux `cargo test` runs a few downloads through the real yt-dlp
# and ffmpeg and reads them with ffprobe, and fails naming the tool
# without them
sudo apt install -y ffmpeg
# and a yt-dlp: any recent one on PATH runs those cases; CI runs the
# build the packages bundle, which docs/testing.md ("Running tests
# locally") says how to put on PATH once the repo is cloned
```

```sh
# Renderer + Electron shell (Node + pnpm via nvm)
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
# (open a new shell, or `source ~/.bashrc`)
nvm install 22   # packaging needs 22.12 or later, the e2e suite 22.13
# pnpm needs no separate install or version choice: package.json's
# packageManager field pins it, and corepack fetches that version.
corepack enable
```

```sh
# Quality of life (optional)
sudo apt install -y mpv jq ripgrep
```

### Then in the repo

Clone and run the one workspace install, which covers `frontend/`
and `electron/`; the frontend's install also sets up Lefthook and
writes the `pre-commit` / `pre-push` git hooks (`LEFTHOOK=0` skips
them for a single command, and `LEFTHOOK_EXCLUDE=<name>` skips one
check by its name in `lefthook.yml`; AGENTS.md §12 says when a
commit may do either):

```sh
git clone git@github.com:JoaoPucci/ani-gui.git
cd ani-gui
pnpm install
```

The bash test toolchain (vendored bats + plugins at pinned tags) is
POSIX by design — run this from a POSIX shell (Git Bash on Windows),
and only if you work in the bash layer:

```sh
./tests/bash/helpers/install-bats.sh
```

Verify the Rust toolchain, ending back at the root, where the dev
loop below starts:

```sh
cd backend
cargo --version
cd ..
```

### Other distros

Mostly same packages, different package manager. PRs welcome to add Fedora / Arch / openSUSE recipes.

## Dev loop

In order, starting from the repository root. The snippets hold pure
commands, one per line, and paste unchanged into bash, PowerShell,
or cmd — cmd has no `#` comment syntax, so the notes live out here
instead. The loop is supported on Linux and Windows; the two
long-running processes each get their own terminal, opened at the
root.

Step 1 — build the Rust sidecar (one-shot per Rust change):

```sh
cd backend
cargo build --bin ani-gui-backend
```

Step 2 — once per checkout, on x86_64 Linux only, stage the bundled
deps (Windows skips this: the dev launcher in step 4 stages its
own):

```sh
cd ../electron
pnpm run fetch:linux-deps
```

Step 3 — the Vite dev server with HMR, at `http://localhost:5173`
(keep running, own terminal):

```sh
cd frontend
pnpm dev
```

Step 4 — the Electron shell; spawns the sidecar, points at Vite
(keep running, own terminal):

```sh
cd electron
pnpm dev
```

Step 3 has to be answering before step 4 starts. The shell loads its
first page from Vite, and when that load fails — nothing is
listening, or Vite answers the page with an error status — it prints
the reason on its terminal (`[main] startup failed: …`) and exits
with code 1. Once Vite is serving the page, a dev launch waits as
long as the first paint takes — a cold Vite re-optimizing its
dependencies can keep it waiting a while — where a packaged build
gives up after two minutes. The backend gets the same two minutes to
answer at startup, in dev and packaged alike: both deadlines are
there for something that will never happen, not for something slow.

Step 2's position is load-bearing on a fresh checkout: it must run
after the first build, because the fetcher mirrors into
`backend/target/{debug,release}/bin` only for profile directories
that already exist — and before Electron, because the backend
snapshots that directory once at startup. Playback needs the staged
impersonating transport (the resolver's plain-`curl` fallback is
rejected by the provider); if you stage while Electron is already
running, restart it.

Do not run step 2 anywhere else — not on macOS, and not on other
Linux architectures: the fetcher downloads x86_64 Linux builds (the
same architecture every package ships for), and the staged directory
outranks PATH, so on any other host the incompatible binaries would
shadow a usable transport the host actually has.

Without the staging step the app still launches and browses metadata;
only stream resolution and downloads need the staged tools.

The Electron main process resolves the backend binary (`backend/target/debug/ani-gui-backend`), spawns it, and parses its stdout handshake — one `ANI_GUI_LANE <name> <url>` line per lane, then `ANI_GUI_LISTENING <url>` — to discover the loopback ports. The renderer reads the API's URL from `window.aniGui.apiBase` and the lanes from `window.aniGui.lanes` (both set by the Electron preload script), and sends each request to its lane ([architecture](./architecture.md#one-loopback-origin-per-class-of-traffic)).

## Build for distribution

```sh
cd electron
pnpm package          # AppImage only — fast iteration
pnpm package:release  # AppImage + .deb
```

On Linux the packages carry a backend built for
`x86_64-unknown-linux-musl`, which links its C library into the
binary instead of borrowing the system's glibc. A backend linked
against the build machine's glibc refuses to start on any system with
an older one, and the build machine is usually newer than the
systems the packages run on. Building it needs the musl target and a
C compiler for it, once per machine. Run the `rustup` line from inside
the repository: `rust-toolchain.toml` pins the toolchain cargo uses
here, and a target added from anywhere else goes on rustup's default
toolchain instead.

```sh
rustup target add x86_64-unknown-linux-musl
sudo apt install musl-tools   # musl-gcc, for the C the backend compiles in (SQLite, ring)
```

`musl-tools` is the Debian and Ubuntu package; Fedora calls it
`musl-gcc` and Arch `musl`.

`pnpm package`, `pnpm package:release` and the `dist` scripts build
that backend themselves (`pnpm run build:backend:linux`). The dev loop
keeps using the ordinary debug build.

The release scripts build the backend with `--no-default-features`,
which leaves out the Debug page's flag overrides
([Overriding a flag on this computer](#remote-flags)):
`build:backend:linux` here and `build:backend` for Windows. To package
a branch with the overrides, as the Packages workflow does on a run
started by hand on a commit no tag points at, use `pnpm run
package:branch` (AppImage and `.deb`) or `pnpm run package:win:branch`
(Windows). Never take release files from those.

Artifacts land in `electron/dist/`. No workflow triggers on a tag and
nothing publishes installers: release files are uploaded to the GitHub
release by hand. They can come from either of two places.

- **The Packages workflow.** `.github/workflows/packages.yml`, started
  by hand on the release tag, builds all three packages on GitHub's
  runners with the same commands as below and keeps them as run
  artifacts for thirty days, with a `SHA256SUMS` naming them. "Packages
  built in CI" in `docs/testing.md` has the steps. A run on a tag, or
  on any commit a tag points at, builds with the release scripts; a run
  on a commit no tag points at builds test packages with the branch
  scripts above, whose backend has the flag overrides, and checks that
  it does. A release run refuses to build when the trust evidence is
  stale.
- **A matching host**, with the commands below, after running the
  trust evidence gate by hand from the repository root of the release
  commit on Linux:
  `sh tools/trust-evidence-gate.sh backend/src/sources/trusts.tsv "$(date -u -d '+9 hours' +%F)"`
  ([Stale evidence blocks a release](./sources.md#stale-evidence-blocks-a-release)).

(The e2e workflow also runs `pnpm run dist` on Linux, in its
release-shaped job, and checks the backend it packages. The package
the end-to-end suite drives is a different one, `pnpm run
package:e2e`, written to `electron/dist-e2e/`: see
[Remote flags](#remote-flags). The Packages workflow builds every
package on a pull request that changes how one is built, publishing
none of them; on that pull request and on a run started by hand it
also starts the AppImage the way the AppImageHub catalog's test does,
as "Packages built in CI" in `docs/testing.md` describes.)

| Target | Host | Command |
|---|---|---|
| `.AppImage` + `.deb` | x86_64 Linux | `pnpm package:release` |
| NSIS installer (`.exe`) | x64 Windows | `pnpm package:win` |

The host architectures are load-bearing, not a formality: the dep
fetchers stage hard-coded x86_64 assets and the AppImage repack
prepends an x86_64 runtime, so a build on any other architecture
produces a package with incompatible executables or fails outright.

The `electron-builder` config declares no macOS target; nothing
produces a `.dmg`. The dev loop (Vite + Electron from source) runs
on Linux, where `fetch:linux-deps` stages the transport playback
needs, and on Windows, where the `dev` launcher stages the bundled
tools itself before starting Electron. The launcher is a Node
script, so pnpm's script shell — `cmd.exe` on Windows, regardless
of the invoking terminal — has no shell-dialect syntax to trip
over. On macOS the app launches and browses metadata, but no
fetcher stages a transport there, so stream resolution falls back
to a plain `curl` the provider rejects. No macOS artifact is built
or shipped.

## Logging and debugging

The backend uses [`tracing`](https://docs.rs/tracing). Adjust verbosity by setting `RUST_LOG` before launching the backend (or the Electron shell that spawns it). bash:

```sh
RUST_LOG=ani_gui=debug,axum=info pnpm --dir electron dev
```

PowerShell:

```powershell
$env:RUST_LOG = 'ani_gui=debug,axum=info'; pnpm --dir electron dev
```

cmd:

```bat
set RUST_LOG=ani_gui=debug,axum=info
pnpm --dir electron dev
```

With `RUST_LOG` unset the filter is `ani_gui=info`: the backend's own lines at `info` and above, and nothing from the libraries under it. A log call that names no target gets the path of the module it sits in (`ani_gui::app`, `ani_gui::retired_provider`, `ani_gui_backend` for the binary), which is what that filter keeps, and every log call in the backend is written that way. One that named a target of its own outside `ani_gui` would be written and dropped unless `RUST_LOG` named that target too; `backend/src/logging_test.rs` fails on one, as far as it reads (its header says what it does not see). The default filter (`DEFAULT_LOG_FILTER` in `backend/src/lib.rs`), the read of `RUST_LOG` (`backend/src/bin/backend.rs`) and the subscriber (`backend/src/logging.rs`) are the same code on every platform.

There is no log file: the backend writes to its own stderr/stdout, and the Electron shell relays both to the terminal it was launched from (prefixed `[backend]`, alongside `[renderer:*]` console lines, tagged with the level Electron reports for each: `verbose` for `console.debug`, `info` for `console.log` and `console.info`, then `warning` and `error`). A packaged build launched from the desktop has no terminal, so to capture its logs start the executable from a shell with output redirected to a file. If that terminal closes, or the reader of a pipe the output goes to exits, the app stops writing its log (`electron/lib/stdio-guard.cjs`). Closing the terminal also asks an app running in its foreground to quit, and it does; one started in the background (`& disown`), or one whose pipe reader exited, carries on until it is quit. On Linux the packaged launcher (`ani-gui`, `electron/lib/linux-launcher.cjs`) keeps the app off the terminal it was started from: the app reads `/dev/null`, its output reaches the terminal through the launcher, and closing the terminal, Ctrl-C or a `kill` of the launcher reaches the app as one SIGTERM. Only that one. A second Ctrl-C, or a second `kill` of the launcher, that comes more than half a second after the first ends the app by force, as a second Ctrl-C does for `docker compose up`: the launcher sends SIGKILL to the app's process group, which holds the app and the helpers it started, prints `[launcher] a second stop: ani-gui ended by force (SIGKILL); what it changed in its last moments may not be saved`, and exits with 137. The backend, in a group of its own, stops itself when the app's end of its stdin closes. The app treats a signal sent to it alone, however many times it comes, as the same quit (`electron/lib/termination-signals.cjs`, until the session's end has been announced), so short of a SIGKILL to the app's pid, or a signal to its whole process group while the app can still answer it, this is how a stuck quit is cut short from the terminal. It is the person's explicit override, and what the quit had not yet written is lost, settings changed in the last moments included, and the profile's lock is left for the next launch to take over. The signals one event delivers arrive well inside that half second (a closed terminal's SIGHUPs and SIGCONT, a session's SIGTERM and SIGHUP to every process, under a millisecond apart), and a SIGHUP never forces: closing the terminal after a Ctrl-C leaves the quit running. A logout or shutdown is a SIGTERM to the launcher too, so one that comes more than half a second into a quit started from the terminal also ends it by force. Ctrl-Z suspends the launcher alone, and the app runs on. A launcher killed outright (`kill -9`) leaves the app a SIGTERM where `setpriv` supports `--pdeathsig`. An app restarted from the splash's Restart on the `.deb` is no longer the launcher's child: it keeps relaying its output through the launcher's pipes while the terminal is open, but a closed terminal or Ctrl-C never reaches it, so it runs until it is quit. A process that holds the terminal itself, as the binary run directly (`ani-gui.bin`) or `pnpm dev`'s Electron does, ends with an abort (SIGABRT) when it exits after its terminal has closed, once it has shut down: Node puts the terminal's settings back on the way out, and on a closed terminal that step aborts. Started with all three of its stdin, stdout and stderr off the terminal (`</dev/null >log 2>&1`), it exits cleanly.

The renderer runs under a content security policy ([architecture](./architecture.md#the-renderers-content-security-policy)). A refusal shows up on the terminal as a `[renderer:error] Refused to …` line, usually naming the directive. A dev window that stays blank, or a poster, stream or animation that quietly never loads, is worth checking against those lines first.

A packaged build whose startup fails — the backend does not start, or the window never gets its first page — says so in an error dialog before it exits with code 1: in the app's language, with the failure's own message as the detail (the same text the `[main] startup failed:` log line carries). The dialog closes by itself after a minute. A dev launch shows no dialog; the reason is on its terminal.

The player logs which level of an HLS stream it loads and plays with `console.debug`, which the shell relays as `[renderer:verbose]` lines:

```
[renderer:verbose] [play] quality: start: 1080p (level 2, 5.0 Mbps) …
[renderer:verbose] [play] quality: playing 1080p (level 2, 5.0 Mbps) …
[renderer:verbose] [play] quality: stall: 1080p (level 2, 5.0 Mbps) → 720p (level 1, 2.8 Mbps) …
```

`start` is the level the stream began at, `playing` each change of the level on screen, and every other change names its reason (`stall`, `fragments-failed`, `level-failed`, `followed`, `healthy`, `pick`, `auto`). A level whose segments turn out to be encoded at another height than its playlist lists says so once, as `level 0 encodes 480p; its playlist says 360p`. From then on the log names that level by both heights — `480p (level 0, listed 360p, 0.8 Mbps)` — because the player moves through the levels in the order their playlists declare.

The streaming proxy port is logged at startup:

```
INFO ani_gui::proxy: stream proxy listening on 127.0.0.1:42337
```

Use it to inspect proxied requests with `curl`. In Windows
PowerShell spell it `curl.exe` — bare `curl` there is an alias for
`Invoke-WebRequest`, which rejects `-sI`:

```sh
curl -sI http://127.0.0.1:42337/healthz
```

## Useful environment variables

| Variable | Purpose |
|---|---|
| `RUST_LOG` | tracing filter |
| `ANI_GUI_UPSTREAM_BASE` | dev/test only; redirects `meta_http` to a wiremock instance |
| `VITE_ANI_GUI_API_BASE` | browser-only dev: point the Vite renderer at a separately-running backend. The backend refuses every API request from such a tab (see the question below) |
| `ANI_GUI_UNATTENDED` | set to `1` by a harness with nobody at the screen (the e2e launch helper and the backend's integration tests always do): a packaged build whose startup fails then exits at once instead of showing its error dialog, and the backend never fetches the live remote flags file, taking its flags from `ANI_GUI_TEST_FLAGS_FILE` or the defaults ([Remote flags](#remote-flags)) |
| `ANI_GUI_TEST_FLAGS_FILE` | only with `ANI_GUI_UNATTENDED=1`: a flags file, in the remote file's format, that the test run's flags come from. A `true` in it counts only when a `.minisig` beside it verifies under the build's keys, as for the live file, or, in a backend built with the `test-run-key` feature, under the fixture test-run key ([Remote flags](#remote-flags)). Ignored on any other launch |
| `ANI_GUI_TEST_FLAG_OVERRIDES` | only with `ANI_GUI_UNATTENDED=1`, and only in a backend that has the Debug page's flag overrides: `1` makes the test run read the profile's saved overrides, which a test run otherwise never does ([Overriding a flag on this computer](#remote-flags)). The e2e launch helper sets it only for a launch that asks (`flagOverrides`) |
| `ANI_GUI_DEV` | forces the dev data profile (`ani-gui-dev` dirs) — see below. Auto-set by the Electron dev launcher; rarely needed by hand |
| `ANI_GUI_TEST_PROFILE_ROOT` | the backend's test harness only, never set by the app or by hand: roots the backend's whole profile (config, cache, state, logs, default downloads) under one folder on every platform, ahead of everything else here. The backend's integration tests set it ([Testing](testing.md#running-tests-locally)) |

**Dev data isolation.** Any source-built backend (`cargo run`, the
standalone browser-dev flow above, the Electron dev launcher) is a debug
build, and debug builds resolve all ani-gui-owned dirs — config, cache,
`metadata.sqlite`, state — under `ani-gui-dev` instead of `ani-gui`. That
keeps a dev build from migrating the installed app's DB forward, which
the older release binary would then refuse to open. The shipped binary is
built `--release`, so it uses the real `ani-gui` dirs. Set `ANI_GUI_DEV`
to force the dev profile from a release build (e.g. to test migrations
against throwaway data).

Only one instance of the app runs per profile; a second launch on the
same profile hands over to the running one and exits. The Electron shell
puts its own profile (and with it that lock) under `ani-gui-dev` when the
dev launcher's `ELECTRON_DEV=1` or `ANI_GUI_DEV` is set, so `pnpm dev`
runs beside an installed copy. A bare `electron .` with neither set uses
the installed app's shell profile, and hands over to it if it is running.

## Remote flags

The maintainer can switch a declared flag without a release by editing
`flags.json` on the repository's `flags` branch (and, to turn a feature
on, signing it). What a flag may do, and which values need the file
signed, is in
[`architecture.md`](./architecture.md#remote-flags). Only a flag
declared in `backend/src/flags/mod.rs` (`DECLARED`) has any effect. A
build ignores names it does not declare and values its declaration
does not list.

**Creating the branch (once).** The branch holds `flags.json` and,
once the file is signed, its signature `flags.json.minisig` and a
`.gitattributes` that keeps both byte for byte (see
[Signing the flags file](#signing-the-flags-file) below). It is not the
default branch, so the `master` ruleset does not cover it. These
commands create it in a separate worktree next to the checkout. Run
them in bash from the repository root:

```sh
git worktree add --detach ../ani-gui-flags
cd ../ani-gui-flags
git switch --orphan flags
printf '{ "flags": {} }\n' > flags.json
git add flags.json
git commit -m "chore: start the remote flags file"
git push -u origin flags
```

On another checkout, once the branch exists, make the same worktree
from the repository root (the same two commands in bash and
PowerShell):

```sh
git fetch origin flags
git worktree add ../ani-gui-flags flags
```

Until the branch exists, every launch gets a 404 and uses the
defaults, which is also what an empty `flags` object does, and each
session retries the file after 3, 10 and 30 minutes and then hourly.
Create the branch before the first release that carries this.

**The format.** One JSON object with a `flags` object inside, each flag
`true` or `false`. Flags are default OFF, and any read failure means
OFF: a flag the file does not mention, or one it gives any other value,
is off. `true` turns a flag's feature on, and counts only in a signed
file (see [Signing the flags file](#signing-the-flags-file)); `false`
counts in any file. A release declares two flags: `hero_airing_first`
(the home hero's airing preference, in
[`architecture.md`](./architecture.md#the-hero-banner)) and
`video_sources` (the rollout switch for the video sources, in
[`sources.md`](./sources.md#the-rollout-switch)); a test-run
build also declares the probe the end-to-end suite drives. The shipped
build trusts the maintainer's key
([Signing the flags file](#signing-the-flags-file), step 2), so a file
like this, signed with it, turns the airing preference on:

```json
{
  "flags": {
    "hero_airing_first": true
  }
}
```

An unsigned file, or one whose signature is stale, keeps every `false`
and loses every `true`, so each feature it would turn on stays off on
every install.

**Changing a flag.** Edit `flags.json` in the worktree above, not in
GitHub's web editor, and publish it. Once `flags.json.minisig` is on
the branch, publish every edit with step 3 of
[Signing the flags file](#signing-the-flags-file): the signature covers
the whole file, and an edit pushed without a fresh one turns off every
feature the file turns on (step 3 says how long). Until then the file
is published unsigned, and a `true` in it changes nothing. In bash:

```sh
cd ../ani-gui-flags &&
  git pull &&
  python3 -m json.tool flags.json &&
  git commit -am "chore: turn some_feature off" &&
  git push
```

In PowerShell (on `py -3`, see step 3):

```powershell
& {
  Set-Location -ErrorAction Stop ..\ani-gui-flags
  git pull
  if ($LASTEXITCODE -ne 0) { throw 'git pull failed' }
  py -3 -m json.tool flags.json
  if ($LASTEXITCODE -ne 0) { throw 'flags.json is not valid JSON' }
  git commit -am "chore: turn some_feature off"
  if ($LASTEXITCODE -ne 0) { throw 'git commit failed' }
  git push
  if ($LASTEXITCODE -ne 0) { throw 'git push failed' }
}
```

Each command runs only if the one before it succeeded, so a file that
is not JSON is never committed or pushed.

`python3 -m json.tool` checks only that the file is JSON. Two other
mistakes get past it and fail differently:

- **The wrong shape** (no `flags` object at the top, for example) is
  treated like malformed JSON. Each launch counts it as a failed fetch
  and keeps the copy it cached, so the change does not apply, and the
  values that copy holds stay in force for up to seven days.
- **A wrong name or value** (a misspelt flag, `"true"` as a string, a
  value the declaration does not allow) puts that flag back at its
  default, off.

So after pushing, wait out the five-minute CDN cache, launch the app,
and confirm the values with `GET /api/flags` (below), from the
DevTools console of an Electron dev run (`pnpm dev` in `electron/`
opens one), since the API answers only requests carrying the
launch's secret.

**Turning a feature off again.** Set its flag to `false`, or remove its
entry, and publish the file as above. Any file may do that, signed or
not. Removing the whole file, or the branch, also works in the end. But
installs then get a 404, which counts as a failed fetch, so each one
keeps the copy it cached for up to seven days.

**How long until installs see it.** `raw.githubusercontent.com` serves
the file with `Cache-Control: max-age=300`, so the CDN can return the
old copy for up to five minutes after a push. After that, each install
picks up the change the next time it launches, when the file arrives
within that launch's two-second cap. A launch on a slow connection that
misses the cap keeps fetching in the background and caches the file,
so it applies from the launch after. Worst case: one launch delay;
never stuck unless the file can't be downloaded at all during an entire
session. An app already running keeps the flags it decided at launch
until it is restarted. An install that cannot reach GitHub at all keeps
its cached copy for up to seven days, then uses the defaults.

To see what a running backend decided, read
`GET <api base>/api/flags` from the DevTools console of an Electron
dev run (`pnpm dev` in `electron/` opens one), which has the launch's
secret the API asks for:

```js
fetch(`${aniGui.apiBase}/api/flags`, {
  headers: { "x-ani-gui-internal-secret": aniGui.internalSecret },
}).then((r) => r.json());
```

It returns every declared flag's value and
where they came from (`origin`: `file`, `cache` or `defaults`, or
`test` in a test run). The
backend logs the decision at `info` as `remote flags settled`, with the
same origin, and each fetch that gets a valid flags file logs the
signature's verdict as `flags file signature checked` (`Verified`,
`Unsigned` or `Invalid`). The app's window gets the same values from
the preload, as `window.aniGui.flags`.

The airing preference can also be checked without DevTools, in any
build: open Home, then the diagnostics page (**Debug** in the rail).
Its "Home banner pick" section shows the flag's value, where the
launch's flags came from, and every trending show the last pick read
with what it did with each, so an airing show taken ahead of a
finished one, or none airing that week, is visible there
([`architecture.md`](./architecture.md#the-hero-banner)).

**Development and test runs.** `pnpm dev` is a normal launch: it reads
the live file, so a flag flipped on the branch reaches a dev run too,
and then lays the Debug page's overrides over it
([below](#remote-flags)). Test runs never read
either. The end-to-end launch helper and the backend's integration
tests set `ANI_GUI_UNATTENDED=1`, and their flags come from
`ANI_GUI_TEST_FLAGS_FILE` or the defaults (see the table of
environment variables above), with no override unless the test asks
with `ANI_GUI_TEST_FLAG_OVERRIDES=1`. That file is admitted like the
live one, so it turns a feature on only with a `.minisig` beside it
that verifies under the build's keys.

A backend built with the `test-run-key` cargo feature also accepts a
test run's `.minisig` made with the fixture test-run key, so a backend
test (unit or integration) and the end-to-end suite can turn a feature
on. It also declares `test_run_probe`, a flag that gates nothing, so
the suite can drive the mechanism in each state whether or not a real
flag is declared. That key's secret is public: it is derived from a
fixed seed in `backend/tests/fixtures/flags-signature/make.py` (the
suite's own signer, `electron/e2e/flags-file.ts`, derives it the same
way and is checked against those fixtures), and the fixtures' README
says which files it signs. The live file is never trusted under it, in
any build. `cargo test --all-features` (CI and the pre-push hook)
builds the backend's tests with the feature, and the coverage run
without it, so its tests run both ways. A `cargo test --all-features`
run also leaves a debug `ani-gui-backend` built with the feature in the
target directory; it trusts the key only in a test run
(`ANI_GUI_UNATTENDED=1`), and nothing is packaged from there.

The end-to-end suite runs a package of its own, `pnpm run
package:e2e`. It is the release's Linux package except for two
things, which keep it apart from a release (inside, its name, id and
version are the release's): its backend is built by
`build:backend:e2e` with the feature, into `backend/target-e2e/`,
which no release configuration reads; and it is an unpacked tree only,
in `electron/dist-e2e/`, with no AppImage or `.deb`
(`electron/lib/e2e-package.cjs`). No release script enables the
feature, reaches that build or packages with that configuration, which
`tests/arch/test_run_key.sh` checks for both platforms' scripts. In
CI the e2e workflow builds the release-shaped package (`pnpm run
dist`) in a parallel job and checks that its backend holds neither the
key nor the probe, and checks that the e2e package's backend does hold
the key, so the search is one that can find it. Another parallel job,
on Windows, builds the backend with the script a Windows release runs
(`pnpm run build:backend`) and makes the same key and probe search on
it, and checks that it names no VC++ runtime DLL. The Packages
workflow (`.github/workflows/packages.yml`), which builds the release
files, makes the same key and probe search on the backend of each
package it builds: the Windows installer's and the AppImage and
`.deb`'s. `tests/arch/test_run_key.sh` holds that all four searches
exist. Each also searches for `ANI_GUI_TEST_VIDEO_SITES`, the variable
through which a test run of a build with the feature stands the video
sources' sites in, and for `ANI_GUI_TEST_ANILIST`, through which it
stands AniList in (`docs/testing.md`, end-to-end); the e2e package's
backend is checked to hold both names too.

**Overriding a flag on this computer.** A build that is not a release
(`pnpm dev`, a package built from a branch, the e2e package) has a
"Flag overrides" section on the Debug page (**Debug** in the rail).
Each declared flag gets Off, Default and On. Default is no override:
the flag follows the signed file, then the cache, then the defaults,
and the line under the choice says what Default gives this launch and
where that came from. Off and On beat all of those, the signature rule
included. A choice is saved in `flag-overrides.json` beside
`config.toml` in the profile's config directory (`ani-gui-dev` for a
dev run), and applies the next time ani-gui starts: quit the app and
start it again, then the section shows the flag's origin as an
override. To try it in a dev run:

1. `cd backend && cargo build --bin ani-gui-backend` (the debug build
   has the overrides; nothing to pass).
2. `cd ../electron && pnpm dev`, open **Debug** in the rail, and pick On
   for `hero_airing_first` under "Flag overrides". The section says the
   change applies the next time ani-gui starts.
3. Quit the app and run `pnpm dev` again. The section now shows the
   flag on, from an override on this computer, and the "Home banner
   pick" section shows the same.
4. Pick Default and start the app again to give the flag back to the
   signed file.

A release has none of this: its backend is built without the
`flag-overrides` cargo feature, so it has no override route, and the
Debug page shows no such section. The feature is a default one, so
`cargo build`, `cargo test` and `cargo clippy` carry it; pass
`--no-default-features` to build or test the backend as a release
does (`cargo test --no-default-features` runs the test that finds no
override route). CI lints and runs the flag tests both ways, the
Packages workflow searches each backend it builds for the overrides
route, and `tests/arch/flag_overrides.sh` runs the release and branch
scripts with recording stand-ins for cargo and the other tools and
holds what they build to that; its header says what it does not see
([`architecture.md`](./architecture.md#remote-flags)).

**Which site a video plays from.** The same builds name it in the
player's controls, beside the time: for example `source: hianime HD-1
· via zokoanime.video · sub`, for a hianime server row whose embed is
zokoanime's page. Hover the player to see it; it hides with the
controls, and changes when another episode or a recovery replaces the
stream. A release shows nothing there
([`architecture.md`](./architecture.md#remote-flags)).

**Declaring a flag** (for the change that adds one). Declare it as a
`pub const FlagDecl` of kind `FlagKind::Rollout`, list it in
`DECLARED`, read it through that constant, and register a test case for
both its values, off and on, in `flags::matrix::CASES`. A test fails
until both have one. Then add `electron/e2e/flags/<name>.spec.ts`, which
launches the packaged app with the flag off (no file, and an unsigned
file turning it on) and on (a file signed by the test-run key, written
with `writeFlagsFile`), and asserts what the person sees in each state;
`flags/test_run_probe.spec.ts` is the pattern. A backend test fails
while a declared flag has no such spec.

## Signing the flags file

A flag's `true` turns its feature on, and is used only when `flags.json`
is signed with minisign and the signature verifies against a public key
the build trusts (`backend/src/flags/signature.rs`, `TRUSTED_KEYS`).
Each launch fetches `flags.json.minisig` from beside `flags.json` on the
`flags` branch. An unsigned file, a signature that does not verify, or a
build that trusts no key keeps the file's `false` values and drops every
`true`. The shipped build trusts the maintainer's key: its public half
is in `TRUSTED_KEYS`, and a file the maintainer signs with it can turn
a flag on remotely.

The private key never goes into this repository, a pull request, CI or
any shared drive. Keep it, and its password, offline with the
maintainer. Anyone holding it can turn on, on every install, any
feature a build declares as a flag.

These steps need [minisign](https://jedisct1.github.io/minisign/)
0.11 or later. Each step is given for bash on Linux and for
PowerShell 7.1 or later on Windows.

**0. Keep the file's bytes as they are pushed (once).** The signature
covers the exact bytes, and the `flags` branch does not carry the main
branch's `.gitattributes`. A checkout that converts line endings (Git
for Windows with `core.autocrlf=true`) would sign bytes that are not the
ones GitHub serves. In the branch's worktree:

```sh
printf 'flags.json -text\n*.minisig -text\n' > .gitattributes
git add .gitattributes
git commit -m "chore: keep the flags file's bytes as signed"
git push
```

```powershell
Set-Content -NoNewline -Path .gitattributes -Value "flags.json -text`n*.minisig -text`n"
git add .gitattributes
git commit -m "chore: keep the flags file's bytes as signed"
git push
```

**1. Make the key pair (once per key).**

```sh
mkdir -p ~/.minisign
minisign -G -p ~/.minisign/ani-gui-flags.pub -s ~/.minisign/ani-gui-flags.key
```

```powershell
New-Item -ItemType Directory -Force "$HOME\.minisign" | Out-Null
minisign -G -p "$HOME\.minisign\ani-gui-flags.pub" -s "$HOME\.minisign\ani-gui-flags.key"
```

minisign asks for a password for the secret key. `ani-gui-flags.pub`
holds two lines; the second is the public key, a base64 string starting
`RW`.

**2. Trust the key in a release.** Add that second line to
`TRUSTED_KEYS` in `backend/src/flags/signature.rs`, one line:

```rust
pub const TRUSTED_KEYS: &[&str] = &["RW…the second line of ani-gui-flags.pub…"];
```

Then change what pins the list: the test
`the_shipped_build_trusts_exactly_the_maintainers_key` in
`signature_test.rs`, to pin the list as it now stands. Sentences that
describe which key the shipped build trusts go stale with it: the
sentence in `docs/PRIVACY.md` about the signing key this version
trusts, the paragraph on the file's format in
[Remote flags](#remote-flags), the first paragraph of this section, the
`TRUSTED_KEYS` comment in `signature.rs`, and the end of "What a
signature adds" in
[`architecture.md`](./architecture.md#remote-flags). Ship the
release. Installs on releases that do not trust the key ignore the
signature and turn nothing on; that is the safe direction.

**3. Sign and publish.** After every edit of `flags.json`, sign the
exact bytes you push, then commit the file and its signature together:

```sh
cd ../ani-gui-flags &&
  git pull &&
  python3 -m json.tool flags.json &&
  minisign -S -s ~/.minisign/ani-gui-flags.key -m flags.json \
    -t "flags.json $(date -u +%Y-%m-%dT%H:%M:%SZ)" &&
  minisign -V -p ~/.minisign/ani-gui-flags.pub -m flags.json &&
  git add flags.json flags.json.minisig &&
  git commit -m "chore: say what changed" &&
  git push
```

`-S` writes `flags.json.minisig` beside the file with minisign's default
prehashed signature, the only kind the app accepts; `-V` checks it
before it is pushed. Each command runs only if the one before it
succeeded, so a file that is not JSON, or a signature that does not
verify, is never committed or pushed. Put what changed in the commit
message. In PowerShell (Windows' `python3` may be the Store's
placeholder, so the check uses `py -3`; PowerShell's own
`ConvertFrom-Json` accepts comments the app does not, so it is no
substitute):

```powershell
& {
  Set-Location -ErrorAction Stop ..\ani-gui-flags
  git pull
  if ($LASTEXITCODE -ne 0) { throw 'git pull failed' }
  py -3 -m json.tool flags.json
  if ($LASTEXITCODE -ne 0) { throw 'flags.json is not valid JSON' }
  minisign -S -s "$HOME\.minisign\ani-gui-flags.key" -m flags.json -t "flags.json $(Get-Date -AsUTC -UFormat '%Y-%m-%dT%H:%M:%SZ')"
  if ($LASTEXITCODE -ne 0) { throw 'signing failed' }
  minisign -V -p "$HOME\.minisign\ani-gui-flags.pub" -m flags.json
  if ($LASTEXITCODE -ne 0) { throw 'the signature does not verify' }
  git add flags.json flags.json.minisig
  if ($LASTEXITCODE -ne 0) { throw 'git add failed' }
  git commit -m "chore: say what changed"
  if ($LASTEXITCODE -ne 0) { throw 'git commit failed' }
  git push
  if ($LASTEXITCODE -ne 0) { throw 'git push failed' }
}
```

After pushing, wait out the CDN's five-minute cache: until both files
are fresh it can serve the new file with the old signature, and a
launch in that window keeps the `false` values and turns nothing on. An
edit pushed without a fresh signature leaves the old signature beside
new bytes: installs keep the `false` values and turn nothing on until a
matching signature is pushed. GitHub's web editor cannot sign, so make
every edit in the worktree; an edit already made there needs this step
at once.

**4. Rotating the key.** Make the new pair (step 1), add its public key
to `TRUSTED_KEYS` beside the old one, change what step 2 says pins the
list, and ship that release. Once it is out, sign with the new key only. A release later, remove the old key
from the list. If a secret key is lost or leaked, delete
`flags.json.minisig` from the branch at once, and ship a release that
removes that key. An install turns off every feature the file turned on
once a launch has downloaded the unsigned file: on that launch if the
file arrives within its two-second wait, otherwise on the next (a
deleted signature answers 404 at once, so it adds no wait). One that
cannot reach the file keeps its cached copy, and what it turned on, for
up to seven days.

## Code style

- **Rust**: `cargo fmt` (settings in `rustfmt.toml`); `cargo clippy -D warnings` enforced by CI.
- **TS / Svelte**: `prettier` for formatting; `eslint` (svelte plugin + custom rules) for behavior.
- **Bash**: `shfmt -i 4 -ci -d` across `tests/bash/` and `tests/arch/`.

## Frequently asked

**Why doesn't an `mpv` window pop up when I play something?**
The GUI plays inside the window using hls.js + a local stream proxy. An external player is only launched from the "Open in …" item in the player's More menu. It names the player flavour picked in Settings ("Open in mpv" by default, "Open in external player" for Custom) and runs the External player command, `mpv` unless you changed it. A blank command, or one that is only `mpv`, `vlc` or `iina`, runs that program where it is installed: PATH first, then on Windows Program Files, the per-user, scoop and winget folders and the App Paths registrations (per-user, then machine-wide, skipping one whose program is gone), on macOS the app bundles and Homebrew, on Linux the flatpak and snap launchers. Settings shows where it was found. Custom has none, so it needs a command. Moving between mpv, VLC and IINA turns the previous one's bare name into the new one's. Leaving Custom empties a command that is only one of those names, so the new flavour runs its own. Any other command stays as you wrote it.

**Where does the GUI keep watch history?**
In its own state directory, as `history` — the CLI keeps its own file separately. The two used to share one, but the provider switch re-keyed both sides onto different show ids, so a shared file no longer carried anything either could read.

**Does the dev server work in a plain browser tab?**
Opening `http://localhost:5173` in any browser loads the same UI the Electron renderer loads, but it no longer reaches the backend. The backend answers its API only to requests carrying the secret it prints at startup ([Who the backend answers](architecture.md#who-the-backend-answers)), which the Electron preload hands the renderer; a plain browser tab has no preload, so every API request it makes, even with `VITE_ANI_GUI_API_BASE` pointing at a running backend, is refused with `403`. Iterate under Electron (`pnpm dev` in `electron/`) instead. It would also run under only the half of the content security policy the bundle carries; the half that names the backend's lanes comes from the Electron shell.
