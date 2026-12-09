"use strict";

// The first thing the main process does (electron/main.js, which
// tests/arch/main_warm_up.sh keeps opening with it).
//
// Node makes some of its globals lazy: `performance` is a getter that
// loads `perf_hooks` on its first read and keeps the module it got. A
// read made while `perf_hooks` is itself still loading gets that
// module's unfinished exports, which `perf_hooks` replaces when it
// finishes; the getter keeps the unfinished ones, which never gain a
// `performance`, so the global is undefined for the life of the
// process. Fetch (undici, behind `fetch`, `Headers`, `Request` and
// `Response`) loads `perf_hooks` on its own first load, and an
// inspector client can read `performance` in the middle of it: its
// messages run from an interrupt, which V8 takes at function entries
// and loop back-edges, and a module's load is made of both. Playwright's
// driver reads it in the utility script it installs with its first
// evaluation through its handle API, which the end-to-end suite makes
// as it looks at the splash, and in CI that read evidently landed
// there. undici's load then throws on `performance.markResourceTiming`,
// and so does every later `fetch` or `new Headers` — Electron's
// protocol handler makes one for every request it serves, so the
// launch fails with "ERR_UNEXPECTED (-9) loading 'app://localhost/'".
//
// Read once here, before anything can load fetch, `perf_hooks` loads
// whole through the getter itself, and every later read, fetch's
// included, gets the finished module. A read that interrupts this load
// does no harm: the getter that started it takes the finished module
// once its load returns. Only a load entered some other way — a plain
// `require("node:perf_hooks")`, as undici's is — leaves the getter
// holding the unfinished one. The read costs about a millisecond of
// start-up. A launch that goes on to open the app would load the module
// moments later anyway, at its first fetch. The runs of main.js that
// never fetch — the AppImage's sandbox probe, a second launch handing
// over to the first, the keyring helper the app starts on Linux — now
// load it too, and nothing else changes. lib/warm-globals.test.cjs runs
// the race against it.

/** Loads Node's lazy `performance` global, whole, through its getter,
 *  before anything can load it any other way. */
function warmGlobals() {
  void globalThis.performance;
}

module.exports = { warmGlobals };
