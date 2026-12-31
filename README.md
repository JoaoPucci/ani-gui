<h1 align="center">ani-gui</h1>

<p align="center">
  <em>A desktop app for browsing and watching anime.</em>
</p>

<p align="center">
  <img width="2751" height="1300" alt="home image" src="https://github.com/user-attachments/assets/ee2e3d80-01e8-46cb-afa0-a132cd3e3273" />
</p>

ani-gui is a Rust + SvelteKit desktop application for browsing and watching anime — discovery, search, an embedded player, downloads, persistent watch history, Picture-in-Picture, and OP/ED skip. It began as a graphical front end over [pystardust/ani-cli](https://github.com/pystardust/ani-cli) and resolves streams itself now, in Rust.

See [`docs/architecture.md`](./docs/architecture.md) for the full picture.

## Features

|  | |
|---|---|
| **Discovery** | Trending and Top Rated rails, a rotating hero — AniList + Kitsu. |
| **Search** | Full-text against Kitsu, instant as you type. |
| **Detail page** | Synopsis, episodes with thumbnails, similar-titles strip. |
| **Embedded player** | HLS / MP4, quality switch, native or custom controls — no `mpv` window. |
| **Subtitles** | Tracks inside the stream's playlist, and the sidecar `.vtt` tracks a provider lists beside it — served through the local proxy, written beside downloads, handed to external players. |
| **OP / ED skip** | aniskip intervals — one-click or fully automatic. |
| **Picture-in-Picture** | Pop the player out while it is open. |
| **Background prefetch** | Adjacent episodes warm in advance. |
| **Downloads** | Per-episode or ranged, progress dock. Each show gets a folder of its own inside the download folder you choose (`<folder>/<Show>/<Show> Episode N.mp4`, subtitles beside the video), the folder-per-show convention media servers such as Plex, Jellyfin and Kodi organise series by; episodes earlier versions saved straight into the download folder stay where they are and still count as downloaded. yt-dlp bundled; ffmpeg sourced per platform (apt `Recommends:` on `.deb`, downloaded by the Windows installer at install time, system PATH on AppImage). |
| **Watch history** | Continue Watching — and a show's Play button — takes you back to the last episode you watched — resuming where you left it, or from its start if you left in its first 15 seconds — unless you finished it (its last 90 seconds, or to its end), when it goes on to the next episode. It also goes on when the app has no record of that episode: points are kept for the 200 most recently played episodes, in local storage that can be unavailable. Remove a single card or clear the lot from the rail. |
| **External player** | One click to mpv / VLC / IINA / custom. |
| **Watch together** | Hand the current stream to [Syncplay](https://syncplay.pl/) for a watch party. |
| **Trackers** | Connect AniList or MyAnimeList — a Watch Later rail on the home page, and your progress synced back automatically as you watch. |
| **Localised** | English, Brazilian Portuguese, Latin American Spanish, Russian. |
| **No telemetry** | No analytics or tracking. Outbound traffic is catalogue metadata, cover images and opening/ending times; streaming-site lookups for what you browse, play or download, and for episodes a page resolves ahead; the video itself, from the hosts the site names; a launch-time check of the app's own GitHub releases; and — with an account connected — your tracker's list + progress sync. Localhost-only listener on a kernel-assigned port. See the [privacy policy](docs/PRIVACY.md). |

## Install

ani-gui is distributed as a desktop bundle. The transport it uses to reach the stream provider ships inside it, so browsing and playback need nothing else. Each package installs the license texts of the tools it bundles, with the notices of the libraries built into them, under `resources/licenses/`. Downloads additionally want `ffmpeg`, which each platform sources differently — see the tier notes below.

Platform support tiers:

| Tier | Platform | Status |
|---|---|---|
| 1 | Linux | Actively tested on Ubuntu. Other distros work via AppImage. |
| 2 | Windows | Most features verified end-to-end. Edge cases may surface. |
| — | macOS | Not packaged. No installer is built or shipped; the dev loop runs from source. |

<details>
<summary><strong>Linux</strong> — tier 1 (tested on Ubuntu)</summary>

- **AppImage** — download from the [releases page](https://github.com/JoaoPucci/ani-gui/releases), `chmod +x`, double-click. Its backend carries its own C library, so the AppImage does not need a distribution as new as the one it was built on. Install `ffmpeg` from your distro if you want downloads: the AppImage carries yt-dlp but not ffmpeg, and downloads need it whenever a stream arrives as MPEG-TS and yt-dlp hands it off to be repackaged as MP4, and to join the picture and the sound of a stream that serves them separately, which the app runs it for once yt-dlp has fetched both. Playback itself needs neither. Chromium's setuid sandbox can't work from an AppImage (its read-only mount can't carry the SUID bit `chrome-sandbox` needs), but Chromium has a second sandbox, built on user namespaces, that needs no helper. Each launch not started with `--no-sandbox` checks whether that one starts, and runs sandboxed when it does. Where it can't start, the app starts without the sandbox (`--no-sandbox`) and prints one line saying so on the terminal. On Ubuntu 23.10 and later that is the default: see below.
- **Debian / Ubuntu (`.deb`)** — `sudo apt install ./ani-gui-<version>-amd64.deb`. apt pulls in the recommended `ffmpeg` package (needed for the download feature) along the way; the post-install script keeps Chromium's sandbox on everywhere. Where AppArmor supports it, it writes an AppArmor profile for the installed app (`/etc/apparmor.d/ani-gui`, removed with the package), which lets Ubuntu 23.10 and later start the sandbox built on user namespaces. It also sets the `chrome-sandbox` SUID bit, so the older setuid sandbox takes over on systems without user namespaces. `sudo dpkg -i …` still works but won't auto-install ffmpeg — drop into `apt --fix-broken install` or run `sudo apt install ffmpeg` separately if you used dpkg directly.
- **GNOME 46 and 47 on Wayland (Ubuntu 24.04, for one)** — the start-up splash opens near the top-left of the screen rather than centred. GNOME places new windows itself and centres them only when its "Center New Windows" setting is on, which these versions leave off by default; most other native-Wayland apps open their windows the same way. To turn it on, run `gsettings set org.gnome.mutter center-new-windows true`, or install GNOME Tweaks (`sudo apt install gnome-tweaks` on Ubuntu) and switch on Windows → Center New Windows. GNOME 48 and later have it on by default, and KDE and X11 sessions centre the splash already.

**The AppImage on Ubuntu 23.10 and later** runs without Chromium's sandbox. Ubuntu's AppArmor restricts unprivileged user namespaces and grants them per program, and no rule grants them to an AppImage, so the namespace sandbox can't start. You have two ways to keep the sandbox:

- **Install the `.deb` instead.** It keeps the sandbox.
- **Add an AppArmor rule for the AppImage yourself.** While it runs, the AppImage is mounted at `/tmp/.mount_` followed by the first six characters of its file name (`ani-gu` for the released file name) and six random ones. The rule below lets the app's binary at that path use user namespaces. Run this in a terminal (bash or zsh):

  ```sh
  sudo tee /etc/apparmor.d/ani-gui-appimage >/dev/null <<'EOF'
  abi <abi/4.0>,
  include <tunables/global>

  profile ani-gui-appimage /tmp/.mount_ani-gu*/ani-gui.bin flags=(unconfined) {
    userns,
  }
  EOF
  sudo apparmor_parser -r /etc/apparmor.d/ani-gui-appimage
  ```

  The next launch picks the sandbox up by itself. To check, start the AppImage from a terminal: the line `Chromium's sandbox cannot start on this system` no longer appears. The rule matches by path, so if you renamed the AppImage to something that doesn't start with `ani-gu`, or set `TMPDIR`, change the path to match.

  The rule weakens Ubuntu's protection somewhat. Anyone on the machine can create a folder of that name under `/tmp`, so any program placed there as `ani-gui.bin` gets the same exception.

  To remove the rule:

  ```sh
  sudo apparmor_parser -R /etc/apparmor.d/ani-gui-appimage
  sudo rm /etc/apparmor.d/ani-gui-appimage
  ```

</details>

<details>
<summary><strong>Windows</strong> — tier 2 (most functions tested)</summary>

NSIS installer (`.exe`). Run it; it installs per-user by default and creates Start menu and desktop shortcuts.

The installer carries the impersonating transport, Mozilla's list of certificate authorities for it to verify sites with (a fresh Windows has not downloaded most of its own yet), and yt-dlp. It downloads ffmpeg (a ~90 MB zip) while it installs, so the download feature works out of the box without the installer carrying it. If the download fails — offline, say — the install still completes, playback works, and running the installer again online fetches it. An update of the same install keeps the downloaded ffmpeg, so it normally needs no network. It downloads again when a release pins a different ffmpeg version, when the copy or its version stamp cannot be carried over or read (a file copy that fails, which the installer's details list says), and when the update is in effect a fresh install: a switch between per-user and per-machine, another install folder, or an installer run with `--delete-app-data`. If the installer has not placed a copy and an `ffmpeg.exe` is already on `PATH`, it skips the download and the app uses that one; a copy the installer placed is the one the app uses, even when you have your own on `PATH`.

The installer downloads ffmpeg from gyan.dev's [7.1.1 essentials build](https://github.com/GyanD/codexffmpeg/releases/tag/7.1.1); FFmpeg's source code for that version is at [n7.1.1](https://github.com/FFmpeg/FFmpeg/tree/n7.1.1). ani-gui does not redistribute it. The license texts of the tools the installer carries, with the notices of the libraries built into them, are installed in `resources\licenses\` in the install directory.

</details>

## Build from source

Tested on Linux and Windows. The dev loop (steps 5–6) runs on both: the Electron `dev` script is a Node launcher with no shell-dialect syntax, and on Windows it stages the bundled tools itself, as step 6 notes. On macOS the dev loop launches and browses metadata, but playback needs an impersonating transport and no fetcher stages one there. The packaging scripts (step 7) build per-host artifacts — run on x86_64 Linux for `.AppImage` / `.deb`, on x64 Windows for the NSIS installer. There is no macOS packaging target yet.

1. **Install Rust** (toolchain pinned by `rust-toolchain.toml`). Linux / macOS:
   ```sh
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
   . "$HOME/.cargo/env"   # (or re-open the shell) so `cargo` is on PATH
   ```
   Windows: download and run `rustup-init.exe` from [rustup.rs](https://rustup.rs) — it sets up the MSVC toolchain and offers to install the Visual Studio build tools it needs.
2. **Install Node 22.13–24 and enable corepack.** Packaging needs 22.12 or later: electron-builder runs `@electron/rebuild`, which requires it. The repository pins its pnpm version in `package.json`, so `corepack enable` is the whole pnpm setup — corepack fetches the pinned version on first use. Node 25+ no longer bundles corepack; on those, install it first (`npm install -g corepack`) and the rest is unchanged. The Electron end-to-end suite and its helper tests need 22.13 at least ([docs/testing.md](docs/testing.md)); the frontend alone still runs on Node 20. Linux / macOS (via nvm — skip the curl step if you already have nvm or installed Node another way):
   ```sh
   curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
   # re-open the shell (or `source ~/.bashrc`) so nvm is on PATH
   nvm install 22
   corepack enable
   ```
   Windows: install Node from [nodejs.org](https://nodejs.org) (or `winget install OpenJS.NodeJS.LTS`), then run `corepack enable` once in an **elevated** terminal opened after the install — the command writes its pnpm shims beside Node in `C:\Program Files\nodejs`, which a regular terminal cannot write to (the failure is `EPERM`). A user-scoped Node install (nvm-windows, or Node placed under your profile) needs no elevation.
3. **System build deps** (Linux only — Windows got its build tools with rustup in step 1):
   ```sh
   sudo apt install -y build-essential libssl-dev pkg-config
   ```
4. **Clone and install JS deps** — one workspace install covers frontend and electron. From here on, every snippet is line-per-command and runs unchanged in bash, PowerShell, or cmd:
   ```sh
   git clone https://github.com/JoaoPucci/ani-gui.git
   cd ani-gui
   pnpm install
   ```
5. **Build the backend binary** (required before the first run, and after every Rust change):
   ```sh
   cd backend
   cargo build --bin ani-gui-backend
   ```
   On x86_64 Linux, also stage the bundled tools next to it once per checkout — playback needs the impersonating transport:
   ```sh
   cd ../electron
   pnpm run fetch:linux-deps
   ```
   The fetcher downloads x86_64 Linux builds (the architecture every package ships for), so skip it on any other host — the staged directory outranks PATH, and incompatible binaries staged there would shadow any transport you do have. Windows needs no staging step here: the dev launcher in step 6 stages its own.
6. **Run the dev app** — two terminals, each opened at the repository root (the step-5 shell is sitting in `backend/` or `electron/`, so don't continue in it), started in this order. Terminal A, the Vite dev server with HMR on :5173:
   ```sh
   cd frontend
   pnpm dev
   ```
   Terminal B, the Electron shell — spawns the backend binary from step 5, and on Windows also stages the bundled tools (impersonating transport and its CA bundle, yt-dlp) next to it, so playback works:
   ```sh
   cd electron
   pnpm dev
   ```
7. **Build a distributable bundle** — a fresh terminal at the repository root. On an x86_64 Linux host, first run the one-time setup the Linux packages need, from inside the repository so the target lands on the pinned toolchain: `rustup target add x86_64-unknown-linux-musl` and `sudo apt install musl-tools`. The Linux packages carry a backend that needs no system C library (see [docs/development.md](docs/development.md#build-for-distribution)). Then build the packages; `pnpm package` instead builds only the `.AppImage`, for faster iteration:
   ```sh
   cd electron
   pnpm package:release
   ```
   On an x64 Windows host — any shell, with Rust, Node and pnpm installed natively; the dep fetcher needs `bsdtar`, which Windows 10+ ships as `tar.exe`:
   ```sh
   cd electron
   pnpm package:win
   ```
For lints, git hooks, and the bash test toolchain see [`docs/development.md`](./docs/development.md).

## First run

On first launch the app:

1. Spawns the Rust sidecar on a kernel-assigned localhost port (no fixed port, no internet-reachable service).
2. Loads the discovery surface.

After that, click anything that looks clickable. The app routes the click through Kitsu / AniList for metadata, its own resolver for the stream, and the embedded player for playback.

Upgrading from a version before 0.12 adds one step: those releases kept their own copy of the `ani-cli` script under your cache directory and refreshed it at every launch. Nothing reads it now, so the first launch after upgrading deletes it and says so on the **/diagnostics** page.

<p align="center">
  <img width="2751" height="1300" alt="player image" src="https://github.com/user-attachments/assets/db9f1816-d622-40ab-aa15-88a86f14f1d1" />
</p>

## Accounts & trackers

Connecting a list provider is optional — the app works fully without an account. From the **Account** page you can connect **AniList** or **MyAnimeList** (OAuth in your browser; the token is stored with your OS keychain via Electron's `safeStorage`, never in plaintext).

Once connected:

- **Watch Later rail** — your Plan-to-Watch list surfaces as a rail on the home page, bridged to local cards you can play in one click.
- **Automatic progress sync** — as you watch, the episode is pushed back to the tracker. The sync only ever moves progress *forward* (replaying or stepping back never lowers your count), promotes a Plan-to-Watch title to *Watching* on first play, preserves a *Rewatching* row while you rewatch, and marks a series *Completed* when you start the last episode of a finished show — which, on a rewatch, AniList does itself and the app does on MyAnimeList, counting the rewatch there. Where the tracker files the show differently — one show split across several of the tracker's entries, several parts under one entry, or a prologue the tracker counts — each of its entries gets its own episodes under its own numbers and is completed at its own last episode once the tracker has it finished, and an earlier entry is brought to its end when a later one starts; where the tracker's count differs and nothing explains why, the progress is sent without the status, and never past the tracker's own count (see [title resolution](docs/title-resolution.md)).

What the app keeps stays on your machine: your OAuth token is encrypted through your OS keychain and written to the app's user-data directory (the Rust backend never persists it — each request carries its own bearer), and your tracker list is cached in a local SQLite database to render the Watch Later rail. ani-gui runs no server of its own. See the [privacy policy](docs/PRIVACY.md) for exactly what's sent where.

## Configuration

User settings live in `$XDG_CONFIG_HOME/ani-gui/config.toml`. The Settings page exposes everything you'd normally edit:

- default audio mode (`sub` / `dub`) — the audio a play starts in; a show's page remembers its own pick, and lists show a show whichever audio has it
- download quality (`best`, `1080`, `720`, `480`, `worst`), for downloads only — the built-in player always starts on Auto
- UI locale
- external-player kind, command, and custom arguments
- Syncplay binary path
- image-cache size cap
- auto-play next episode
- auto-skip OP / ED
- custom-vs-native player controls
- the download progress bar
- whether the update check includes pre-releases
- remembering resolved streams for quicker replays (off by default)

Full table with defaults and effects is in [`docs/architecture.md`](./docs/architecture.md#user-settings).

## How it works

A two-line summary: a Rust sidecar embedded inside an Electron shell speaks to Kitsu / AniList / aniskip and resolves streams from hianime itself. A streaming proxy in the sidecar carries the `Referer:` the provider's CDN checks for — the embed page's origin — and rewrites HLS playlists so the embedded `<video>` element can play upstream content without CORS or referer issues. SQLite caches metadata; the filesystem caches images.

For the long version — diagrams, cache TTLs, the title-resolution bridge, the player — see [`docs/architecture.md`](./docs/architecture.md), [`docs/title-resolution.md`](./docs/title-resolution.md), and the rest of [`docs/`](./docs/).

## Contributing

See [`docs/development.md`](./docs/development.md).

## Acknowledgements

ani-gui only exists because of the projects it builds on:

- **[pystardust/ani-cli](https://github.com/pystardust/ani-cli)** — the Bash scraper this project grew out of, and the source of the provider pipelines the Rust resolver reimplements.
- **[Kitsu](https://kitsu.io/)** and **[AniList](https://anilist.co/)** for the metadata, posters, and trending data behind the discovery surface.
- **[aniskip](https://aniskip.com/)** for the community-submitted OP/ED intervals.
- **[hls.js](https://github.com/video-dev/hls.js/)** for the HLS playback inside the embedded player.

## Disclaimer

ani-gui is a tool. Like any tool, the responsibility for how it's used lies with the user. The app makes no claim on the content it surfaces — it hosts nothing, talks to the same providers you'd reach in a browser, and routes their output through your machine.

## License

[GPL-3.0](./LICENSE).
