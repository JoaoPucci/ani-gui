"use strict";

// The Browse pickers the renderer opens through the preload bridge
// (window.aniGui.pickDirectory / .pickFile): the download dialog's
// folder, and Settings' external player and Syncplay programs.
//
// Each opens over the window that asked for it, as Chromium's and VS
// Code's own pickers do. Handed a window, Electron makes the picker
// modal to it: the app waits while the picker is open, and the picker
// is kept above the app's window wherever the desktop honours a
// picker's parent. Opened without one, the app behind it went on
// taking clicks, and on Linux the picker could come up behind the
// app's window. A caller with no window of its own (none is known
// today) still gets a picker, opened on its own as before.
//
// `dialog` and `BrowserWindow` are Electron's, passed in so the choice
// can be tested without Electron. `dialog.showOpenDialog` is read each
// time a picker opens, never kept: the e2e suite swaps it in the running
// app to see what a picker is handed (electron/e2e/pickers.spec.ts).

/**
 * The window a picker asked for by `sender` (an IPC event's
 * webContents) opens over, or null when there is none to open over.
 */
function pickerOwner(BrowserWindow, sender) {
  try {
    const win = sender ? BrowserWindow.fromWebContents(sender) : null;
    return win && !win.isDestroyed() ? win : null;
  } catch {
    return null;
  }
}

/** Opens the picker over the sender's window, or on its own without one. */
function showPicker({ dialog, BrowserWindow }, sender, options) {
  const owner = pickerOwner(BrowserWindow, sender);
  return owner ? dialog.showOpenDialog(owner, options) : dialog.showOpenDialog(options);
}

/** The first path a picker's result chose, or null for a cancel. */
function chosenPath(result) {
  if (result.canceled || !result.filePaths?.[0]) return null;
  return result.filePaths[0];
}

/**
 * The IPC handlers for the bridge's pickers, each `(event, options)`
 * and answering the absolute path chosen, or null on cancel.
 */
function pickerHandlers(electron) {
  return {
    async pickDirectory(event, options) {
      const result = await showPicker(electron, event?.sender, {
        properties: ["openDirectory", "createDirectory"],
        title: options?.title || "Choose download folder",
        defaultPath: options?.defaultPath || undefined,
      });
      return chosenPath(result);
    },
    // Used by the settings page to let the user point at the external
    // player's or Syncplay's program when the backend's lookup can't
    // find it (a portable folder, an unusual install).
    async pickFile(event, options) {
      const filters = Array.isArray(options?.filters) ? options.filters : undefined;
      const result = await showPicker(electron, event?.sender, {
        properties: ["openFile"],
        title: options?.title || "Choose file",
        defaultPath: options?.defaultPath || undefined,
        filters,
      });
      return chosenPath(result);
    },
  };
}

module.exports = { pickerHandlers, pickerOwner };
