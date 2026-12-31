"use strict";

// Every window the main process makes — the launch splash as well as
// the app's — gets the navigation guard and the permission handlers as
// it is made, before anything loads in it. The splash was once made with
// a bare `new BrowserWindow`, and nothing guarded it.

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

const { appDocumentFrom } = require("./app-document.cjs");
const { guardedWindowMaker } = require("./guarded-window.cjs");
const { splashWindowOptions } = require("./splash.cjs");

const APP = appDocumentFrom({ isDev: false });

/** A BrowserWindow stand-in that records what was installed on it, and
 *  `log` the order windows were made in beside the session's calls. */
function fakeBrowserWindow(log = []) {
  const made = [];
  class FakeWindow {
    constructor(options) {
      log.push("window");
      this.options = options;
      const contents = new EventEmitter();
      contents.setWindowOpenHandler = (fn) => (contents.openHandler = fn);
      contents.session = {
        setPermissionRequestHandler: (fn) => (contents.session.request = fn),
        setPermissionCheckHandler: (fn) => (contents.session.check = fn),
      };
      this.webContents = contents;
      made.push(this);
    }
  }
  return { FakeWindow, made };
}

function maker() {
  const log = [];
  const { FakeWindow, made } = fakeBrowserWindow(log);
  const opened = [];
  // The default session every window shares, as far as the spellchecker
  // goes: what its languages were set to, in order with the windows.
  const defaultSession = {
    setSpellCheckerLanguages: (languages) => log.push(["languages", languages]),
  };
  const make = guardedWindowMaker({
    BrowserWindow: FakeWindow,
    app: APP,
    openExternal: (url) => opened.push(url),
    logError: () => {},
    defaultSession: () => defaultSession,
  });
  return { make, made, opened, log };
}

function navigate(win, event, url) {
  let prevented = false;
  win.webContents.emit(event, { url, isMainFrame: false, preventDefault: () => (prevented = true) }, url);
  return prevented;
}

test("the splash's window is made with its options, and guarded before it is handed back", () => {
  const { make, made, opened } = maker();
  const options = splashWindowOptions();
  const win = make(options);
  assert.equal(made.length, 1);
  assert.equal(win, made[0]);
  assert.deepEqual(win.options, {
    ...options,
    webPreferences: { ...options.webPreferences, spellcheck: false },
  });
  // Navigation: nothing but the app's document, a web page offered to
  // the system browser instead.
  assert.equal(navigate(win, "will-navigate", "file:///tmp/dropped.html"), true);
  assert.equal(navigate(win, "will-navigate", "https://example.com/"), true);
  assert.deepEqual(opened, ["https://example.com/"]);
  assert.equal(navigate(win, "will-redirect", "data:text/html,x"), true);
  assert.equal(navigate(win, "will-frame-navigate", "file:///tmp/x.html"), true);
  assert.equal(navigate(win, "will-attach-webview", "app://localhost/"), true);
  assert.deepEqual(win.webContents.openHandler({ url: "app://localhost/" }), { action: "deny" });
  // Permissions: the splash's document is not the app's, so it gets none.
  const session = win.webContents.session;
  let granted = null;
  session.request(win.webContents, "fullscreen", (v) => (granted = v), {
    requestingUrl: "file:///opt/ani-gui/splash/index.html",
  });
  assert.equal(granted, false);
  assert.equal(
    session.check(win.webContents, "clipboard-sanitized-write", "file://", {
      requestingUrl: "file:///opt/ani-gui/splash/index.html",
    }),
    false,
  );
});

test("the app's window is guarded the same way, and its document keeps what it uses", () => {
  const { make } = maker();
  const win = make({ show: false });
  assert.equal(navigate(win, "will-navigate", "app://localhost/settings"), false);
  assert.equal(navigate(win, "will-navigate", "file:///tmp/dropped.html"), true);
  let granted = null;
  win.webContents.session.request(win.webContents, "fullscreen", (v) => (granted = v), {
    requestingUrl: "app://localhost/play/1",
  });
  assert.equal(granted, true);
});

// The app spell-checks nothing. Electron's spellchecker is on for a
// window that does not say otherwise: each window is made with it off.
test("every window is made with the spellchecker off, whatever its options say", () => {
  const { make, made } = maker();
  const { appWindowOptions } = require("./app-window.cjs");
  const app = appWindowOptions({
    width: 1280,
    height: 800,
    preload: "/opt/ani-gui/preload.js",
    additionalArguments: [],
  });
  for (const options of [
    splashWindowOptions(),
    app,
    { show: false },
    { webPreferences: { spellcheck: true, sandbox: true } },
  ]) {
    make(options);
  }
  assert.equal(made.length, 4);
  for (const win of made) {
    assert.equal(win.options.webPreferences.spellcheck, false);
  }
  // What else the options asked for is kept.
  assert.equal(made[0].options.webPreferences.sandbox, true);
  assert.equal(made[1].options.webPreferences.preload, "/opt/ani-gui/preload.js");
  assert.equal(made[1].options.width, 1280);
  assert.equal(made[3].options.webPreferences.sandbox, true);
});

// The download is the session's, not a window's. On every launch,
// as the main process first reaches the default session every window
// shares, its spellchecker starts with the system's language and
// begins loading a dictionary, which on Linux and Windows (Hunspell) is
// fetched from a Google host. Its languages are cleared before the
// first window, and nothing is then fetched.
test("the session is left no spellchecker language before the first window is made, once", () => {
  const { make, log } = maker();
  make(splashWindowOptions());
  make({ show: false });
  assert.deepEqual(log, [["languages", []], "window", "window"]);
});

// Were the call refused (an Electron whose spellchecker API changed),
// no window would open at all. The refusal is logged once and every
// window is still made.
test("a session that refuses the call still gets its windows, the refusal logged once", () => {
  const { FakeWindow, made } = fakeBrowserWindow();
  const logged = [];
  let asked = 0;
  const make = guardedWindowMaker({
    BrowserWindow: FakeWindow,
    app: APP,
    openExternal: () => {},
    logError: (...args) => logged.push(args.join(" ")),
    defaultSession: () => ({
      setSpellCheckerLanguages: () => {
        asked += 1;
        throw new Error("not supported");
      },
    }),
  });
  make(splashWindowOptions());
  make({ show: false });
  assert.equal(made.length, 2);
  assert.equal(asked, 1);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /spellchecker/);
  assert.match(logged[0], /not supported/);
});
