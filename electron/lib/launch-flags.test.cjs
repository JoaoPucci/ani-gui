const test = require("node:test");
const assert = require("node:assert/strict");

const fc = require("fast-check");

const {
  FLAGS_RETRY_MS,
  FLAGS_WAIT_MS,
  askLaunchFlags,
  bootedWith,
  flagsGiveUp,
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
  await askLaunchFlags("http://127.0.0.1:9", {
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
  const got = await askLaunchFlags("http://127.0.0.1:9", {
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
    assert.equal(await askLaunchFlags("http://127.0.0.1:9", { fetch, logError: () => {} }), null);
  }
});

test("a request that throws, or an answer that cannot be read, is logged with its error, and is no flags", async () => {
  // The flags fetch is the main process's first fetch, so a fetch that
  // cannot load at all fails here first; the ask is made again either
  // way, and the log is what says why.
  const failure = new TypeError("Cannot read properties of undefined (reading 'markResourceTiming')");
  for (const fetch of [
    async () => {
      throw failure;
    },
    answer(200, failure),
  ]) {
    const logged = [];
    const got = await askLaunchFlags("http://127.0.0.1:9", {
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
  const got = await askLaunchFlags("http://127.0.0.1:9", {
    fetch: answer(503, { origin: "file", flags: {} }),
    logError: (...parts) => logged.push(parts),
  });
  assert.equal(got, null);
  assert.equal(logged.length, 1);
  assert.match(logged[0][0], /^\[main\] .*flags.*\b503\b.*asking again/);
});

test("an answer of the wrong shape is logged once, and is no flags", async () => {
  const logged = [];
  const got = await askLaunchFlags("http://127.0.0.1:9", {
    fetch: answer(200, { origin: "file", flags: { a: 1 } }),
    logError: (...parts) => logged.push(parts),
  });
  assert.equal(got, null);
  assert.equal(logged.length, 1);
  assert.match(logged[0][0], /^\[main\] .*flags.*not a flags answer.*asking again/);
});

test("a flags answer logs nothing", async () => {
  const logged = [];
  await askLaunchFlags("http://127.0.0.1:9", {
    fetch: answer(200, { origin: "file", flags: { a: true } }),
    logError: (...parts) => logged.push(parts),
  });
  assert.deepEqual(logged, []);
});

test("a request cut off at the bound is logged once, naming the bound, and not again as a failure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const logged = [];
  let cutOff = false;
  const pending = askLaunchFlags("http://127.0.0.1:9", {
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
  assert.match(logged[0][0], /^\[main\] .*flags.*\b1234 ms\b.*asking again/);
  assert.equal(logged[0].length, 1, "no error: nothing failed but the wait");
});

test("an answer that comes after the give-up is not logged again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const logged = [];
  let late;
  const pending = askLaunchFlags("http://127.0.0.1:9", {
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
  // The give-up's reason, said at the give-up; not the late answer's,
  // which came after it.
  assert.match(logged[0][0], /no answer within/);
});

test("a logger that throws costs neither the bound nor the answer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const throwing = () => {
    throw new Error("the log could not be written");
  };
  // Every way an ask ends without flags, its line refused.
  for (const fetch of [
    answer(503, null),
    answer(200, { origin: "file", flags: { a: 1 } }),
    async () => {
      throw new Error("connection refused");
    },
  ]) {
    assert.equal(await askLaunchFlags("http://127.0.0.1:9", { fetch, logError: throwing }), null);
  }
  // The give-up: still answers at the bound, and still cuts the
  // request off.
  let signal = null;
  const pending = askLaunchFlags("http://127.0.0.1:9", {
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
  const got = await askLaunchFlags("http://127.0.0.1:9", {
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
    const got = await askLaunchFlags("http://127.0.0.1:9", {
      fetch: async () => ({ ok: false, status: 502, body: { cancel } }),
      logError: (...parts) => logged.push(parts),
    });
    assert.equal(got, null);
    // Still the status's reason: the failed cancel is not taken for a
    // failed request.
    assert.deepEqual(logged, [
      ["[main] the launch's flags: the backend answered 502; asking again"],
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
  const pending = askLaunchFlags("http://127.0.0.1:9", {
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
    [`[main] the launch's flags: no answer within ${FLAGS_WAIT_MS} ms; asking again`],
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

test("launchFlagsOf gives none for a window opened against no flags", () => {
  const backend = { apiBase: "http://127.0.0.1:1" };
  assert.equal(launchFlagsOf(bootedWith(backend, null)), null);
  assert.equal(launchFlagsOf(backend), null);
});

// The launch's flags, asked until the backend answers. The window opens
// only with the backend's own answer: a window opened on the defaults
// while the backend had decided a flag on disagreed with it for the
// whole session — the show page selecting Uncensored while Standard
// played, with the video sources switched on — and the backend's
// decision cannot be taken back once made (backend/src/flags/store.rs).

/** Every way one ask ends without flags, as a fake `fetch`. */
const failures = {
  status: answer(503, { origin: "file", flags: {} }),
  unreadable: answer(200, new Error("not json")),
  shape: answer(200, { origin: "file", flags: { a: 1 } }),
  thrown: async () => {
    throw new Error("connection refused");
  },
};

/** A fake `fetch` that plays `script` one ask at a time, then answers
 *  `body` for every ask after it; `asked` counts the asks. */
function scripted(script, body) {
  const counter = { asked: 0 };
  counter.fetch = (url, init) => {
    const turn = counter.asked++;
    return turn < script.length ? script[turn](url, init) : answer(200, body)();
  };
  return counter;
}

test("a failed ask is made again, and the backend's answer is the launch's flags, in both states of a flag", async () => {
  for (const on of [true, false]) {
    for (const [kind, failed] of Object.entries(failures)) {
      const body = { origin: "file", flags: { video_sources: on } };
      const backend = scripted([failed], body);
      const got = await waitForLaunchFlags("http://127.0.0.1:9", {
        fetch: backend.fetch,
        retryMs: 0,
        logError: () => {},
        log: () => {},
      });
      assert.deepEqual(got, body, `${kind}, switch ${on ? "on" : "off"}`);
      assert.equal(backend.asked, 2, kind);
    }
  }
});

test("an ask cut off at the bound is made again, after the pause", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const body = { origin: "cache", flags: { video_sources: true } };
  const signals = [];
  let asked = 0;
  const pending = waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: (_url, init) => {
      asked += 1;
      signals.push(init.signal);
      // The first ask hangs; the second answers.
      return asked === 1 ? new Promise(() => {}) : answer(200, body)();
    },
    logError: () => {},
    log: () => {},
  });
  t.mock.timers.tick(FLAGS_WAIT_MS);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(signals[0].aborted, true, "the hung ask is cut off");
  t.mock.timers.tick(FLAGS_RETRY_MS - 1);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(asked, 1, "not asked again before the pause ends");
  t.mock.timers.tick(1);
  assert.deepEqual(await pending, body);
  assert.equal(asked, 2);
});

test("a quit stops the asks, and the wait ends without flags", async () => {
  let quitting = false;
  let asked = 0;
  const got = await waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: async () => {
      asked += 1;
      if (asked === 3) quitting = true;
      throw new Error("connection refused");
    },
    retryMs: 0,
    stopped: () => quitting,
    logError: () => {},
    log: () => {},
  });
  assert.equal(got, null);
  assert.equal(asked, 3);
});

test("a quit asked for before the first ask asks nothing", async () => {
  let asked = 0;
  const got = await waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: async () => {
      asked += 1;
      return answer(200, { origin: "file", flags: {} })();
    },
    stopped: () => true,
    logError: () => {},
    log: () => {},
  });
  assert.equal(got, null);
  assert.equal(asked, 0);
});

test("each reason is logged once however often it recurs, and the answer that ends the failures says which ask it was", async () => {
  const logged = [];
  const said = [];
  const backend = scripted(
    [failures.status, failures.thrown, failures.status, failures.thrown, failures.status],
    { origin: "file", flags: { video_sources: true } },
  );
  await waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: backend.fetch,
    retryMs: 0,
    logError: (line) => logged.push(line),
    log: (line) => said.push(line),
  });
  assert.deepEqual(logged, [
    "[main] the launch's flags: the backend answered 503; asking again",
    "[main] the launch's flags: the request failed, or its answer could not be read; asking again",
  ]);
  assert.deepEqual(said, ["[main] the launch's flags: the backend answered on ask 6"]);
});

test("a first answer logs nothing", async () => {
  const logged = [];
  await waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: answer(200, { origin: "file", flags: { a: true } }),
    logError: (...parts) => logged.push(parts),
    log: (...parts) => logged.push(parts),
  });
  assert.deepEqual(logged, []);
});

test("a logger that throws costs neither the asks nor the answer", async () => {
  const throwing = () => {
    throw new Error("the log could not be written");
  };
  const body = { origin: "file", flags: { video_sources: true } };
  const backend = scripted([failures.status, failures.thrown], body);
  const got = await waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: backend.fetch,
    retryMs: 0,
    logError: throwing,
    log: throwing,
  });
  assert.deepEqual(got, body);
});

test("property: whatever fails before it, the launch's flags are the backend's first answer", async () => {
  const kinds = Object.keys(failures);
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom(...kinds), { maxLength: 8 }),
      fc.dictionary(fc.stringMatching(/^[a-z_]{1,12}$/), fc.boolean()),
      fc.constantFrom("file", "cache", "defaults", "test"),
      async (script, flags, origin) => {
        const body = { origin, flags };
        const backend = scripted(
          script.map((k) => failures[k]),
          body,
        );
        const logged = [];
        const said = [];
        const got = await waitForLaunchFlags("http://127.0.0.1:9", {
          fetch: backend.fetch,
          retryMs: 0,
          logError: (line) => logged.push(line),
          log: (line) => said.push(line),
        });
        assert.deepEqual(got, body);
        assert.equal(backend.asked, script.length + 1);
        // One line per distinct failure: "unreadable" and "thrown" share
        // a reason line but carry different errors, so each is logged.
        assert.equal(logged.length, new Set(script).size);
        assert.equal(said.length, script.length > 0 ? 1 : 0);
      },
    ),
    { numRuns: 200 },
  );
});

test("each failure's error is logged with its reason line, once per distinct error", async () => {
  const logged = [];
  const refused = new Error("connect ECONNREFUSED 127.0.0.1:9");
  const reset = new Error("read ECONNRESET");
  const script = [refused, refused, reset].map((err) => async () => {
    throw err;
  });
  const backend = scripted(script, { origin: "file", flags: {} });
  await waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: backend.fetch,
    retryMs: 0,
    logError: (...parts) => logged.push(parts),
    log: () => {},
  });
  const line = "[main] the launch's flags: the request failed, or its answer could not be read; asking again";
  assert.deepEqual(logged, [
    [line, refused],
    [line, reset],
  ]);
});

// A wait the launch cannot sit out: the boot fails with its dialog
// (lib/startup.cjs) rather than open a window on the defaults.

test("a give-up rejects the wait with its error, and no ask is made after it", async () => {
  const gaveUp = new Error("the backend exited before answering for the launch's flags");
  let giveUp;
  const abort = new Promise((_resolve, reject) => (giveUp = reject));
  let asked = 0;
  const pending = waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: async () => {
      asked += 1;
      if (asked === 2) giveUp(gaveUp);
      // An answer comes on the third ask: after the give-up, it is moot.
      if (asked < 3) throw new Error("connection refused");
      return answer(200, { origin: "file", flags: { video_sources: true } })();
    },
    retryMs: 0,
    abort,
    logError: () => {},
    log: () => {},
  });
  await assert.rejects(pending, gaveUp);
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(asked, 2);
});

test("an answer before a give-up wins, and the later give-up goes unhandled nowhere", async (t) => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.removeListener("unhandledRejection", onUnhandled));
  let giveUp;
  const abort = new Promise((_resolve, reject) => (giveUp = reject));
  const body = { origin: "file", flags: { video_sources: false } };
  const got = await waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: answer(200, body),
    abort,
    logError: () => {},
    log: () => {},
  });
  assert.deepEqual(got, body);
  giveUp(new Error("late"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unhandled, []);
});

/** A promise and the functions that settle it. */
function deferred() {
  const d = {};
  d.promise = new Promise((resolve, reject) => {
    d.resolve = resolve;
    d.reject = reject;
  });
  return d;
}

const settledWithin = async (promise) => {
  let outcome = "pending";
  promise.then(
    () => (outcome = "resolved"),
    (err) => (outcome = err),
  );
  for (let i = 0; i < 10; i++) await Promise.resolve();
  return outcome;
};

test("the give-up: a backend that exits before its answer", async () => {
  const exited = deferred();
  const giveUp = flagsGiveUp({
    standsIn: () => true,
    lost: new Promise(() => {}),
    exited: exited.promise,
    answered: new Promise(() => {}),
  });
  exited.resolve({ code: 101, signal: null });
  const outcome = await settledWithin(giveUp);
  assert.ok(outcome instanceof Error, String(outcome));
  assert.match(outcome.message, /backend exited before answering for the launch's flags \(code=101, signal=null\)/);
});

test("the give-up: no splash standing in bounds the wait", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const giveUp = flagsGiveUp({
    standsIn: () => false,
    lost: new Promise(() => {}),
    exited: new Promise(() => {}),
    answered: new Promise(() => {}),
    graceMs: 1000,
  });
  t.mock.timers.tick(999);
  assert.equal(await settledWithin(giveUp), "pending");
  t.mock.timers.tick(1);
  const outcome = await settledWithin(giveUp);
  assert.ok(outcome instanceof Error, String(outcome));
  assert.match(outcome.message, /no answer for the launch's flags within 1000 ms/);
});

test("the give-up: no splash, but an answer within the bound", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answered = deferred();
  const giveUp = flagsGiveUp({
    standsIn: () => false,
    lost: new Promise(() => {}),
    exited: new Promise(() => {}),
    answered: answered.promise,
    graceMs: 1000,
  });
  answered.resolve();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  t.mock.timers.tick(5000);
  assert.equal(await settledWithin(giveUp), "pending");
});

test("the give-up: a splash that stands in leaves the wait unbounded, until it is lost", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lost = deferred();
  const giveUp = flagsGiveUp({
    standsIn: () => true,
    lost: lost.promise,
    exited: new Promise(() => {}),
    answered: new Promise(() => {}),
    graceMs: 1000,
  });
  t.mock.timers.tick(60_000);
  assert.equal(await settledWithin(giveUp), "pending");
  const loss = new Error("the launch splash's page crashed");
  lost.reject(loss);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  t.mock.timers.tick(999);
  assert.equal(await settledWithin(giveUp), "pending");
  t.mock.timers.tick(1);
  assert.equal(await settledWithin(giveUp), loss);
});

test("failures that differ only by their cause are each logged, as Node's fetch reports them", async () => {
  // Node's fetch rejects every network failure as TypeError("fetch
  // failed"), with what went wrong on `cause`.
  const failed = (code) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });
  const refused = failed("ECONNREFUSED");
  const refusedAgain = failed("ECONNREFUSED");
  const reset = failed("ECONNRESET");
  const script = [refused, refusedAgain, reset].map((err) => async () => {
    throw err;
  });
  const backend = scripted(script, { origin: "file", flags: {} });
  const logged = [];
  await waitForLaunchFlags("http://127.0.0.1:9", {
    fetch: backend.fetch,
    retryMs: 0,
    logError: (...parts) => logged.push(parts),
    log: () => {},
  });
  const line = "[main] the launch's flags: the request failed, or its answer could not be read; asking again";
  assert.deepEqual(logged, [
    [line, refused],
    [line, reset],
  ]);
});
