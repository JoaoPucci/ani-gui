// The window and the backend agree on the launch's flags, from the
// boot through to what the renderer reads.
//
// The backend decides the flags once per launch and never changes them
// (backend/src/flags/store.rs). The renderer reads them off
// `window.aniGui.flags`, which the preload takes from the flags the
// main process opened the window with. A window opened on the defaults
// while the backend had decided `video_sources` on ran the whole
// session in the other mode: the show page selected Uncensored while a
// play naming no version played Standard, held episodes took the
// switch-off wording, and the no-dub fallback was not offered. This
// runs the boot with a backend whose first answer for its flags is lost
// in each way it can be, builds the window's arguments as main.js does,
// and runs the preload over them, as Electron would.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { bootApp } = require("./startup.cjs");
const { waitForLaunchFlags } = require("./launch-flags.cjs");
const { windowArguments } = require("./window-args.cjs");

const preload = fs.readFileSync(path.join(__dirname, "..", "preload.js"), "utf-8");

/** What the preload exposes as `window.aniGui` for a window opened
 *  with `args`. */
function bridgeFor(args) {
  const exposed = {};
  const electron = {
    contextBridge: {
      exposeInMainWorld: (name, value) => {
        exposed[name] = value;
      },
    },
    ipcRenderer: { invoke() {}, send() {}, sendSync() {}, on() {}, removeListener() {} },
  };
  vm.runInNewContext(preload, {
    require: () => electron,
    process: { argv: ["electron", ...args], platform: "linux" },
    console: { error() {} },
  });
  return exposed.aniGui;
}

const ok = (body) => ({ ok: true, status: 200, json: async () => body });

/** Every way the main process's ask for the flags can come back
 *  without them, but the backend's running answer. */
const lost = {
  "an error status": async () => ({ ok: false, status: 503, json: async () => null }),
  "an answer that cannot be read": async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError("Unexpected end of JSON input");
    },
  }),
  "an answer that is not a flags answer": async () => ok({ origin: "file", flags: { video_sources: 1 } }),
  "a request that fails": async () => {
    throw new TypeError("fetch failed");
  },
};

/** The window's bridge after a boot whose backend decided
 *  `video_sources` as `on`, and whose first answer was `firstAsk`. */
async function bootedBridge(on, firstAsk) {
  const decided = { origin: "file", flags: { video_sources: on } };
  let asks = 0;
  let bridge = null;
  await bootApp({
    spawnBackend: async () => ({ apiBase: "http://127.0.0.1:1", internalSecret: "s" }),
    fetchFlags: (backend) =>
      waitForLaunchFlags(backend.apiBase, {
        fetch: (url, init) => (++asks === 1 ? firstAsk(url, init) : Promise.resolve(ok(decided))),
        secret: backend.internalSecret,
        retryMs: 0,
        logError: () => {},
        log: () => {},
      }),
    createWindow: async (backend, flags) => {
      bridge = bridgeFor(windowArguments(backend, null, flags));
    },
    stopBackend: () => {},
    exit: (code) => assert.fail(`the boot exited with ${code}`),
    logError: () => {},
  });
  return bridge;
}

for (const on of [true, false]) {
  const state = on ? "on" : "off";
  for (const [how, firstAsk] of Object.entries(lost)) {
    test(`a first ask lost to ${how}: the window reads video_sources ${state}, as the backend decided`, async () => {
      const bridge = await bootedBridge(on, firstAsk);
      assert.ok(bridge, "the window opened");
      assert.equal(bridge.flags.video_sources, on);
      assert.equal(bridge.flagsOrigin, "file", "opened with the backend's answer, not without flags");
    });
  }

  test(`a first answer: the window reads video_sources ${state}, as the backend decided`, async () => {
    const bridge = await bootedBridge(on, async () => ok({ origin: "file", flags: { video_sources: on } }));
    assert.equal(bridge.flags.video_sources, on);
    assert.equal(bridge.flagsOrigin, "file");
  });
}
