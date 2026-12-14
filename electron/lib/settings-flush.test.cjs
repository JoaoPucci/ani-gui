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
  const seen = { asked: 0, closed: 0 };
  const close = (quitting = false) => {
    const event = {
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
    };
    const held = flush.closing(event, {
      quitting,
      ask: () => (seen.asked += 1),
      close: () => (seen.closed += 1),
    });
    assert.equal(held, event.prevented);
    return held;
  };
  return { flush, timers, seen, close };
}

test("a close with no writes waiting goes ahead", () => {
  const { close, seen } = setup();
  assert.equal(close(), false);
  assert.deepEqual(seen, { asked: 0, closed: 0 });
});

test("a close with writes waiting is held until the renderer has flushed, then goes ahead", () => {
  const { flush, close, seen, timers } = setup();
  flush.setPending(true);
  assert.equal(close(), true);
  assert.equal(seen.asked, 1);
  assert.equal(seen.closed, 0);
  assert.equal(timers[0].ms, 3000);
  flush.flushed();
  assert.equal(seen.closed, 1);
  assert.equal(timers[0].cleared, true);
  // The close it makes again goes through.
  assert.equal(close(), false);
});

test("a renderer that never answers holds the close no longer than the bound", () => {
  const { flush, close, seen, timers } = setup();
  flush.setPending(true);
  close();
  timers[0].fn();
  assert.equal(seen.closed, 1);
  assert.equal(close(), false);
  // A late answer closes nothing again.
  flush.flushed();
  assert.equal(seen.closed, 1);
});

test("a second close while the renderer flushes is held, and asks nothing more", () => {
  const { flush, close, seen } = setup();
  flush.setPending(true);
  close();
  assert.equal(close(), true);
  assert.equal(seen.asked, 1);
  flush.flushed();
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
  assert.deepEqual(seen, { asked: 0, closed: 0 });
});
