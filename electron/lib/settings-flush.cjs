"use strict";

// The main window's close, held while the renderer sends the settings
// writes it still has: a typed value's write still waiting, a source
// switch press or a player type change held back before the writes, or
// a write still out. Lifted out of main.js so it can be exercised
// without Electron.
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
  let pending = false;
  // The close held while the renderer flushes, until it answers the
  // ask numbered `seq` or the bound passes.
  let held = null;
  let asks = 0;
  // Set only while the close made again runs: Electron emits a
  // window's close inside win.close(), so the flag never outlives it.
  let letThrough = false;
  function release() {
    clearTimer(held.timer);
    held = null;
  }
  function goAhead(seq) {
    if (!held || held.seq !== seq) return;
    const { close } = held;
    release();
    letThrough = true;
    try {
      close();
    } finally {
      letThrough = false;
    }
  }
  return {
    /** What the renderer said: whether it has writes waiting. */
    setPending(flag) {
      pending = flag === true;
    },
    /**
     * A close of the window. `quitting` says a quit has gone ahead
     * (the backend is being stopped: nothing could land, and holding
     * the close would cancel the quit). `ask(seq)` asks the renderer to
     * flush; `close` closes the window again. Returns whether this
     * close was held.
     */
    closing(event, { quitting, ask, close }) {
      if (quitting) {
        if (held) release();
        return false;
      }
      if (letThrough) return false;
      if (held) {
        event.preventDefault();
        return true;
      }
      if (!pending) return false;
      event.preventDefault();
      asks += 1;
      const seq = asks;
      held = { seq, timer: setTimer(() => goAhead(seq), boundMs), close };
      ask(seq);
      return true;
    },
    /** The renderer has flushed for the ask numbered `seq`. */
    flushed(seq) {
      goAhead(seq);
    },
    /** The renderer loads again or is gone: it has no writes waiting,
     *  and a close held for it goes. */
    rendererGone() {
      pending = false;
      if (held) goAhead(held.seq);
    },
  };
}

module.exports = { createSettingsFlush };
