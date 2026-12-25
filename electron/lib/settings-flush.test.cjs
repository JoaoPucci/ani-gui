// The main window's close waits for the Settings writes the renderer
// still has, no longer than its bound, and never holds a quit that has
// already stopped the backend.

const test = require("node:test");
const assert = require("node:assert/strict");

const { createSettingsFlush } = require("./settings-flush.cjs");

/** A flush over a timer the test fires, and a close event that
 *  records whether it was prevented. */
function setup() {
  const timers = [];
  const flush = createSettingsFlush({
    boundMs: 3000,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => {
      t.cleared = true;
    },
  });
  const seen = { asked: 0, closed: 0, last: undefined, reclosed: [] };
  // `close` closes the window again the way Electron's win.close()
  // does: the window's close event runs inside it, and what it decided
  // is recorded.
  const close = (quitting = false) => {
    const event = {
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
    };
    const held = flush.closing(event, {
      quitting,
      ask: (n) => {
        seen.asked += 1;
        seen.last = n;
      },
      close: () => {
        seen.closed += 1;
        seen.reclosed.push(close(quitting));
      },
    });
    assert.equal(held, event.prevented);
    return held;
  };
  return { flush, timers, seen, close };
}

test("a close with no writes waiting goes ahead", () => {
  const { close, seen } = setup();
  assert.equal(close(), false);
  assert.deepEqual([seen.asked, seen.closed], [0, 0]);
});

test("a close with writes waiting is held until the renderer has flushed, then goes ahead", () => {
  const { flush, close, seen, timers } = setup();
  flush.setPending(true);
  assert.equal(close(), true);
  assert.equal(seen.asked, 1);
  assert.equal(seen.closed, 0);
  assert.equal(timers[0].ms, 3000);
  flush.flushed(seen.last);
  assert.equal(seen.closed, 1);
  assert.equal(timers[0].cleared, true);
  // The close it makes again goes through.
  assert.deepEqual(seen.reclosed, [false]);
});

test("a renderer that never answers holds the close no longer than the bound", () => {
  const { flush, close, seen, timers } = setup();
  flush.setPending(true);
  close();
  timers[0].fn();
  assert.equal(seen.closed, 1);
  assert.deepEqual(seen.reclosed, [false]);
  // A late answer closes nothing again.
  flush.flushed(seen.last);
  assert.equal(seen.closed, 1);
});

test("a second close while the renderer flushes is held, and asks nothing more", () => {
  const { flush, close, seen } = setup();
  flush.setPending(true);
  close();
  assert.equal(close(), true);
  assert.equal(seen.asked, 1);
  flush.flushed(seen.last);
  assert.equal(seen.closed, 1);
});

test("a close in a quit that has gone ahead is never held: the backend is already being stopped", () => {
  const { flush, close, seen } = setup();
  flush.setPending(true);
  assert.equal(close(true), false);
  assert.equal(seen.asked, 0);
});

test("writes no longer waiting let the close go ahead", () => {
  const { flush, close } = setup();
  flush.setPending(true);
  flush.setPending(false);
  assert.equal(close(), false);
});

test("an answer with no close held does nothing", () => {
  const { flush, seen } = setup();
  flush.flushed();
  assert.deepEqual([seen.asked, seen.closed], [0, 0]);
});

test("a quit that goes ahead while a close is held lets that close go, and stops waiting", () => {
  const { flush, close, seen, timers } = setup();
  flush.setPending(true);
  assert.equal(close(), true);
  // The session ends: the quit's close of the window must not be held,
  // or the quit is cancelled.
  assert.equal(close(true), false);
  assert.equal(timers[0].cleared, true);
  // Neither the renderer's late answer nor the bound closes it again.
  flush.flushed(seen.last);
  timers[0].fn();
  assert.equal(seen.closed, 0);
});

test("a close made again that something else holds leaves the next close to be held", () => {
  const timers = [];
  const flush = createSettingsFlush({
    boundMs: 3000,
    setTimer: (fn) => {
      const t = { fn, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => {
      t.cleared = true;
    },
  });
  let asked = 0;
  let n;
  const event = () => ({ preventDefault() {} });
  flush.setPending(true);
  // The close made again never reaches the flush (the downloads prompt
  // held it, or the window was gone).
  flush.closing(event(), { quitting: false, ask: (k) => ((asked += 1), (n = k)), close: () => {} });
  flush.flushed(n);
  // The next close, with writes still waiting, is held and asks again.
  const held = flush.closing(event(), { quitting: false, ask: () => (asked += 1), close: () => {} });
  assert.equal(held, true);
  assert.equal(asked, 2);
});

test("an answer to an earlier ask does not let a later held close go", () => {
  const { flush, close, seen, timers } = setup();
  flush.setPending(true);
  close();
  const first = seen.last;
  // The renderer does not answer in time: the close goes.
  timers[0].fn();
  assert.equal(seen.closed, 1);
  assert.deepEqual(seen.reclosed, [false]);
  // A later close is held; the first ask's late answer arrives.
  assert.equal(close(), true);
  flush.flushed(first);
  assert.equal(seen.closed, 1);
  flush.flushed(seen.last);
  assert.equal(seen.closed, 2);
});

test("a renderer that is gone or loads again has no writes waiting, and a held close goes", () => {
  const { flush, close, seen } = setup();
  flush.setPending(true);
  flush.rendererGone();
  assert.equal(close(), false);
  flush.setPending(true);
  assert.equal(close(), true);
  flush.rendererGone();
  assert.equal(seen.closed, 1);
});
