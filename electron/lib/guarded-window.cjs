"use strict";

// Every window the main process makes is made here: the launch splash
// and the app's window alike. Each gets the navigation guard
// (window-guard.cjs) and the permission handlers (permissions.cjs) as
// it is made, before anything loads in it. tests/arch/window_guard.sh
// keeps windows from being made anywhere else.
//
// Both rule by the app's own document (app-document.cjs). The splash
// holds a file the main process loads, never the app's document, so a
// navigation inside it is refused and it is granted no permission; its
// page needs neither. The windows share the default session, so the
// permission handlers installed for one are the same ones for the
// other.
//
// The spellchecker is that session's too, and the app spell-checks
// nothing. On every launch, as the main process first reaches the
// session, the spellchecker starts with the system's language and
// begins loading its dictionary. On Linux and Windows that is a
// Hunspell dictionary fetched from a Google host: a request the app
// never asks for, to a host that is not one of its own (macOS uses its
// own spellchecker and fetches nothing). A window made with spellcheck
// off does not stop the fetch, which is the session's. So the session's
// languages are cleared once, before the first window. That holds only
// while nothing reaches the session and then yields before the first
// window is made: today the splash is made in the ready task, before
// the backend is started and the app's protocol registered. Electron's
// documentation says an empty list falls back to en-US; measured on
// Electron 33 on Linux, nothing is fetched (the profile's Dictionaries
// folder stays empty). Windows was not measured. Each window is still made with
// spellcheck off, so none underlines what is typed in it.

const { guardWindow } = require("./window-guard.cjs");
const { guardPermissions } = require("./permissions.cjs");

/** A maker of guarded windows: `make(options)` answers a new window.
 *  `defaultSession()` answers the session the windows share, read at
 *  the first window, when the app is ready. */
function guardedWindowMaker({ BrowserWindow, app, openExternal, logError, defaultSession }) {
  let languagesCleared = false;
  return (options) => {
    if (!languagesCleared) {
      languagesCleared = true;
      // A refusal must not keep every window from opening.
      try {
        defaultSession().setSpellCheckerLanguages([]);
      } catch (err) {
        logError(`[main] the spellchecker's languages could not be cleared: ${err?.message ?? err}`);
      }
    }
    const win = new BrowserWindow({
      ...options,
      webPreferences: { ...options.webPreferences, spellcheck: false },
    });
    guardWindow(win.webContents, { app, openExternal, logError });
    guardPermissions(win.webContents.session, { app });
    return win;
  };
}

module.exports = { guardedWindowMaker };
