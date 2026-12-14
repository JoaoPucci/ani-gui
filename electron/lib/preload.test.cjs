// The preload: what it puts on `window.aniGui` from the flags main.js
// opened the window with. It runs sandboxed, where `require` reaches
// only Electron's own modules, so it parses those flags itself rather
// than through a module in lib/; this runs the file as Electron would,
// with a stand-in for the bridge, and reads back what it exposed.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "preload.js"), "utf-8");

function exposedWith(
  argv,
  { sendSync = () => undefined, send = () => {}, on = () => {}, error = () => {} } = {},
) {
  const exposed = {};
  const electron = {
    contextBridge: {
      exposeInMainWorld: (name, value) => {
        exposed[name] = value;
      },
    },
    ipcRenderer: { invoke() {}, send, sendSync, on, removeListener() {} },
  };
  vm.runInNewContext(source, {
    require: (id) => {
      assert.equal(id, "electron", "a sandboxed preload can require only Electron");
      return electron;
    },
    process: { argv, platform: "linux" },
    console: { error },
  });
  return exposed.aniGui;
}

test("the API's origin comes off its flag", () => {
  const bridge = exposedWith(["electron", "--ani-gui-api-base=http://127.0.0.1:1"]);
  assert.equal(bridge.apiBase, "http://127.0.0.1:1");
});

// The secret is not on the renderer's command line, where other local
// programs can read it: the preload asks the main process for it, which
// answers only the app's own page (lib/secret-handoff.cjs).
test("the secret comes from the main process, asked once, synchronously, before the page runs", () => {
  const asked = [];
  const bridge = exposedWith(["electron", "--ani-gui-api-base=http://127.0.0.1:1"], {
    sendSync: (channel) => {
      asked.push(channel);
      return "c0ffee";
    },
  });
  assert.deepEqual(asked, ["ani-gui:internal-secret"]);
  assert.equal(bridge.internalSecret, "c0ffee");
});

test("a secret flag on the command line is not read", () => {
  const bridge = exposedWith([
    "electron",
    "--ani-gui-api-base=http://127.0.0.1:1",
    "--ani-gui-internal-secret=s",
  ]);
  assert.equal(bridge.internalSecret, null);
});

test("a page the main process refuses, or an answer that is not a secret, leaves none", () => {
  for (const answer of [null, undefined, "", 42, { secret: "s" }]) {
    const bridge = exposedWith(["electron"], { sendSync: () => answer });
    assert.equal(bridge.internalSecret, null, JSON.stringify(answer));
  }
  const bridge = exposedWith(["electron"], {
    sendSync: () => {
      throw new Error("no handler");
    },
  });
  assert.equal(bridge.internalSecret, null);
});

test("every lane flag becomes a lane by name", () => {
  const bridge = exposedWith([
    "electron",
    "--ani-gui-api-base=http://127.0.0.1:1",
    "--ani-gui-lane-probe=http://127.0.0.1:3",
    "--ani-gui-lane-image=http://127.0.0.1:4",
  ]);
  assert.deepEqual({ ...bridge.lanes }, { probe: "http://127.0.0.1:3", image: "http://127.0.0.1:4" });
});

test("a window opened with no lanes has none, and the renderer falls back to the API's origin", () => {
  const bridge = exposedWith(["electron", "--ani-gui-api-base=http://127.0.0.1:1"]);
  assert.equal(typeof bridge.lanes, "object");
  assert.deepEqual(Object.keys(bridge.lanes), []);
});

const flagsArg = (flags) => `--ani-gui-flags=${encodeURIComponent(JSON.stringify(flags))}`;

test("the launch's flags come off their flag, frozen, with their origin", () => {
  const bridge = exposedWith([
    "electron",
    "--ani-gui-api-base=http://127.0.0.1:1",
    flagsArg({ a: false, b: true }),
    "--ani-gui-flags-origin=cache",
  ]);
  assert.deepEqual({ ...bridge.flags }, { a: false, b: true });
  assert.ok(Object.isFrozen(bridge.flags));
  assert.equal(bridge.flagsOrigin, "cache");
});

test("a window opened without flags has none, and every flag takes its default", () => {
  const bridge = exposedWith(["electron", "--ani-gui-api-base=http://127.0.0.1:1"]);
  assert.deepEqual({ ...bridge.flags }, {});
  assert.ok(Object.isFrozen(bridge.flags));
  assert.equal(bridge.flagsOrigin, null);
});

test("a flags flag that is not a flat object of booleans and strings counts as none", () => {
  for (const arg of [
    "--ani-gui-flags=%7B",
    "--ani-gui-flags=not-json",
    flagsArg([true]),
    flagsArg({ a: 1 }),
    flagsArg({ a: { b: true } }),
    flagsArg(null),
  ]) {
    const bridge = exposedWith(["electron", "--ani-gui-api-base=http://127.0.0.1:1", arg]);
    assert.deepEqual({ ...bridge.flags }, {}, arg);
  }
});

test("the renderer can say its first page has rendered, once, on the app-ready channel", () => {
  const sent = [];
  const exposed = {};
  const electron = {
    contextBridge: { exposeInMainWorld: (name, value) => (exposed[name] = value) },
    ipcRenderer: {
      invoke() {},
      send: (channel) => sent.push(channel),
      sendSync() {},
      on() {},
      removeListener() {},
    },
  };
  vm.runInNewContext(source, {
    require: () => electron,
    process: { argv: ["electron", "--ani-gui-api-base=http://127.0.0.1:1"], platform: "linux" },
    console: { error() {} },
  });
  exposed.aniGui.appReady();
  exposed.aniGui.appReady();
  assert.deepEqual(sent, ["ani-gui:app-ready"]);
});

test("reading a saved sign-in is asynchronous: a keyring that waits holds no renderer thread", () => {
  const calls = [];
  const exposed = {};
  const electron = {
    contextBridge: { exposeInMainWorld: (name, value) => (exposed[name] = value) },
    ipcRenderer: {
      invoke: (channel, ...args) => {
        calls.push(["invoke", channel, ...args]);
        return new Promise(() => {});
      },
      send() {},
      sendSync: (channel) => {
        calls.push(["sendSync", channel]);
        return { ok: false, kind: "not_found" };
      },
      on() {},
      removeListener() {},
    },
  };
  vm.runInNewContext(source, {
    require: () => electron,
    process: { argv: ["electron"], platform: "linux" },
    console: { error() {} },
  });
  // What loading the preload asked (the launch's secret) is not the
  // sign-in read.
  calls.length = 0;
  const result = exposed.aniGui.account.getToken("anilist");
  assert.equal(typeof result.then, "function");
  assert.deepEqual(calls, [["invoke", "ani-gui:account:get-token", "anilist"]]);
});

test("the renderer can say its first page has mounted, once, on the app-mounted channel", () => {
  // Sent before any frame: the main process wakes a window whose frames
  // do not come (lib/app-window.cjs frameWake).
  const sent = [];
  const exposed = {};
  const electron = {
    contextBridge: { exposeInMainWorld: (name, value) => (exposed[name] = value) },
    ipcRenderer: {
      invoke() {},
      send: (channel) => sent.push(channel),
      sendSync() {},
      on() {},
      removeListener() {},
    },
  };
  vm.runInNewContext(source, {
    require: () => electron,
    process: { argv: ["electron", "--ani-gui-api-base=http://127.0.0.1:1"], platform: "linux" },
    console: { error() {} },
  });
  exposed.aniGui.appMounted();
  exposed.aniGui.appMounted();
  assert.deepEqual(sent, ["ani-gui:app-mounted"]);
});

// Main holds the window's close while the renderer flushes its
// Settings writes, and lets it go on the answer to that ask alone
// (lib/settings-flush.cjs): the answer carries the ask's number, and
// comes whether the flush worked or not.
test("the Settings flush answers main with its ask's number, and settles, whether it worked or not", async () => {
  const listeners = {};
  const sent = [];
  const bridge = exposedWith(["electron"], {
    on: (channel, listener) => {
      listeners[channel] = listener;
    },
    send: (...message) => sent.push(message),
  });
  let fails = false;
  bridge.settings.onFlush(async () => {
    if (fails) throw new Error("the page could not flush");
  });
  await listeners["ani-gui:settings:flush"]({}, 7);
  fails = true;
  await listeners["ani-gui:settings:flush"]({}, 8);
  assert.deepEqual(sent, [
    ["ani-gui:settings:flushed", 7],
    ["ani-gui:settings:flushed", 8],
  ]);
});

test("whether Settings writes wait is told to main as a boolean", () => {
  const sent = [];
  const bridge = exposedWith(["electron"], { send: (...message) => sent.push(message) });
  bridge.settings.pending(true);
  bridge.settings.pending("yes");
  bridge.settings.pending(false);
  assert.deepEqual(sent, [
    ["ani-gui:settings:pending", true],
    ["ani-gui:settings:pending", false],
    ["ani-gui:settings:pending", false],
  ]);
});

test("a Settings flush that failed is logged, not swallowed", async () => {
  const listeners = {};
  const logged = [];
  const bridge = exposedWith(["electron"], {
    on: (channel, listener) => {
      listeners[channel] = listener;
    },
    error: (...line) => logged.push(line),
  });
  const failure = new Error("the page could not flush");
  bridge.settings.onFlush(async () => {
    throw failure;
  });
  const before = logged.length;
  await listeners["ani-gui:settings:flush"]({}, 1);
  // The preload logs a line as it loads, because this stand-in passes
  // no API-base flag. That line is not the flush's: the flush adds one,
  // ending with the failure.
  assert.equal(logged.length, before + 1);
  assert.equal(logged.at(-1).at(-1), failure);
});
