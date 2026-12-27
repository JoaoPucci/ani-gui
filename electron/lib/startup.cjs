"use strict";

// The main process's boot sequence, lifted out of main.js so the
// failure paths can be exercised without Electron.

/**
 * Load the window's first page.
 *
 * Only a superseded load is survivable. Electron rejects `loadURL`
 * with ERR_ABORTED whenever another main-frame navigation starts
 * before the first page finishes loading, and the window that
 * navigation lands in still works, so that rejection is logged and
 * dropped — unless the commit had already answered an error status
 * (below), which decides the load failed whatever replaces it.
 * Every other rejection — a refused connection, a renderer that
 * crashed mid-load (ERR_FAILED) — leaves a window with nothing on it,
 * a close button included (see awaitFirstShow), so it propagates and
 * fails the boot.
 *
 * So does a page that arrives as an error page. `loadURL` resolves
 * for anything that arrives, and the app serves its own error pages:
 * a bundle with no index.html is answered by the app:// handler with
 * a 404, which loads like any page and leaves the same bare window
 * around the words "not found". The status comes from the
 * navigation's commit, and for an app:// page that is the status the
 * protocol handler answered with: on the Electron this app ships,
 * `did-navigate` reports the handler's 404 or 500 as sent, not the
 * `-1` Electron documents for navigations outside HTTP. A `-1`, or no
 * status at all, is nothing to judge.
 */
async function loadFirstPage(win, url, logError, onFailed = () => {}) {
  // Taken once: a window closed mid-load is destroyed, and reading
  // `webContents` off a destroyed window throws.
  const contents = win.webContents;
  let status = null;
  // An error status is known at the commit, before the load ends and
  // perhaps before the page's first paint: `onFailed` hears it then.
  const onNavigate = (_event, _url, httpResponseCode) => {
    status = httpResponseCode;
    if (typeof status === "number" && status >= 400) onFailed();
  };
  contents.once("did-navigate", onNavigate);
  try {
    await win.loadURL(url);
  } catch (err) {
    if (!err || err.code !== "ERR_ABORTED") {
      onFailed();
      throw err;
    }
    // An error status already decided this open failed; a navigation
    // taking over does not undo that.
    if (typeof status === "number" && status >= 400) {
      throw new Error(`first page answered ${status} (${url})`);
    }
    logError("[main] first page superseded before it finished loading:", err);
    return;
  } finally {
    contents.removeListener("did-navigate", onNavigate);
  }
  if (typeof status === "number" && status >= 400) {
    throw new Error(`first page answered ${status} (${url})`);
  }
}

// How long a packaged launch gives its window to reach ready-to-show,
// or its page to say it rendered (awaitFirstShow's `painted`):
// two minutes, the handshake's budget, for the handshake's reason
// (lib/backend-handshake.cjs).
//
// The deadline is for a window that will never paint. One that is
// lost for a reason the boot can see does not wait for it: a renderer
// that dies and a first page that fails to load fail the boot when
// they happen. What is left is a renderer alive and stuck, which is
// rare, against a first paint that is merely slow, which is not — it
// waits on a renderer starting and the bundle being read from the
// same disk that made the backend's first start take 24 s, and on a
// machine rendering in software it waits on that too. A deadline that
// calls slow "failed" costs a working install its launch; one that is
// long only delays the report of a window that was never coming.
const FIRST_SHOW_TIMEOUT_MS = 120_000;

/**
 * How long a launch gives its window to reach ready-to-show (or its
 * page to say it rendered), or `null` for no deadline.
 *
 * A dev launch has none. Its first page comes from Vite, and a cold
 * Vite re-optimizing its dependencies can take longer over the first
 * paint than any figure fit for the packaged bundle. The developer is
 * at the terminal watching it work and can stop it there; ending
 * `pnpm dev` under them would be the launcher getting in the way. A
 * renderer that dies still fails a dev launch — awaitFirstShow keeps
 * that half whatever the deadline.
 */
function firstShowTimeoutMs({ isDev }) {
  return isDev ? null : FIRST_SHOW_TIMEOUT_MS;
}

/**
 * Resolve when the window reaches `ready-to-show`; reject when its
 * renderer dies first, when the window is closed first, or when it
 * has not got there within `timeoutMs` — unless that is `null` or
 * left out, which sets no deadline (see firstShowTimeoutMs).
 *
 * The window stays hidden until it is revealed after `ready-to-show`
 * (main.js maximizes it, which maps it, only then; or a wake maps it
 * behind the splash when its page can draw no frames hidden), so the
 * splash is all that is in front while it waits. A window that never gets its
 * first paint would leave the splash standing, with nothing to click
 * — the app's window is frameless, its close button the renderer's to
 * draw — and the app would otherwise sit there with its backend
 * running behind it.
 *
 * After the first show the guard lets go: a later renderer crash is
 * not a boot failure.
 *
 * `painted`, when given, settles true once the page has said it
 * rendered (lib/app-window.cjs appReadyWaiter), which means a frame was
 * drawn: it passes the guard as ready-to-show does. A window that is not
 * on screen may never paint (native Wayland without GPU compositing),
 * and ready-to-show then never comes; the page's word does, once the
 * window is woken (lib/app-window.cjs frameWake). Anything but true
 * leaves the guard waiting for ready-to-show.
 */
function awaitFirstShow(win, { timeoutMs, painted }) {
  // Taken once, for the same reason as in loadFirstPage.
  const contents = win.webContents;
  return new Promise((resolve, reject) => {
    const settle = (fn, value) => {
      clearTimeout(timer);
      win.removeListener("ready-to-show", onShow);
      win.removeListener("closed", onClosed);
      contents.removeListener("render-process-gone", onGone);
      fn(value);
    };
    const onShow = () => settle(resolve);
    const onClosed = () =>
      settle(reject, new Error("window closed before the first show"));
    const onGone = (_event, details) =>
      settle(
        reject,
        new Error(
          `renderer gone before the first show (${details && details.reason})`,
        ),
      );
    const timer =
      timeoutMs == null
        ? undefined
        : setTimeout(
            () =>
              settle(
                reject,
                new Error(
                  `window did not reach ready-to-show within ${timeoutMs} ms`,
                ),
              ),
            timeoutMs,
          );
    win.once("ready-to-show", onShow);
    win.once("closed", onClosed);
    contents.on("render-process-gone", onGone);
    // settle() is idempotent in effect: a second call finds the listeners
    // gone and a promise that has already settled.
    Promise.resolve(painted).then(
      (rendered) => {
        if (rendered === true) settle(resolve);
      },
      () => {},
    );
  });
}

/**
 * Wait for `beforeShow`, keeping the first-show guard's watch on the
 * renderer meanwhile: one that dies during the wait fails the boot, as
 * it would before ready-to-show. A wait that fails is logged and ends.
 */
async function waitBeforeShow(contents, beforeShow, logError) {
  let gone = null;
  const onGone = (_event, details) => {
    gone = details || {};
  };
  contents.on("render-process-gone", onGone);
  try {
    await Promise.resolve()
      .then(beforeShow)
      .catch((err) => logError("[main] waiting to show the window:", err));
  } finally {
    contents.removeListener("render-process-gone", onGone);
  }
  if (gone) throw new Error(`renderer gone before the first show (${gone.reason})`);
}

/**
 * Load the window's first page, and reveal the window (`reveal`, a
 * plain show unless main.js passes its own) once it is ready to be
 * shown and `beforeShow` has settled — the one place it is put on
 * screen. Rejects when either the load (loadFirstPage) or the guard
 * (awaitFirstShow) fails.
 *
 * The reveal follows ready-to-show and does not wait for the load. The
 * two finish in either order — an error page paints like any other —
 * so once the open has failed (an error status at the commit, or a
 * rejected load), the reveal is off: a first paint arriving afterwards
 * must not put a failed window on screen.
 *
 * A window that is gone is not a failure. A quit while it loads — the
 * user closing the splash, on a boot taking its time — destroys it,
 * and the load rejects like a crashed renderer's (ERR_FAILED) while
 * the app is already quitting. That is a quit, and the open resolves
 * with nothing to report.
 */
async function openFirstPage(
  win,
  url,
  // `abort`: a promise whose rejection fails the open (and so the boot)
  // whatever it is waiting for, and keeps the window from being shown:
  // main.js passes lib/app-window.cjs abortWhenLost, which rejects when
  // the splash is lost and the page has not rendered within the bound
  // it then gets back.
  // `painted`: the page's word that it rendered, which passes the
  // first-show guard as ready-to-show does (awaitFirstShow).
  { timeoutMs, logError, beforeShow = async () => {}, reveal = () => win.show(), abort = new Promise(() => {}), painted },
) {
  const contents = win.webContents;
  let failed = false;
  const aborted = Promise.resolve(abort).then(
    () => new Promise(() => {}),
    (err) => {
      failed = true;
      throw err;
    },
  );
  // A rejection after the open has settled is nobody's.
  aborted.catch(() => {});
  // `beforeShow` is whatever must happen first — the splash on screen,
  // the page's first render (main.js).
  const shown = awaitFirstShow(win, { timeoutMs, painted })
    .then(() => waitBeforeShow(contents, beforeShow, logError))
    .then(() => {
      // `reveal` is what puts the window on screen — a plain show, or
      // main.js's map-maximized, show and close the splash — so a
      // window whose first page failed never reaches it.
      if (!failed) reveal();
    });
  try {
    const markFailed = () => {
      failed = true;
    };
    await Promise.race([Promise.all([loadFirstPage(win, url, logError, markFailed), shown]), aborted]);
  } catch (err) {
    failed = true;
    // Either part may go first: close() destroys the contents and
    // then the window, destroy() the other way round.
    if (win.isDestroyed() || contents.isDestroyed()) return;
    throw err;
  }
}

/**
 * Ask for the splash, spawn the backend, wait for the launch's flags
 * (lib/launch-flags.cjs: until the backend answers, or the wait is
 * given up, which fails the boot as below), then open the window against the
 * backend with those flags; the window's reveal takes the splash down
 * as it shows (main.js), and the boot closes it again here in case
 * nothing did. A splash that cannot be shown is logged and the boot
 * goes on without it. A failure ends the
 * process with code 1, in this order:
 *
 *   0. The splash is put away for good (`suppressSplash`): hidden, not
 *      closed, so it neither covers the report nor starts a quit as
 *      the last window closing.
 *   1. The backend tree is stopped. `app.exit` skips `before-quit`,
 *      which is where a normal quit stops it, and the backend's own
 *      watch only acts once this process is gone — which, with a
 *      dialog to show, may be a minute away.
 *   2. The failure is reported to the user — `reportFailure`, a dialog
 *      where there is someone to read it (lib/boot-failure.cjs). After
 *      the stop, so nothing is left running behind the dialog; awaited,
 *      so the exit does not take the dialog down unread.
 *   3. The app exits with code 1, however the report ended: dismissed,
 *      timed out, failed to show — or cut short by a quit asked for
 *      from outside while it was up. `onQuitAsked` is how the boot
 *      hears of that one: it is handed a function to call when the app
 *      is asked to quit, and has to keep that quit from running its
 *      own course, which would exit with code 0. It is only called
 *      once the boot has failed.
 *
 * Except a failure that a quit already under way caused — `quitting`
 * says so. The quit stops the backend, and a backend stopped during
 * its handshake fails it; that boot was quit, not broken, so it is
 * left to end as the quit does, with nothing logged or shown and the
 * quit's own exit code.
 */
async function bootApp({
  showSplash = () => {},
  suppressSplash = () => {},
  spawnBackend,
  fetchFlags = async () => null,
  // Each step of the boot as it lands, for the splash's rail
  // (lib/splash-progress.cjs): "backend", then "flags". The last,
  // "page", is the app's window's own (main.js).
  stepDone = () => {},
  createWindow,
  closeSplash = () => {},
  stopBackend,
  reportFailure = async () => {},
  onQuitAsked = () => {},
  quitting = () => false,
  exit,
  logError,
}) {
  try {
    showSplash();
  } catch (err) {
    logError("[main] could not show the splash:", err);
  }
  // The splash's rail is the user's view of the boot, not part of it.
  const reportStep = (step) => {
    try {
      stepDone(step);
    } catch (err) {
      logError("[main] could not tell the splash a step landed:", err);
    }
  };
  try {
    const backend = await spawnBackend();
    reportStep("backend");
    const flags = await fetchFlags(backend);
    reportStep("flags");
    // A quit asked for meanwhile — the splash closed from the taskbar,
    // say — takes its own course; no window is opened into it.
    if (quitting()) return;
    await createWindow(backend, flags);
    closeSplash();
  } catch (err) {
    if (quitting()) return;
    logError("[main] startup failed:", err);
    suppressSplash();
    stopBackend();
    const quitAsked = new Promise((resolve) => onQuitAsked(resolve));
    const reported = (async () => {
      try {
        await reportFailure(err);
      } catch (reportErr) {
        logError("[main] could not report the failed startup:", reportErr);
      }
    })();
    await Promise.race([reported, quitAsked]);
    exit(1);
  }
}

module.exports = {
  awaitFirstShow,
  bootApp,
  firstShowTimeoutMs,
  loadFirstPage,
  openFirstPage,
};
