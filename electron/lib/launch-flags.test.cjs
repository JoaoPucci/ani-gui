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

test("an error status is logged once, naming the status, and is no flags", async () => {
  const logged = [];
  const got = await waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: answer(503, { origin: "file", flags: {} }),
    logError: (...parts) => logged.push(parts),
  });
  assert.equal(got, null);
  assert.equal(logged.length, 1);
  assert.match(logged[0][0], /^\[main\] .*flags.*\b503\b.*default/);
});

test("an answer of the wrong shape is logged once, and is no flags", async () => {
  const logged = [];
  const got = await waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: answer(200, { origin: "file", flags: { a: 1 } }),
    logError: (...parts) => logged.push(parts),
  });
  assert.equal(got, null);
  assert.equal(logged.length, 1);
  assert.match(logged[0][0], /^\[main\] .*flags.*not a flags answer.*default/);
});

test("a flags answer logs nothing", async () => {
  const logged = [];
  await waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: answer(200, { origin: "file", flags: { a: true } }),
    logError: (...parts) => logged.push(parts),
  });
  assert.deepEqual(logged, []);
});

test("a request cut off at the bound is logged once, naming the bound, and not again as a failure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const logged = [];
  let cutOff = false;
  const pending = waitForLaunchFlags("http://127.0.0.1:9", {
    timeoutMs: 1234,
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
  t.mock.timers.tick(1234);
  assert.equal(await pending, null);
  // The abort rejects the request at once, so its catch has run by now.
  assert.equal(cutOff, true);
  assert.equal(logged.length, 1);
  assert.match(logged[0][0], /^\[main\] .*flags.*\b1234 ms\b.*default/);
  assert.equal(logged[0].length, 1, "no error: nothing failed but the wait");
});

test("an answer that comes after the give-up is not logged again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const logged = [];
  let late;
  const pending = waitForLaunchFlags("http://127.0.0.1:9", {
    // A request that ignores its signal and answers late, with an error.
    fetch: () =>
      new Promise((resolve) => {
        late = () => resolve(answer(500, null)());
      }),
    logError: (...parts) => logged.push(parts),
  });
  t.mock.timers.tick(FLAGS_WAIT_MS);
  assert.equal(await pending, null);
  late();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(logged.length, 1, JSON.stringify(logged));
  // The give-up's reason, said when the window opened; not the late
  // answer's, which came after it.
  assert.match(logged[0][0], /no answer within/);
});

test("a logger that throws costs neither the bound nor the answer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const throwing = () => {
    throw new Error("the log could not be written");
  };
  // Every way to defaults, its line refused.
  for (const fetch of [
    answer(503, null),
    answer(200, { origin: "file", flags: { a: 1 } }),
    async () => {
      throw new Error("connection refused");
    },
  ]) {
    assert.equal(await waitForLaunchFlags("http://127.0.0.1:9", { fetch, logError: throwing }), null);
  }
  // The give-up: still answers at the bound, and still cuts the
  // request off.
  let signal = null;
  const pending = waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: (_url, init) => {
      signal = init.signal;
      return new Promise(() => {});
    },
    logError: throwing,
  });
  t.mock.timers.tick(FLAGS_WAIT_MS);
  assert.equal(await pending, null);
  assert.equal(signal.aborted, true);
});

test("an error status's body is released, not left holding the connection", async () => {
  let cancelled = false;
  const got = await waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: async () => ({
      ok: false,
      status: 503,
      body: {
        cancel: async () => {
          cancelled = true;
        },
      },
    }),
    logError: () => {},
  });
  assert.equal(got, null);
  assert.equal(cancelled, true);
});

test("a body whose cancel fails is left, and nothing goes unhandled", async (t) => {
  // An errored stream rejects its cancel (a connection reset after the
  // headers); a body in an odd state may throw outright.
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.removeListener("unhandledRejection", onUnhandled));
  for (const cancel of [
    () => Promise.reject(new Error("reset")),
    () => {
      throw new TypeError("Invalid state");
    },
  ]) {
    const logged = [];
    const got = await waitForLaunchFlags("http://127.0.0.1:9", {
      fetch: async () => ({ ok: false, status: 502, body: { cancel } }),
      logError: (...parts) => logged.push(parts),
    });
    assert.equal(got, null);
    // Still the status's reason: the failed cancel is not taken for a
    // failed request.
    assert.deepEqual(logged, [
      ["[main] the launch's flags: the backend answered 502; the window opens with every flag at its default"],
    ]);
  }
  // Unhandled rejections are reported after the microtask queue drains.
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unhandled, []);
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
  const logged = [];
  const pending = waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: (_url, init) => {
      signal = init.signal;
      return new Promise(() => {});
    },
    logError: (...parts) => logged.push(parts),
  });
  t.mock.timers.tick(FLAGS_WAIT_MS - 1);
  await Promise.resolve();
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(await pending, null);
  assert.equal(signal.aborted, true);
  assert.deepEqual(
    logged.map(([line]) => line),
    [`[main] the launch's flags: no answer within ${FLAGS_WAIT_MS} ms; the window opens with every flag at its default`],
  );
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
