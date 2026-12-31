// Electron main process for ani-gui.
//
// Responsibilities:
//   1. Spawn the Rust sidecar (`ani-gui-backend`) and parse its stdout
//      to learn the localhost ports it bound to — the API's and one per
//      lane (lib/backend-handshake.cjs).
//   2. Create a BrowserWindow whose preload script injects those URLs
//      into `window.aniGui.apiBase` and `window.aniGui.lanes` so the
//      SvelteKit renderer can `fetch()` against them.
//   3. Forward app lifecycle events to the sidecar — kill the
//      backend when the window closes so we don't leak a process.
//
// In dev (ELECTRON_DEV=1), points the BrowserWindow at the Vite dev
// server (default http://localhost:5173). In packaged builds, loads
// the static SvelteKit bundle from disk. M-E4 wires the packaged
// path; for M-E3 the dev path is enough to verify the wiring.

"use strict";

// Before anything else: Node's lazy `performance` global, loaded whole
// through its getter, so that no read of it can pin it part-loaded and
// leave it undefined — which would break every fetch and the app://
// protocol for the session (lib/warm-globals.cjs;
// tests/arch/main_warm_up.sh keeps it first).
require("./lib/warm-globals.cjs").warmGlobals();

// Next, before anything can write to them: a stdout or stderr that has
// gone away — the terminal the app was started from closed, a pipe's
// reader exited — must not take the app down with it
// (lib/stdio-guard.cjs).
require("./lib/stdio-guard.cjs").guardStdio(process);

// The AppImage's sandbox probe (lib/sandbox-probe.cjs): a run started
// only to learn that Chromium's sandbox came up, which it has by the
// time this file runs. Answered before anything but the warm-up and
// that guard, so a probe never reaches the single-instance claim, the
// backend, a window or the profile; its one write goes through the
// guard.
if (
  require("./lib/sandbox-probe.cjs").answerSandboxProbe(process.argv, process.stdout, (code) =>
    process.exit(code),
  )
) {
  return;
}

// What the user launched the app with, for what the app starts on Linux
// (lib/child-env.cjs): taken before Chromium's GTK start-up adds to it,
// which happens after this file's top level has run. Electron's earlier
// rewrite of the desktop is undone from the copy it keeps.
const childEnvs = require("./lib/child-env.cjs");
const LAUNCH_ENV = childEnvs.launchSnapshot(process.env);

const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  net,
  powerMonitor,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
} = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const { extractLocaleFromToml } = require("./lib/extract-locale-from-toml.cjs");
const { isDevProfile } = require("./lib/dev-profile.cjs");
const {
  claimSingleInstance,
  windowKeeper,
} = require("./lib/single-instance.cjs");
const {
  HANDSHAKE_TIMEOUT_MS,
  awaitHandshake,
} = require("./lib/backend-handshake.cjs");
const { launchBackend, reapOnExit, stoppable } = require("./lib/backend-spawn.cjs");

/** The environments a program the app starts gets (lib/child-env.cjs userEnvs). */
const envs = childEnvs.userEnvs(process, LAUNCH_ENV);
const { asUser } = envs;
const openExternal = (url) => asUser(() => shell.openExternal(url));
const { closePromptOptions, handleBeforeQuit } = require("./lib/quit.cjs");
const { createSettingsFlush } = require("./lib/settings-flush.cjs");
const { bootFailureDialog, showBounded } = require("./lib/boot-failure.cjs");
const { messagesFor, resolveLocale } = require("./lib/main-messages.cjs");
const { splashWords, stallTexts } = require("./lib/splash-progress.cjs");
const { restart } = require("./lib/relaunch.cjs");
const { rendererConsoleLine } = require("./lib/console-message.cjs");
const { backendRelay, redactSecrets } = require("./lib/log-redact.cjs");
const { windowArguments } = require("./lib/window-args.cjs");
const { appDocumentFrom } = require("./lib/app-document.cjs");
const { SECRET_CHANNEL, secretKeeper } = require("./lib/secret-handoff.cjs");
const { backendOrigins, headerlessFilter, withLaunchSecret } = require("./lib/secret-header.cjs");
const { revealMaximized, splashController, splashVersionLabel } = require("./lib/splash.cjs");
const {
  abortWhenLost,
  appReadyBound,
  appReadyWaiter,
  appWindowOptions,
  holdWindowIcon,
  frameWake,
  revealGate,
  wakeHidden,
} = require("./lib/app-window.cjs");
const {
  grantedSizeRecorder,
  initialSize,
  onceLogger,
  readGeometry,
  saveGeometry,
} = require("./lib/window-geometry.cjs");
const { bootedWith, flagsGiveUp, launchFlagsOf, waitForLaunchFlags } = require("./lib/launch-flags.cjs");
const { applyReducedMotion, execText } = require("./lib/reduced-motion.cjs");
const { watchSessionEnd } = require("./lib/session-end.cjs");
const {
  blockFor,
  installTerminationSignals,
  persistStorage,
} = require("./lib/termination-signals.cjs");
const {
  bootApp,
  firstShowTimeoutMs,
  openFirstPage,
} = require("./lib/startup.cjs");
const { startOAuthServer } = require("./oauth-server");
const { guardedWindowMaker } = require("./lib/guarded-window.cjs");
const { mainProcessIpc } = require("./lib/ipc-guard.cjs");
const { isRevealableDirectory } = require("./lib/reveal-folder.cjs");
const {
  devOriginFrom,
  policedResponse,
  rendererPolicy,
  withPolicyHeader,
} = require("./lib/renderer-csp.cjs");
const { bundleTarget } = require("./lib/bundle-path.cjs");
const { KEYRING_HELPER_SWITCH, serveKeyring } = require("./lib/keyring-helper.cjs");
const {
  createHelperClient,
  createKeyring,
  helperCommand,
  clearToken,
  readToken,
  writeToken,
} = require("./lib/keyring.cjs");

const IS_DEV = process.env.ELECTRON_DEV === "1";
const VITE_DEV_URL = process.env.VITE_DEV_URL || "http://localhost:5173";

// The renderer's content security policy: the header half, written for
// this launch from the backend's handshake (lib/renderer-csp.cjs); the
// bundle's <meta> carries the script half. Until a window is created
// against a handshake, the policy names no loopback origin at all —
// fail closed, never a wildcard.
const DEV_ORIGIN = IS_DEV ? devOriginFrom(VITE_DEV_URL) : null;
let policyBackend = null;
function rendererPolicyNow() {
  return rendererPolicy({ backend: policyBackend, devOrigin: DEV_ORIGIN });
}

// Dev builds run against a separate data profile so they never read or
// migrate the installed app's data. The backend resolves its config /
// cache / state (incl. metadata.sqlite) under `ani-gui-dev` when
// ANI_GUI_DEV is set; spawnBackend inherits process.env, so exporting
// it here is enough. The Electron-owned userData (tokens, Chromium
// profile) is relocated below via app.setName.
if (IS_DEV) {
  process.env.ANI_GUI_DEV = "1";
}

// Native Wayland is selected via `ELECTRON_OZONE_PLATFORM_HINT=auto`, set by the
// launcher (afterPack wrapper + dev script) before Electron's Ozone init —
// there's no in-process knob (appendSwitch runs too late). Do NOT bring back the
// app.relaunch()-into-the-flag path: that XWayland→Wayland re-exec crashed the
// child (Ozone SIGTRAP) 100% on GNOME/ibus.

// Pin the X11 WM_CLASS / Wayland app_id so GNOME matches the running
// window to our `.desktop` entry's `StartupWMClass=ani-gui`. Without
// this, the dock falls back to a generic icon — the .desktop's
// `Icon=` line is only used in the app grid, not for live-window
// matching. Must be set before app.whenReady().
//
// Under the dev profile we use a distinct name so Electron's userData
// (tokens + Chromium profile) and config reads land in `…/ani-gui-dev`,
// keeping dev runs off the installed app's profile — the counterpart to
// the backend's ANI_GUI_DEV data-dir switch above. Derived from BOTH
// signals (see isDevProfile): a packaged build launched with
// ANI_GUI_DEV=1 has ELECTRON_DEV unset but must still align with the
// backend, or locale + OAuth token paths leak across the boundary.
const APP_NAME = isDevProfile(process.env) ? "ani-gui-dev" : "ani-gui";
app.setName(APP_NAME);
process.title = APP_NAME;

// The keyring helper (lib/keyring-helper.cjs): this binary started
// again by lib/keyring.cjs to make the safeStorage calls the main
// process must not wait on. After setName, which names the keyring
// entry, so the helper reads the one the app wrote; before the
// single-instance claim, the backend and every window, none of which
// it has. Its Chromium profile is a directory of its own. It never
// reaches `session`: the spellchecker starts as the session is first
// reached, and nothing here would clear its languages
// (lib/guarded-window.cjs). Measured: the helper's profile holds no
// Dictionaries folder.
if (process.argv.includes(KEYRING_HELPER_SWITCH)) {
  // Named for what it is in a process list, where it sits beside the app.
  process.title = `${APP_NAME}-keyring-helper`;
  app.setPath("userData", path.join(app.getPath("userData"), "keyring-helper"));
  app.whenReady().then(() =>
    serveKeyring({
      input: process.stdin,
      write: (line) => process.stdout.write(line),
      safeStorage,
      onEnd: () => app.exit(0),
    }),
  );
  return;
}

// One running instance per profile (see lib/single-instance.cjs). Taken
// here — after setName, which places userData and with it the lock on
// the right profile, and before anything else: a later launch hands over
// to the running instance and stops at this return, so it never reaches
// whenReady and never spawns a backend of its own. `keeper` answers a
// later launch: it brings the window forward once the boot has shown
// it, and does nothing while the boot is still under way — the booting
// instance shows its window as usual. After the boot, a launch that
// finds no window (macOS keeps the app running when its last window
// closes) opens a new one against the boot's backend.
const keeper = windowKeeper({
  createWindow: (backend) => createWindow(backend),
  quitting: () => quitGoingAhead,
  logError: console.error,
  // A reopen happens only with no window left, so whatever window is
  // there when it fails is the one it opened.
  discard: () => {
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
  },
});
if (!claimSingleInstance(app, { summon: () => keeper.summon() })) {
  return;
}

// Custom scheme used in packaged builds to serve the SvelteKit
// static bundle. Loading the index.html via plain `file://` works
// for the root document but breaks SvelteKit's chunk graph — the
// runtime does dynamic `import('/_app/foo.js')` against the page's
// origin, which under `file://` resolves to filesystem-root nonsense.
// A custom scheme gives us a real origin we control, so we can
// resolve `/_app/...` against the bundle dir and SPA-fallback any
// other path to index.html.
const APP_SCHEME = "app";
const APP_ORIGIN = `${APP_SCHEME}://localhost`;
// The one document the window may hold (lib/app-document.cjs).
const APP_DOCUMENT = appDocumentFrom({ isDev: IS_DEV, devUrl: VITE_DEV_URL });
// Every IPC handler, and the waits for the renderer's app-mounted and
// app-ready words, answer only the main frame holding that document
// (lib/ipc-guard.cjs); tests/arch/ipc_sender.sh keeps them all
// registered through it.
// The guards name a refused page by its URL, which can carry a secret:
// their lines are redacted in the shapes a secret travels in (a
// `secret=` parameter, the header), as the handoff's refusal line is
// below. They are built before the backend has a secret, so a URL that
// carries one in any other shape is not caught by its value
// (lib/log-redact.cjs).
const loggedRedacted = (...parts) => console.error(redactSecrets(parts.join(" ")));
const ipc = mainProcessIpc({ app: APP_DOCUMENT, logError: loggedRedacted });
// Every window, the splash's and the app's, holds what the main process
// loaded into it, and a page can take it only to the app's document:
// navigations, redirects, subframes, webviews and new windows all pass
// through one verdict, and web links go to the system browser.
// Fullscreen and clipboard writes for the app's document; every other
// permission denied (lib/guarded-window.cjs, tests/arch/window_guard.sh).
// The spellchecker fetches no dictionary: the session's languages are
// cleared before the first window (lib/guarded-window.cjs).
const makeWindow = guardedWindowMaker({
  BrowserWindow,
  app: APP_DOCUMENT,
  openExternal,
  logError: loggedRedacted,
  defaultSession: () => session.defaultSession,
});

// The launch's secret, kept per window and handed to the app's own
// page alone, over IPC, never on a command line (lib/secret-handoff.cjs).
const secrets = secretKeeper({
  app: APP_DOCUMENT,
  // A refused page is named by its URL, redacted in the shapes a secret
  // travels in, as the guards' lines are (lib/log-redact.cjs).
  logError: (line) => console.error(redactSecrets(line)),
});

// Register the scheme as standard + secure BEFORE app.whenReady, so
// fetch + service-worker-style guarantees apply to assets loaded
// through it.
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

/**
 * Locate the compiled Rust backend binary.
 *
 * In dev we look in the cargo target dir (debug first, then release).
 * In packaged builds electron-builder copies the binary into
 * `process.resourcesPath/ani-gui-backend` via `extraResources` in
 * `package.json:build`. Throws with a clear message if missing.
 */
function resolveBackendBinary() {
  // Windows binaries carry the .exe suffix; the rest of the platforms
  // ship the bare binary name. Cargo writes the suffix automatically
  // when targeting a Windows triple, and electron-builder copies
  // whichever shape it finds.
  const exeSuffix = process.platform === "win32" ? ".exe" : "";
  const binaryName = `ani-gui-backend${exeSuffix}`;
  if (IS_DEV) {
    const repoRoot = path.resolve(__dirname, "..");
    // Debug first in dev: cargo's debug profile is what `cargo
    // build` and `cargo test` produce by default, so it stays fresh
    // as the user iterates. The release binary at
    // `target/release/` only updates when something explicitly
    // runs `cargo build --release` and was a recurring footgun:
    // `pnpm dev` would silently pick up a stale release binary
    // from a packaging run hours earlier.
    const candidates = [
      path.join(repoRoot, "backend", "target", "debug", binaryName),
      path.join(repoRoot, "backend", "target", "release", binaryName),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) return p;
    }
    throw new Error(
      `${binaryName} not found. Build it first:\n  ` +
        `cd backend && cargo build --bin ani-gui-backend`,
    );
  }
  const packaged = path.join(process.resourcesPath, binaryName);
  if (!fs.existsSync(packaged)) {
    throw new Error(
      `${binaryName} not found in packaged resources at ${packaged}. ` +
        `The electron-builder \`extraResources\` rule may be misconfigured.`,
    );
  }
  return packaged;
}

/**
 * Locate the user's config.toml using the same path the Rust backend
 * writes to. Mirrors `directories-next`'s ProjectDirs resolution
 * (`net.thirdmovement.<app>`) so we read the same file the user's
 * Settings page persists to.
 *
 * `<app>` is `APP_NAME` — `ani-gui-dev` in dev so we read the dev
 * profile's config (the backend writes there under `ANI_GUI_DEV`),
 * `ani-gui` otherwise. Without this, a dev session would seed the
 * renderer locale from the installed app's config.
 *
 *   Linux:   $XDG_CONFIG_HOME (or ~/.config) /<app>/config.toml
 *   macOS:   ~/Library/Application Support/net.thirdmovement.<app>/config.toml
 *   Windows: %APPDATA% (or ~/AppData/Roaming) /thirdmovement/<app>/config/config.toml
 *
 * Returns null when the home dir can't be resolved — the only
 * platforms that lack one are headless CI containers, which don't
 * launch Electron anyway.
 */
function resolveUserConfigPath() {
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  if (!home) return null;
  if (process.platform === "linux" || process.platform === "freebsd") {
    const base = process.env.XDG_CONFIG_HOME || path.join(home, ".config");
    return path.join(base, APP_NAME, "config.toml");
  }
  if (process.platform === "darwin") {
    return path.join(
      home,
      "Library",
      "Application Support",
      `net.thirdmovement.${APP_NAME}`,
      "config.toml",
    );
  }
  // win32
  const base = process.env.APPDATA || path.join(home, "AppData", "Roaming");
  return path.join(base, "thirdmovement", APP_NAME, "config", "config.toml");
}

/**
 * Read the user's configured UI locale from config.toml synchronously
 * at app start, so the preload can seed Paraglide's localStorage key
 * before any renderer scripts run. Returns null on any failure
 * (missing file, unreadable, missing key) — the preload falls through
 * to Paraglide's preferredLanguage / baseLocale strategies, matching
 * pre-change behaviour.
 *
 * Synchronous fs is intentional: we need the value in
 * `additionalArguments` before the BrowserWindow is created, and the
 * file is a handful of KB at most.
 */
function readConfigLocale() {
  const p = resolveUserConfigPath();
  if (!p) return null;
  let text;
  try {
    text = fs.readFileSync(p, "utf8");
  } catch (e) {
    // ENOENT on a fresh install is normal — Settings hasn't run yet.
    // Other errors (permissions, decode) get logged but don't fail
    // the launch; the page just boots in English.
    if (e && e.code !== "ENOENT") {
      console.warn("[main] readConfigLocale:", e.message);
    }
    return null;
  }
  return extractLocaleFromToml(text);
}

/**
 * Spawn the backend and resolve once it has printed its handshake
 * (see lib/backend-handshake.cjs). Rejects — after stopping the
 * backend if it is running — when the spawn fails, the backend exits
 * first, or the handshake does not arrive within HANDSHAKE_TIMEOUT_MS
 * (a budget for a backend that never answers, not for a slow one —
 * see the module), so bootApp can end the boot.
 */
async function spawnBackend() {
  const relay = backendRelay({
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  });
  // A parent pipe on stdin, the flag to watch it, and its own process
  // group — see lib/backend-spawn.cjs. `child.stdin` is never written
  // to or closed: it stays open exactly as long as this process lives.
  return launchBackend({
    spawn,
    bin: resolveBackendBinary(),
    platform: process.platform,
    // The user's environment, which the external player and Syncplay it
    // spawns inherit, but for a portable AppImage's home and config,
    // where the app keeps its data (lib/child-env.cjs).
    envs,
    track: (child) => {
      backendChild = child;
      reapOnExit(child, { platform: process.platform, signalGroup: signalBackendGroup });
    },
    handshake: (child) => {
      // The backend's output is relayed with any secret in it redacted
      // (lib/log-redact.cjs): by shape from the start, and by value once
      // the handshake has named the launch's secret.
      child.stderr.setEncoding("utf-8");
      child.stderr.on("data", (chunk) => relay.stderr(chunk));
      child.stderr.on("end", () => relay.end());
      // After the handshake, downstream stdout becomes log output; it
      // is echoed through so we can see it in dev.
      const handshake = awaitHandshake(child, {
        timeoutMs: HANDSHAKE_TIMEOUT_MS,
        stopChild: killTree,
        log: (line) => relay.stdout(line),
      });
      handshake.then((ready) => relay.learn(ready.internalSecret), () => {});
      return handshake;
    },
  });
}

let backendChild = null;

/**
 * Resolves with the backend's `{ code, signal }` once it has exited, at
 * once when it already has; never when no backend was started.
 */
function backendExited() {
  const child = backendChild;
  if (!child) return new Promise(() => {});
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
}

/**
 * Stop the backend and everything it spawned — the impersonating
 * transport, yt-dlp and ffmpeg.
 *
 * On POSIX this signals the backend's process group (spawnBackend
 * uses `detached: true`, so the group is the backend's own). SIGTERM
 * reaches the backend and the transports it runs in that group. The
 * download tools are not in it: the backend runs each in a group of
 * its own and stops them itself, by treating the signal as a request
 * and winding down (backend/src/shutdown.rs). The backend therefore
 * outlives this call by a moment; nothing here waits for it.
 *
 * On Windows there are no process groups and no SIGTERM: taskkill
 * /F /T ends the backend and every process below it by parent pid,
 * the tools included.
 *
 * Idempotent — safe to call when the backend has already exited,
 * which it then leaves alone: its ids may have been reused, and what it
 * left in its group was stopped at its exit (see `stoppable` and
 * `reapOnExit` in lib/backend-spawn.cjs).
 */
function killBackendTree() {
  killTree(backendChild);
}

/** Stop `child` and every process it spawned. See killBackendTree. */
function killTree(child) {
  if (!stoppable(child)) return;
  if (process.platform === "win32") {
    // /F = force, /T = include child processes. Fire-and-forget;
    // we don't await it because the close path is already winding
    // down and a stuck taskkill shouldn't block the quit.
    try {
      spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch (e) {
      console.error("[main] taskkill failed:", e);
    }
    return;
  }
  signalBackendGroup(child.pid);
}

/**
 * SIGTERM to the process group `pid` leads (POSIX). SIGTERM rather
 * than SIGKILL: the backend has to run its own wind-down to stop the
 * download tools, and a kill would skip it.
 */
function signalBackendGroup(pid) {
  try {
    process.kill(-pid, "SIGTERM");
  } catch (e) {
    // ESRCH: nobody left in the group. Anything else is unexpected and
    // worth logging.
    if (e && e.code !== "ESRCH") console.error("[main] killTree:", e);
  }
}

/** The splash, while the backend starts and the launch's flags are
 *  decided (lib/splash.cjs). */
const splash = splashController({
  createWindow: (options) => holdWindowIcon(makeWindow(options), options.icon, "splash"),
  packaged: app.isPackaged,
  logError: console.error,
  // The user closed the splash (from the taskbar, say) before the
  // app's window was revealed: they cancelled the launch. While that
  // window loads hidden it is still open, so no window-all-closed
  // would quit of itself.
  onDismissed: () => app.quit(),
  log: console.log,
  // The line under the splash's rail when a step of the boot stalls,
  // in the language the app's dialogs speak (read once the app is
  // ready, when the splash opens).
  stallTexts: () => stallTexts(messagesFor(mainLocale())),
  stallGeneric: () => messagesFor(mainLocale()).splashStartingUp,
  // The page's language, its name, and its stuck state's line and
  // actions (lib/splash-stuck.cjs), in the same language.
  pageWords: () => {
    const locale = mainLocale();
    return splashWords(locale, messagesFor(locale));
  },
  // Restart, from the stuck state: the whole app again, once this
  // process has exited (lib/relaunch.cjs). The quit that follows is the
  // one closing the splash starts (onDismissed above).
  onRestart: () =>
    // The new instance starts from the user's environment, not
    // Electron's (lib/child-env.cjs, lib/relaunch.cjs).
    restart({ proc: process, envs }, { app, spawn, logError: console.error }),
  // Above the splash's title. A dev run is the one that loads the Vite
  // dev server (IS_DEV), whose frontend labels the rail's version
  // `-dev` (import.meta.env.DEV); the splash marks it the same.
  version: splashVersionLabel(app.getVersion(), IS_DEV),
});

/** Set once the boot has failed (its splash put away, then the failure
 *  reported): a window's pending wake is off. */
let bootFailed = false;

/** Where the window's remembered maximized size lives: beside the
 *  app's other per-user state, under this profile's userData. */
const geometryFile = () => path.join(app.getPath("userData"), "window-geometry.json");
/** Why the remembered size could not be used, said once per launch:
 *  the file is read again for each size the reveal records. */
const logGeometry = onceLogger(console.error);

async function createWindow(backend, launchFlags = launchFlagsOf(backend)) {
  // The page this window loads is policed against this backend's lanes.
  policyBackend = backend;
  // Pre-compute the maximized size so the window opens at it in one
  // shot. Setting the constructor width/height to it avoids the "open
  // at 1280×800, then animate to maximized" flash some WMs (mutter,
  // kwin) animate when you call `win.maximize()` against a smaller
  // initial size. The size is the one the desktop granted the last
  // time this display maximized the window, else the work area
  // (lib/window-geometry.cjs): native Wayland reports no work area, so
  // there only the remembered size matches the maximized one, and the
  // hidden page is painted at the size it will be revealed at. We
  // still call `maximize()` so the WM tracks the maximized state —
  // that lets the user un-maximize back to a sensible default and lets
  // a snap shortcut work.
  const display = screen.getPrimaryDisplay();
  const { width: workW, height: workH } = initialSize(readGeometry(geometryFile(), fs, logGeometry), display);
  // Made hidden on the app's own dark background (lib/app-window.cjs),
  // so nothing white shows before the page paints. Frameless: the
  // renderer draws its own titlebar and window controls, which keeps
  // them where Linux users expect them under native Wayland, where
  // GNOME gives Chromium no server-side decorations
  // (electron/electron#48422). On Linux, and in a Windows dev session,
  // it carries the app's icon (lib/app-window.cjs windowIcon): on Linux
  // that is what the desktop shows where no installed .desktop file
  // matches the window. The backend's
  // origins, the configured locale and the launch's flags reach the
  // preload as additional arguments (lib/window-args.cjs); the
  // launch's secret does not, and is answered over IPC to the app's
  // own page (lib/secret-handoff.cjs).
  const options = appWindowOptions({
    width: workW,
    height: workH,
    preload: path.join(__dirname, "preload.js"),
    additionalArguments: windowArguments(backend, readConfigLocale(), launchFlags),
    packaged: app.isPackaged,
  });
  // Set again once shown, where Wayland can take it (holdWindowIcon).
  const win = holdWindowIcon(makeWindow(options), options.icon, "app");
  secrets.hold(win.webContents, backend.internalSecret);
  // An <img> or an EventSource cannot set the secret header, and a URL
  // is no place for the secret (Chromium's disk cache, log lines): the
  // header is added to those requests here, for the app's own page
  // alone (lib/secret-header.cjs). One listener per session, so a later
  // window's registration replaces this one with the same.
  const origins = backendOrigins(backend);
  win.webContents.session.webRequest.onBeforeSendHeaders(
    headerlessFilter(backend),
    (details, callback) => {
      let requestHeaders = details.requestHeaders;
      try {
        requestHeaders = withLaunchSecret(details, {
          origins,
          secretFor: (request) => secrets.forRequest(request),
        });
      } catch {
        // Whatever went wrong, the request goes out as it came.
      }
      callback({ requestHeaders });
    },
  );
  // Started now, so the renderer's word is not missed however early it
  // comes; the reveal waits for it (bounded) as well as for the splash.
  // While the boot's splash stands in for the window the wait has no
  // bound: a late page leaves the splash stuck, offering Restart and
  // Quit, and the window is revealed only once its page has rendered. A
  // window with no splash (a later one) keeps the bound.
  // Whether the reveal has put the window on screen. Not isVisible(): a
  // wake (below) maps the window before its reveal.
  let revealed = false;
  const appReady = appReadyWaiter(win.webContents, ipc, {
    isShown: () => revealed,
    timeoutMs: appReadyBound(splash),
  });
  appReady.ready.then((rendered) =>
    console.log(
      rendered
        ? "[main] app's first page rendered"
        : appReady.gone()
          ? "[main] app's window went before its first page rendered"
          : "[main] app's first page did not say it rendered in time; revealing it anyway",
    ),
  );

  // Renderer-side diagnostics surface in the main process log so we
  // can tell whether the page actually loaded and whether scripts
  // are throwing. Without this, a blank window looks identical to a
  // successful load from the outside.
  // Both carry URLs, and the renderer's URLs can carry the launch's
  // secret: it is redacted from every line (lib/log-redact.cjs).
  const launchSecrets = [backend.internalSecret];
  win.webContents.on("did-fail-load", (_e, code, desc, url) => {
    console.error(
      redactSecrets(`[renderer] did-fail-load ${url}: ${code} ${desc}`, launchSecrets),
    );
  });
  win.webContents.on("console-message", (_e, level, msg, line, source) => {
    console.log(rendererConsoleLine(level, msg, line, source, launchSecrets));
  });

  // "Open maximized" is a two-step belt-and-suspenders pattern.
  //
  // Step 1 — pre-show hint (electron/electron #45815, #834):
  // call `maximize()` synchronously while the window is still
  // hidden, so the underlying surface is created with the maximize
  // hint already set. Most launches end here — the WM honors the
  // hint at map time and the window appears maximized in one shot.
  // That call is what maps the window, so it is made only when the
  // window is revealed (revealMaximized, lib/splash.cjs): once its page
  // has painted hidden and the splash has painted, so the splash is on
  // screen first and alone.
  //
  // Step 2 — post-show fallback: ~1 launch in 5 mutter drops the
  // pre-show hint under load and the window comes up at workArea
  // size but un-flagged. The `show` event fires deterministically
  // *after* the surface is mapped, so re-firing `maximize()` there
  // acts on a fully tracked window and is reliable. We only re-fire
  // if the WM didn't already pick up the hint, so there's no
  // animation on the happy path. Event-driven (NOT setTimeout) —
  // late timers race the WM and were the cause of five earlier
  // failed iterations.
  //
  // The post-show maximize triggers a brief WM-rendered animation
  // on the bad path. We attempted to hide it behind setOpacity(0)
  // → setOpacity(1), but the maximize animation is on the window
  // frame (compositor-rendered), which Electron cannot suppress.
  //
  // The maximize puts the window on screen — maximizing a hidden
  // window shows it — and emits a first `show` before the listeners
  // below exist. The `show` Step 2 waits for is the next one: the
  // show() revealMaximized makes right after attaching them, in the
  // reveal openFirstPage holds behind the first load's failure guard.
  const mapped = () => {
    win.once("show", () => {
      if (!win.isMaximized()) win.maximize();
    });
    win.once("show", () => keeper.shown(win));
  };
  win.on("closed", () => keeper.closed(win));
  // A renderer that loads a new document (a language change reloads
  // it) or is gone has no Settings writes waiting any more. Told in a
  // task of its own: a close it lets go is not made from inside
  // Chromium's own navigation or renderer-gone callback.
  const rendererGone = () => setImmediate(() => settingsFlush.rendererGone());
  win.webContents.on("did-navigate", rendererGone);
  win.webContents.on("render-process-gone", rendererGone);

  // Catch the X-button / window-close path. The before-quit hook
  // below covers Cmd+Q / dock-quit / OS shutdown; both reuse the
  // same guard so wording stays consistent across exit paths.
  win.on("close", (e) => {
    if (maybePromptOnClose(win, e)) return;
    // Then the Settings writes still to send. A quit that has gone
    // ahead has already stopped the backend: nothing could land, and
    // holding its close would cancel the quit.
    settingsFlush.closing(e, {
      quitting: quitGoingAhead,
      ask: (seq) => win.webContents.send("ani-gui:settings:flush", seq),
      close: () => {
        if (!win.isDestroyed()) win.close();
      },
    });
  });

  // Keep the renderer's custom maximize/restore button in sync with the
  // real window state — the user can also maximize via the WM (super+up,
  // double-click the drag strip, tiling), so the button can't rely on
  // its own clicks alone. Frameless windows still emit these.
  const sendMaxState = () => {
    if (!win.isDestroyed()) {
      win.webContents.send("ani-gui:window:maximize-changed", win.isMaximized());
    }
  };
  win.on("maximize", sendMaxState);
  // Remember the size the desktop granted the maximized window, for
  // the next launch's hidden window. Read on resize too: on Wayland
  // the compositor's configure can land after the maximize event.
  // Kept under the display the window was made for, and only for the
  // size granted as the reveal maximizes it (lib/window-geometry.cjs):
  // Wayland exposes no real window position, so a later maximize, or a
  // maximized window moved by keyboard, could be on any monitor.
  const granted = grantedSizeRecorder({
    save: (size) => saveGeometry(geometryFile(), display, size, fs, logGeometry),
  });
  const rememberMaximized = () => {
    if (win.isDestroyed() || !win.isMaximized() || win.isFullScreen()) return;
    granted.maximized(win.getBounds());
  };
  win.on("maximize", rememberMaximized);
  win.on("resize", rememberMaximized);
  win.on("unmaximize", sendMaxState);

  // A hidden window may get no frames at all — native Wayland with
  // software compositing: a virtual machine, a GPU that failed or is
  // blocklisted, --disable-gpu — and its page then never says it
  // rendered. Its page says when it has mounted, which needs no frame;
  // when the rendered word does not follow soon, the window is mapped
  // without asking for the focus (and maximized, on Linux), its frames
  // resume, and the reveal below goes as usual (lib/app-window.cjs
  // frameWake, wakeHidden). Where the platform keeps the splash on top
  // the woken window is hidden behind it; native Wayland does not, and
  // the splash is mapped again whenever the woken window takes the
  // focus, so it stays in front, with the window around it.
  let unwake = null;
  const wake = frameWake(win.webContents, ipc, {
    ready: appReady.ready,
    cancelled: () => win.isDestroyed() || splash.dismissed() || revealed || bootFailed,
    wake: () => {
      console.log("[main] app's page mounted and drew no frames in time: mapping its window, behind the splash where it stays on top");
      unwake = wakeHidden(win, {
        revealing: () => granted.revealing(),
        restack: () => splash.restack(),
      });
    },
  });
  win.on("closed", () => wake.stop());

  // A window that never gets its first page — a load that fails, an
  // error page, a renderer gone, or, in a packaged build, no first
  // paint within the deadline — fails the boot (see lib/startup.cjs).
  const firstPage = {
    timeoutMs: firstShowTimeoutMs({ isDev: IS_DEV }),
    logError: console.error,
    // The window loads hidden; at ready-to-show it waits for two
    // things: the splash — up to a second for it to have rendered a
    // frame, then what is left of its minimum time on screen — and its
    // own renderer's word that the first page has rendered (however
    // long, while the splash stands in; at most 15 seconds from the
    // window's creation without one, lib/app-window.cjs). Only then
    // is it mapped (maximized) and shown, and the splash put away. The
    // two are never on screen competing where a hidden window gets
    // frames; where it gets none, the wake above maps it behind the
    // splash first. A later window finds no splash, and waits only for
    // its renderer.
    // The page's render is the last step of the boot the splash's rail
    // shows (lib/splash-progress.cjs). The rail hears it, and its page
    // has answered (about a millisecond; at most STEP_ANSWER_WAIT_MS),
    // before the window replaces the splash; and when it lands too late
    // for the minimum to show it, the splash holds until
    // SPLASH_COMPLETE_HOLD_MS after it landed. A later window's wait
    // that gave up on the render (it has no splash) is revealed anyway;
    // a renderer gone before it rendered fails the boot.
    beforeShow: () => revealGate(splash, appReady),
    // While the splash stands in, the wait for the page has no bound and
    // Restart and Quit are the way out. A splash that has lost its page
    // (lib/splash.cjs lost: it failed to load, left, exited, crashed past
    // its reloads, or has nothing to offer) offers neither: the page then
    // gets the 15 s bound back, and one that has not rendered by then fails the boot with
    // the failure dialog, rather than a launch waiting forever behind a
    // dead splash or revealing a window that may be empty.
    abort: abortWhenLost(splash.lost(), appReady.ready),
    // The page's rendered word means a frame was drawn: it passes the
    // first-show guard as ready-to-show does, which a window that was
    // never on screen may never reach (lib/startup.cjs awaitFirstShow).
    painted: appReady.ready,
    // Map maximized, show, and put the splash away at that moment —
    // not when the page later finishes loading. Never for a window
    // whose first page failed (lib/startup.cjs).
    // A launch the user cancelled by closing the splash is quitting,
    // and reveals nothing.
    reveal: () => {
      wake.stop();
      if (unwake) unwake();
      granted.revealing();
      revealed = true;
      revealMaximized(win, {
        cancelled: () => splash.dismissed(),
        onMapped: mapped,
        // A woken window is up already: what the show listeners would do.
        onUp: () => keeper.shown(win),
        afterShow: () => splash.close(),
      });
    },
  };
  if (IS_DEV) {
    win.webContents.openDevTools({ mode: "detach" });
    await openFirstPage(win, VITE_DEV_URL, firstPage);
  } else {
    // Packaged static SvelteKit bundle, served via the custom
    // `app://` scheme registered above. The bundle's chunks do
    // dynamic imports off the page's origin, so we need a real
    // origin (not `file://`) for them to resolve.
    //
    // Load the root path, not `/index.html` — SvelteKit's client
    // router reads `location.pathname` and treats `/index.html`
    // as a non-route (the app has no `routes/index.html` page).
    // The protocol handler maps `/` to the index.html file.
    await openFirstPage(win, `${APP_ORIGIN}/`, firstPage);
  }
  return win;
}

/**
 * Wire `app://localhost/...` to the packaged SvelteKit bundle.
 *
 * Resolution rules:
 *   - `/_app/...` and other extensioned paths → file in the bundle.
 *   - any extensionless path → `index.html` (SvelteKit SPA fallback).
 *   - 403 if the resolved path escapes the bundle dir, 400 if it does
 *     not decode (lib/bundle-path.cjs).
 */
function registerAppProtocol() {
  const bundleDir = path.join(process.resourcesPath, "frontend", "build");
  protocol.handle(APP_SCHEME, async (request) => {
    // Every answer carries the renderer's policy — the index, the SPA
    // fallback, every asset and every error — so no path, however
    // spelled, serves a document without it (lib/renderer-csp.cjs).
    const target = bundleTarget(bundleDir, new URL(request.url).pathname, path);
    return policedResponse(await serveBundlePath(bundleDir, target), rendererPolicyNow());
  });
}

async function serveBundlePath(bundleDir, target) {
  if (target.kind === "bad") return new Response("bad request", { status: 400 });
  if (target.kind === "forbidden") return new Response("forbidden", { status: 403 });
  try {
    await fs.promises.access(target.file);
    return await net.fetch(pathToFileURL(target.file).toString());
  } catch {
    // SPA fallback — anything routerly (no file extension)
    // hands back the index so SvelteKit's client router takes
    // over. A real missing asset (image, css) returns 404.
    if (target.route) {
      return net.fetch(pathToFileURL(path.join(bundleDir, "index.html")).toString());
    }
    return new Response("not found", { status: 404 });
  }
}

/**
 * Development: the Vite server's main-frame responses get the header
 * half of the policy, appended to the policy SvelteKit's dev server
 * sends itself. Electron keeps one onHeadersReceived listener per
 * session; this is the default session's only one.
 */
function policeDevServer() {
  if (!DEV_ORIGIN) {
    console.error(`[main] VITE_DEV_URL ${VITE_DEV_URL} is not a plain http(s) origin; no policy header`);
    return;
  }
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: [`${DEV_ORIGIN}/*`] },
    (details, callback) =>
      callback(withPolicyHeader(details, { devOrigin: DEV_ORIGIN, policy: rendererPolicyNow() })),
  );
}

// Window controls for the renderer's custom (frameless) titlebar.
// Each resolves the sender's own window, so they're correct even if a
// second window ever exists. `close` goes through win.close() so the
// existing close-prompt guard (win.on("close", …)) still fires.
ipc.on("ani-gui:window:minimize", (event) => {
  BrowserWindow.fromWebContents(event.sender)?.minimize();
});
ipc.on("ani-gui:window:toggle-maximize", (event) => {
  const w = BrowserWindow.fromWebContents(event.sender);
  if (!w) return;
  if (w.isMaximized()) w.unmaximize();
  else w.maximize();
});
ipc.on("ani-gui:window:close", (event) => {
  BrowserWindow.fromWebContents(event.sender)?.close();
});
// Synchronous so the titlebar can paint the correct maximize/restore
// icon on first render without a flash; the maximize-changed event keeps
// it live afterwards.
ipc.onSync("ani-gui:window:is-maximized", (event) => {
  event.returnValue = Boolean(BrowserWindow.fromWebContents(event.sender)?.isMaximized());
}, false);

// IPC handlers for the renderer's preload bridge. Exposed as
// window.aniGui.pickDirectory() / .pickFile() / .revealInFolder(path).
ipc.handle("ani-gui:pick-directory", async (_event, options) => {
  const result = await dialog.showOpenDialog({
    properties: ["openDirectory", "createDirectory"],
    title: options?.title || "Choose download folder",
    defaultPath: options?.defaultPath || undefined,
  });
  if (result.canceled || !result.filePaths?.[0]) return null;
  return result.filePaths[0];
});

// Native file picker — used by the settings page to let the user
// point at an external-player executable the backend's lookup can't
// find (a portable folder, an unusual install). Mirrors
// pick-directory: returns the absolute path or null on cancel.
ipc.handle("ani-gui:pick-file", async (_event, options) => {
  const filters = Array.isArray(options?.filters) ? options.filters : undefined;
  const result = await dialog.showOpenDialog({
    properties: ["openFile"],
    title: options?.title || "Choose file",
    defaultPath: options?.defaultPath || undefined,
    filters,
  });
  if (result.canceled || !result.filePaths?.[0]) return null;
  return result.filePaths[0];
});

ipc.handle("ani-gui:reveal-in-folder", async (_event, dirPath) => {
  // An existing absolute directory and nothing else: openPath opens a
  // file in its application and runs an executable (lib/reveal-folder.cjs).
  if (!isRevealableDirectory(dirPath, { pathModule: path, statSync: fs.statSync })) return false;
  // Use openPath for directories (showItemInFolder targets a file
  // and selects it). Returns '' on success per Electron docs.
  const err = await asUser(() => shell.openPath(dirPath));
  return err === "";
});

// Latest active-download count pushed by the renderer (see preload's
// notifyActiveDownloads). Main reads this synchronously at close
// time to decide whether to prompt the user before quitting.
let activeDownloadCount = 0;
// Set true once the user has confirmed "Quit anyway" so the
// follow-up close (which we synthesise via win.close()) skips the
// prompt. Without this we'd recurse.
let confirmedQuit = false;

ipc.on("ani-gui:active-downloads", (_event, count) => {
  if (typeof count !== "number" || !Number.isFinite(count) || count < 0) return;
  activeDownloadCount = Math.floor(count);
});

// The Settings writes the renderer still has to send (see preload's
// `settings`): a close while it has them is held until the renderer has
// flushed, for at most SETTINGS_FLUSH_MS (lib/settings-flush.cjs).
const SETTINGS_FLUSH_MS = 3000;
const settingsFlush = createSettingsFlush({
  boundMs: SETTINGS_FLUSH_MS,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (timer) => clearTimeout(timer),
});
ipc.on("ani-gui:settings:pending", (_event, pending) => {
  settingsFlush.setPending(pending === true);
});
ipc.on("ani-gui:settings:flushed", (_event, seq) => settingsFlush.flushed(seq));

// Synchronous read of the current locale from config.toml. The renderer
// needs this on EVERY load (not just at first window creation) because
// changing the language in Settings triggers a renderer reload but
// leaves main.js running — the locale value baked into
// `webPreferences.additionalArguments` at window-creation time stays
// frozen at whatever config.toml held when Electron first started.
// Re-reading the file here is cheap (config is a handful of KB) and
// happens once per renderer load.
ipc.onSync("ani-gui:read-config-locale", (event) => {
  event.returnValue = readConfigLocale();
}, null);

// The preload's one synchronous ask for the launch's secret, answered
// only to the app's own page in a window it was handed to; anything
// else gets null (lib/secret-handoff.cjs).
ipc.onSync(SECRET_CHANNEL, (event) => {
  event.returnValue = secrets.answer(event);
}, null);

// ─── Account integration IPC handlers ──────────────────────────────
//
// See .planning/account-integration.md §3.3 (OAuth flow) and §3.4
// (token storage). The Rust backend never touches safeStorage — every
// token operation is mediated by these handlers.

/**
 * Path where encrypted tokens for the given provider live. One file
 * per provider so disconnect can rm a single file cleanly.
 * `app.getPath("userData")` is the OS-canonical per-app data dir:
 *   - Linux: $XDG_CONFIG_HOME/ani-gui (defaults to ~/.config/ani-gui)
 *   - macOS: ~/Library/Application Support/ani-gui
 *   - Windows: %APPDATA%\ani-gui
 */
function tokenPathFor(provider) {
  const dir = path.join(app.getPath("userData"), "tokens");
  // The directory may not exist on first install; mkdir -p.
  fs.mkdirSync(dir, { recursive: true });
  // Allowlist provider slugs to prevent path traversal via a malicious
  // renderer payload (defensive — preload exposes a closed enum, but
  // belt-and-braces).
  if (!/^[a-z]+$/.test(provider)) {
    throw new Error("invalid provider slug");
  }
  return path.join(dir, `${provider}.bin`);
}

// Track the active OAuth attempt so a cancel can stop the server.
let activeOAuth = null;

/**
 * Begin the OAuth flow for the given provider. Opens the consent URL
 * in the OS browser and listens on 127.0.0.1:53682 for the callback.
 * Renderer gets `{ code, state }` back when the user approves, or an
 * error with one of the documented `kind`s.
 */
ipc.handle("ani-gui:account:open-oauth", async (_event, { authUrl }) => {
  if (typeof authUrl !== "string" || !authUrl.startsWith("https://")) {
    return { ok: false, kind: "bad_request" };
  }
  // Cancel any previous in-flight attempt — a fresh click should
  // start fresh, not stack on top.
  if (activeOAuth) {
    try {
      activeOAuth.stop();
    } catch {
      /* ignore */
    }
    activeOAuth = null;
  }
  let server;
  try {
    // The page the browser lands on speaks the app's language.
    server = startOAuthServer({ locale: mainLocale() });
  } catch (err) {
    return { ok: false, kind: "port_busy", message: String(err.message || err) };
  }
  activeOAuth = server;
  // Wait for the bind to complete before opening the consent URL.
  // server.listen() is async — the `listening` event fires after
  // server.ready resolves, and only then is the socket accepting.
  // An already-authorised browser profile that redirects immediately
  // would otherwise race the bind and hit ECONNREFUSED.
  try {
    await server.ready;
  } catch (err) {
    // Same drain rationale as the openExternal branch below: when server.ready rejects the bind
    // helper also synchronously rejects server.promise; attach a
    // no-op handler so Node doesn't surface an unhandledRejection
    // after we return.
    server.promise.catch(() => {});
    activeOAuth = null;
    const msg = String(err.message || err);
    let kind = "error";
    if (msg.startsWith("port_busy")) kind = "port_busy";
    return { ok: false, kind, message: msg };
  }
  // shell.openExternal returns a Promise — on
  // hosts with no default browser (or where xdg-open / the desktop
  // portal can't dispatch the URL) it rejects, and the prior fire-
  // and-forget call left the OAuth server running while the renderer
  // hung in `connecting` until the 5-minute timeout. Await + handle
  // the rejection so we shut down the listener and surface a launch
  // error immediately.
  try {
    await openExternal(authUrl);
  } catch (err) {
    // server.stop() rejects server.promise with
    // "cancelled". We're about to bail without awaiting it, so attach
    // a no-op drain first — otherwise Node surfaces an
    // unhandledRejection on hosts where openExternal fails (no
    // default browser / xdg-open / portal), which Electron 28+ may
    // upgrade to a process exit. The drain has to land BEFORE stop()
    // so the rejection is never observed without a handler.
    server.promise.catch(() => {});
    server.stop();
    activeOAuth = null;
    return {
      ok: false,
      kind: "browser_launch_failed",
      message: String((err && err.message) || err),
    };
  }
  try {
    const result = await server.promise;
    activeOAuth = null;
    return { ok: true, code: result.code, state: result.state };
  } catch (err) {
    activeOAuth = null;
    const msg = String(err.message || err);
    let kind = "error";
    if (msg.startsWith("port_busy")) kind = "port_busy";
    else if (msg.startsWith("timeout")) kind = "timeout";
    else if (msg.startsWith("cancelled")) kind = "cancelled";
    else if (msg.startsWith("oauth_error")) kind = "oauth_error";
    return { ok: false, kind, message: msg };
  }
});

/** Cancel the active OAuth attempt (renderer pressed cancel). */
ipc.handle("ani-gui:account:cancel-oauth", () => {
  if (activeOAuth) {
    try {
      activeOAuth.stop();
    } catch {
      /* ignore */
    }
    activeOAuth = null;
    return true;
  }
  return false;
});

// The OS keyring, asked asynchronously and, on Linux, from the keyring
// helper rather than this process (see lib/keyring.cjs): its first
// answer can wait on an unlock prompt or an unresponsive secret
// service, and this process's thread is the one the windows run on.
const keyringHelper = createHelperClient({
  spawn,
  ...helperCommand({
    execPath: process.execPath,
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    env: process.env,
  }),
});
const keyring = createKeyring({
  platform: process.platform,
  safeStorage,
  helper: keyringHelper,
});
// However this process exits; a helper waiting on the keyring answers
// no signal but SIGKILL, and would outlive the app otherwise. A main
// process that is killed or crashes runs no exit handler: its helper
// ends when it next reads its closed input.
process.on("exit", () => keyringHelper.stop());

/**
 * Encrypt + persist tokens for the given provider. The JSON body
 * (`{access_token, refresh_token, expires_at_epoch_s, user_id}`) is
 * encrypted with the OS keyring and written to a per-provider file.
 * Refused as `encryption_unavailable` when the keyring would only
 * obfuscate it (see `isRealEncryption` in lib/keyring.cjs), so the
 * renderer can point the user at the missing keyring.
 */
ipc.handle("ani-gui:account:set-token", (_event, { provider, payload }) =>
  writeToken({ file: () => tokenPathFor(provider), fs, keyring, payload }),
);

/**
 * Decrypt + return the persisted token payload for the given
 * provider: `{ ok: true, payload }`, or `{ ok: false, kind }` for an
 * absent file / unusable keyring / failed decryption. Asynchronous: a
 * keyring that is locked or not answering holds this call, not the
 * renderer and not this process.
 */
ipc.handle("ani-gui:account:get-token", (_event, provider) =>
  readToken({ file: () => tokenPathFor(provider), fs, keyring }),
);

/** Delete the persisted token file for the given provider. */
ipc.handle("ani-gui:account:clear-token", async (_event, provider) =>
  clearToken({ file: () => tokenPathFor(provider), fs }),
);

/**
 * Open an https URL in the OS browser. Used by the /account page's
 * Privacy Policy link. Only allows https / http schemes — a renderer
 * compromise can't redirect this to a file:// path.
 */
ipc.handle("ani-gui:open-external", async (_event, url) => {
  if (typeof url !== "string") return false;
  if (!/^https?:\/\//.test(url)) return false;
  await openExternal(url);
  return true;
});

/**
 * Close-path guard. Called from window 'close' and app 'before-quit';
 * intercepts both X-button and Cmd+Q / dock-quit / OS shutdown. Uses
 * showMessageBoxSync so the close-handler's preventDefault sticks —
 * the async variant returns after the close has already been
 * committed.
 */
function maybePromptOnClose(win, event) {
  if (confirmedQuit) return false;
  if (activeDownloadCount <= 0) return false;
  event.preventDefault();
  const choice = dialog.showMessageBoxSync(
    win,
    closePromptOptions({ locale: mainLocale(), count: activeDownloadCount }),
  );
  if (choice === 1) {
    confirmedQuit = true;
    // Re-trigger the close path. The flag above makes this no-op
    // through the guard so the window actually closes this time.
    if (win && !win.isDestroyed()) win.close();
    else app.quit();
  }
  // This event is prevented either way: cancelled, or superseded by
  // the close re-triggered above.
  return true;
}

/**
 * The locale the main process's own dialogs speak in: the one the
 * renderer would come up in (see lib/main-messages.cjs). Read when
 * asked rather than once — a language change in Settings rewrites
 * config.toml and reloads the renderer while this process runs on.
 */
function mainLocale() {
  return resolveLocale({
    configured: readConfigLocale(),
    appLocale: app.getLocale(),
    preferred: app.getPreferredSystemLanguages(),
  });
}

/**
 * Tell the user the boot failed, where there is a user to tell (see
 * lib/boot-failure.cjs). Resolves when the dialog is dismissed or has
 * timed out, or at once when none is shown.
 */
function reportBootFailure(err) {
  // A failed boot has no window worth bringing forward: a later launch
  // that arrives while this one says why must not re-show it. Nor may a
  // wake still pending map it again (createWindow, frameWake).
  bootFailed = true;
  keeper.failed();
  // A failed boot's window is normally never revealed; what is on
  // screen is the splash (put away by the boot) and, rarely, a window
  // that failed after it was revealed. Hidden, not closed — closing the
  // last window would start a quit of its own, and that one exits with
  // code 0.
  for (const win of BrowserWindow.getAllWindows()) win.hide();
  return showBounded(
    bootFailureDialog({
      env: process.env,
      isDev: IS_DEV,
      locale: mainLocale(),
      error: err,
    }),
    (options) => dialog.showMessageBox(options),
  );
}

app.whenReady().then(() => {
  // How the app ends when the session ends, or when a stop signal
  // arrives (Linux). At ready, not before: see lib/termination-signals.cjs.
  const stopSignals = takeOverStopSignals();
  const sessionEnd = watchSessionEnd({
    platform: process.platform,
    powerMonitor,
    spawn,
    envs,
    onEnding: (reason) => {
      stopSignals.sessionEnding();
      console.log(`[main] the session is ending (${reason}); quitting`);
      quitUnattended();
    },
    logError: console.error,
  });
  app.on("will-quit", () => sessionEnd.stop());
  // GNOME's Reduced Motion switch never reaches Chromium on its own
  // (see lib/reduced-motion.cjs). The read runs beside the backend's
  // start and settles within its own short budget; the first window
  // waits for it, because a window takes the preference it opens with.
  // Appending after ready is not the Ozone case above: Chromium reads
  // this switch each time a window's preferences are computed, not once
  // at process start.
  const reducedMotion = applyReducedMotion({
    platform: process.platform,
    exec: execText,
    appendSwitch: (name) => app.commandLine.appendSwitch(name),
    // GSettings applies per-desktop overrides: read as the user's desktop.
    env: envs.forProgram(),
    // Only a reader that cannot be started, or a switch that cannot be
    // appended, is said; a desktop without the portal is routine.
    logError: console.error,
  });
  return bootApp({
    spawnBackend: async () => {
      // Drop Electron's default app menu (File / Edit / View / Window /
      // Help) — the in-window topbar + rail are the navigation surface;
      // the platform menu was just adding a strip of system chrome the
      // app doesn't use.
      Menu.setApplicationMenu(null);
      if (IS_DEV) policeDevServer();
      else registerAppProtocol();
      return spawnBackend();
    },
    // The splash opens at once, before the desktop's reduced-motion
    // setting is read; it holds its first frame until the read settles
    // and is then told to move or to rest on its still frame
    // (lib/splash.cjs), so a reduced-motion user never sees motion.
    showSplash: () => {
      splash.show();
      reducedMotion.then((reduced) => splash.motionPreference(reduced === true));
    },
    suppressSplash: () => {
      bootFailed = true;
      splash.suppress();
    },
    // The launch's remote flags, decided by the backend within its
    // two-second cap; the window opens with them, and only with the
    // backend's own answer, so the renderer has them before its first
    // page and never runs a flag the other way from the backend
    // (lib/launch-flags.cjs). A quit stops the asking. The wait is given
    // up, failing the boot with its dialog, when the backend exits, or
    // when no splash stands in to offer Restart and Quit: none was made,
    // or it lost its page (flagsGiveUp).
    fetchFlags: (backend) => {
      let answered;
      const answer = new Promise((resolve) => (answered = resolve));
      const asked = waitForLaunchFlags(backend.apiBase, {
        fetch,
        secret: backend.internalSecret,
        stopped: () => quitGoingAhead,
        abort: flagsGiveUp({
          standsIn: () => splash.standsIn(),
          lost: splash.lost(),
          exited: backendExited(),
          answered: answer,
        }),
        logError: console.error,
        log: console.log,
      });
      asked.then(answered, () => {});
      return asked;
    },
    // The backend's handshake and the flags' decision, each lighting a
    // stretch of the splash's rail as it lands.
    stepDone: (step) => {
      splash.progress(step);
    },
    closeSplash: () => splash.close(),
    createWindow: async (backend, launchFlags) => {
      await reducedMotion;
      await createWindow(backend, launchFlags);
      // The boot's window is open: what it was opened against is what
      // a later window needs (see windowKeeper) — its lanes included,
      // and the launch's flags, which stay the session's.
      keeper.booted(bootedWith(backend, launchFlags));
    },
    stopBackend: killBackendTree,
    reportFailure: reportBootFailure,
    // A quit asked for while the failure dialog is up — a signal, the
    // session ending — is held back and answered with the exit below:
    // left alone it would exit with code 0.
    onQuitAsked: (ended) =>
      app.on("before-quit", (event) => {
        event.preventDefault();
        ended();
      }),
    quitting: () => quitGoingAhead,
    exit: (code) => app.exit(code),
    logError: console.error,
  });
});

/**
 * Quit without the downloads prompt: nobody is there to answer it.
 * The session is ending, or a stop signal asked, and a modal prompt
 * would only hold the quit until the stop turns into a kill.
 */
function quitUnattended() {
  confirmedQuit = true;
  app.quit();
}

/**
 * Linux: answer SIGTERM, SIGINT and SIGHUP so that a signal sent to
 * every process of the app, or any after the session's end is announced
 * (`sessionEnding()`), ends it by that signal, its storage written out,
 * instead of the abort Chromium falls into (lib/termination-signals.cjs).
 * Returns the takeover.
 */
function takeOverStopSignals() {
  const takeover = installTerminationSignals({
    platform: process.platform,
    source: process,
    mainPid: process.pid,
    listHelpers: () => app.getAppMetrics(),
    readProcStat: (pid) => {
      try {
        return fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      } catch {
        return null;
      }
    },
    requestQuit: () => quitUnattended(),
    beforeEnd: (signal, reason) => {
      // The terminal this was launched from may be gone (SIGHUP):
      // a failed write must not stop the ending.
      try {
        console.warn(`[main] ${signal}: ${reason}; ending by it`);
      } catch {
        // Nowhere to report it.
      }
      killBackendTree();
      persistStorage({
        flush: () => session.defaultSession.flushStorageData(),
        block: blockFor,
      });
    },
    raise: (signal) => process.kill(process.pid, signal),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id),
    now: () => Date.now(),
  });
  app.on("child-process-gone", (_event, details) => takeover.childProcessGone(details));
  return takeover;
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// Set once a quit has gone past its prompt: a boot cut short by that
// quit's stop ends as the quit (see bootApp in lib/startup.cjs).
let quitGoingAhead = false;

app.on("before-quit", (e) => {
  // Prompt on Cmd+Q / dock-quit / OS-shutdown if downloads are
  // active. The window-level `close` handler above covers the
  // X-button path; both reuse the same guard.
  const focused = BrowserWindow.getFocusedWindow();
  const win = focused || BrowserWindow.getAllWindows()[0];
  // Stop the backend and what it spawned (see killBackendTree) —
  // only when the quit goes ahead: a quit cancelled at the prompt
  // keeps the app, and so its backend (see lib/quit.cjs).
  if (
    handleBeforeQuit({
      promptOnClose: () => (win ? maybePromptOnClose(win, e) : false),
      stopBackend: killBackendTree,
    })
  ) {
    quitGoingAhead = true;
  }
});

// Clicking the dock icon on macOS while the app runs with no window
// open is answered like a later launch: the window is brought forward,
// or reopened against the running backend (see windowKeeper).
app.on("activate", () => {
  keeper.summon();
});
