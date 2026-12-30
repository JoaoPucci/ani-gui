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
// nothing. As the session comes to be it starts the spellchecker, and
// on Linux, and on Windows for a language Windows' own spellchecker
// lacks, it then fetches a dictionary for the system's language from a
// Google host: a request the app never asks for, to a host that is not
// one of its own. A window made with spellcheck off does not stop that
// fetch, which is the session's. A session left no language to check
// fetches none, so the session is told so once, before the first
// window is made. Each window is still made with spellcheck off, so
// none underlines what is typed in it.

const { guardWindow } = require("./window-guard.cjs");
const { guardPermissions } = require("./permissions.cjs");

/** A maker of guarded windows: `make(options)` answers a new window.
 *  `defaultSession()` answers the session the windows share, read at
 *  the first window, when the app is ready. */
function guardedWindowMaker({ BrowserWindow, app, openExternal, logError, defaultSession }) {
  let languagesCleared = false;
  return (options) => {
    if (!languagesCleared) {
      defaultSession().setSpellCheckerLanguages([]);
      languagesCleared = true;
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
