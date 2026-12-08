const test = require("node:test");
const assert = require("node:assert/strict");

const {
  FLAGS_WAIT_MS,
  bootedWith,
  isFlagsAnswer,
  launchFlagsOf,
  waitForLaunchFlags,
} = require("./launch-flags.cjs");
const { windowArguments } = require("./window-args.cjs");
const { windowKeeper } = require("./single-instance.cjs");

const answer = (status, body) => async () => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => {
    if (body instanceof Error) throw body;
    return body;
  },
});

test("the wait outlasts the backend's own limit on deciding", () => {
  // backend/src/flags/store.rs: SETTLE_LIMIT is three seconds.
  assert.equal(FLAGS_WAIT_MS, 4000);
  assert.ok(FLAGS_WAIT_MS > 3000);
});

test("the request carries the launch's secret, which the backend answers only with", async () => {
  let headers = null;
  await waitForLaunchFlags("http://127.0.0.1:9", {
    secret: "c0ffee",
    fetch: async (_url, init) => {
      headers = init.headers;
      return answer(200, { origin: "file", flags: {} })();
    },
  });
  assert.deepEqual(headers, { "x-ani-gui-internal-secret": "c0ffee" });
});

test("the backend's answer is the launch's flags", async () => {
  let asked = null;
  const body = { origin: "file", flags: { a: false, b: true } };
  const got = await waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: async (url, init) => {
      asked = url;
      assert.ok(init && init.signal, "the request can be cut off");
      return answer(200, body)();
    },
  });
  assert.equal(asked, "http://127.0.0.1:9/api/flags");
  assert.deepEqual(got, body);
});

test("an error status, a body that is not JSON, or a failed request is no flags", async () => {
  for (const fetch of [
    answer(500, { origin: "file", flags: {} }),
    answer(200, new Error("not json")),
    async () => {
      throw new Error("connection refused");
    },
  ]) {
    assert.equal(await waitForLaunchFlags("http://127.0.0.1:9", { fetch, logError: () => {} }), null);
  }
});

test("a request that throws, or an answer that cannot be read, is logged with its error, and is no flags", async () => {
  // The flags fetch is the main process's first fetch, so a fetch that
  // cannot load at all fails here first; the window opens without
  // flags either way, and the log is what says why.
  const failure = new TypeError("Cannot read properties of undefined (reading 'markResourceTiming')");
  for (const fetch of [
    async () => {
      throw failure;
    },
    answer(200, failure),
  ]) {
    const logged = [];
    const got = await waitForLaunchFlags("http://127.0.0.1:9", {
      fetch,
      logError: (...parts) => logged.push(parts),
    });
    assert.equal(got, null);
    assert.equal(logged.length, 1);
    const [line, err] = logged[0];
    assert.match(line, /^\[main\] .*flags/);
    assert.equal(err, failure, "the error itself, with its stack");
  }
});

test("a request cut off at the bound is not logged as a failure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const logged = [];
  let cutOff = false;
  const pending = waitForLaunchFlags("http://127.0.0.1:9", {
    // As a real fetch does: rejects once its signal aborts.
    fetch: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          cutOff = true;
          reject(new DOMException("This operation was aborted", "AbortError"));
        });
      }),
    logError: (...parts) => logged.push(parts),
  });
  t.mock.timers.tick(FLAGS_WAIT_MS);
  assert.equal(await pending, null);
  // The abort rejects the request at once, so its catch has run by now.
  assert.equal(cutOff, true);
  assert.deepEqual(logged, []);
});

test("an answer of the wrong shape is no flags", () => {
  for (const body of [
    null,
    [],
    "flags",
    { flags: {} },
    { origin: "file" },
    { origin: 1, flags: {} },
    { origin: "file", flags: [] },
    { origin: "file", flags: null },
    { origin: "file", flags: { a: 1 } },
    { origin: "file", flags: { a: null } },
    { origin: "file", flags: { a: { b: true } } },
    // Flags are on/off only: a value naming a behaviour is no answer.
    { origin: "file", flags: { a: "old" } },
    { origin: "cache", flags: { a: true, b: "x" } },
  ]) {
    assert.equal(isFlagsAnswer(body), false, JSON.stringify(body));
  }
  assert.equal(isFlagsAnswer({ origin: "test", flags: {} }), true);
  assert.equal(isFlagsAnswer({ origin: "cache", flags: { a: true, b: false } }), true);
});

test("a backend that never answers is given up on at the bound, and the request cut off", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal = null;
  const pending = waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: (_url, init) => {
      signal = init.signal;
      return new Promise(() => {});
    },
  });
  t.mock.timers.tick(FLAGS_WAIT_MS - 1);
  await Promise.resolve();
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(await pending, null);
  assert.equal(signal.aborted, true);
});

test("a window reopened later in the session gets the same flags as the boot's", () => {
  const backend = {
    apiBase: "http://127.0.0.1:1",
    internalSecret: "s",
    lanes: { image: "http://127.0.0.1:2" },
  };
  const flags = { origin: "cache", flags: { a: false, b: true } };
  const opened = [];
  const keeper = windowKeeper({
    createWindow: async (against) => opened.push(against),
    quitting: () => false,
    logError: () => {},
    discard: () => {},
  });
  // The boot's window, opened with the flags, then closed (macOS keeps
  // the app running); a later launch reopens one.
  const first = windowArguments(backend, null, flags);
  keeper.booted(bootedWith(backend, flags));
  assert.equal(keeper.summon(), "reopened");
  const again = opened[0];
  const second = windowArguments(again, null, launchFlagsOf(again));
  assert.deepEqual(second, first);
});

test("a window opened without flags reopens without them", () => {
  const backend = { apiBase: "http://127.0.0.1:1" };
  assert.equal(launchFlagsOf(bootedWith(backend, null)), null);
  assert.equal(launchFlagsOf(backend), null);
});
