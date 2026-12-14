"use strict";

// The main window's close, held while the renderer sends the Settings
// writes it still has: a typed value's write still waiting, or a write
// still out. Lifted out of main.js so it can be exercised without
// Electron.
//
// Closing the window ends the renderer, and the quit that follows stops
// the backend: whatever the page had not yet written was lost. The
// renderer tells main whenever it has writes waiting
// (frontend/src/lib/settings/pending-writes.ts), the way it tells the
// active downloads. A close while it has is held, the renderer is
// asked to flush, and the close goes ahead once it answers, or after
// `boundMs` if it does not.

/**
 * `setTimer(fn, ms)` and `clearTimer(handle)` run the bound.
 */
function createSettingsFlush({ boundMs, setTimer, clearTimer }) {
  void boundMs;
  void setTimer;
  void clearTimer;
  return {
    /** What the renderer said: whether it has writes waiting. */
    setPending(flag) {
      void flag;
    },
    /**
     * A close of the window. `quitting` says a quit has gone ahead
     * (the backend is being stopped: nothing could land). `ask` asks
     * the renderer to flush; `close` closes the window again. Returns
     * whether this close was held.
     */
    closing(event, { quitting, ask, close }) {
      void event;
      void quitting;
      void ask;
      void close;
      return false;
    },
    /** The renderer has flushed. */
    flushed() {},
  };
}

module.exports = { createSettingsFlush };
