// The warm-up electron/main.js makes before anything else
// (lib/warm-globals.cjs), run against the race it exists for.
//
// Node's global `performance` is a lazy getter that keeps the module
// it got on its first read. A read of it that lands while `perf_hooks`
// is still loading gets that module's unfinished exports, which never
// gain a `performance`, so the global stays undefined for the life of
// the process. Fetch's own first load (undici, behind `fetch`, `Headers`,
// `Request`, `Response`) is what loads `perf_hooks` in the main
// process, and an inspector client can make that read in the middle of
// it: inspector messages run from an interrupt, which V8 takes at
// function entries and loop back-edges. Playwright's driver reads it in
// the utility script it installs with its first evaluation through its
// handle API, which the end-to-end suite makes as it looks at the
// splash, and in CI a launch then failed with "ERR_UNEXPECTED (-9)
// loading 'app://localhost/'": undici's load throws on
// `performance.markResourceTiming`, and so does every `new Headers`
// after it, which Electron's protocol handler makes for every request.
//
// Each child here is the repository's Electron binary run as Node
// (`ELECTRON_RUN_AS_NODE`), so it carries the Node that the app's main
// process runs on. A worker in it holds an inspector session to the
// main thread and floods it with evaluations, each of which reads
// `performance` only if it lands inside the window: after undici has
// started loading `perf_hooks` and before `perf_hooks` has finished.
// The main thread waits until the flood has reached it (an evaluation
// has run on it), then makes its first `new Headers()`. Without the
// warm-up, a child breaks most of the time; with it, `perf_hooks` is
// loaded before undici is, and no read can pin it part-loaded.
//
// The wait is for that witness, not for a fixed time. The main thread
// once gave the worker 5 ms and went on, and nothing held the worker to
// that: a worker not yet scheduled when the load starts sends nothing
// into its window. On a Windows runner every child of one run reported
// no read in the window, and the control failed; whether a late flood
// is what happened there is not known. Each child now also reports how
// many evaluations ran before and during its load, and each test puts
// every child's report in the run's output as a diagnostic, so a run
// says whether the flood was there, passing or not.
//
// The second test is the harness's own control. A Node that fixed its
// getter, or renamed the modules the gate looks for, would leave the
// first test passing without having exercised anything; the control
// fails then, saying so.

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const path = require("node:path");

/** The repository's Electron binary: the `electron` package, required
 *  from Node, is the path to it. */
const ELECTRON = require("electron");

const WARM_MODULE = path.join(__dirname, "warm-globals.cjs");

/** Children per test. Without the warm-up, every child broke in every
 *  run measured on a desktop machine; at least one of ten is all the
 *  control asks. */
const CHILDREN = 10;

/** The longest one child may take: its main thread waits for the flood
 *  for `FLOOD_WAIT_MS` at most, its worker floods for half a second at
 *  most, and the child exits once its `new Headers()` has run. */
const CHILD_MS = 20_000;

/** The longest the main thread waits for the flood's first evaluation
 *  before making its load anyway; the child then reports none. */
const FLOOD_WAIT_MS = 5_000;

/**
 * One child's program, run with `-e`. `warm` is the warm-up module's
 * path, or null for none. Prints one JSON line: what `new Headers()`
 * did, whether an evaluation read `performance` inside the window, what
 * `performance` was afterwards, how many evaluations had run before the
 * load and how many ran during it.
 */
function raceProgram(warm) {
  const read = `(() => {
    globalThis.__evals = (globalThis.__evals || 0) + 1;
    const L = process.moduleLoadList;
    if (!globalThis.__readMidLoad
        && L.includes('NativeModule internal/perf/resource_timing')
        && !L.includes('NativeModule perf_hooks')) {
      globalThis.__readMidLoad = typeof globalThis.performance;
    }
  })()`;
  const worker = `
    const { Session } = require('node:inspector');
    const { parentPort } = require('node:worker_threads');
    const session = new Session();
    session.connectToMainThread();
    parentPort.once('message', () => {
      const end = Date.now() + 500;
      while (Date.now() < end) {
        session.post('Runtime.evaluate', { expression: ${JSON.stringify(read)} }, () => {});
        const t = process.hrtime.bigint();
        while (process.hrtime.bigint() - t < 20000n) {}
      }
    });
  `;
  return `
    const warm = ${JSON.stringify(warm)};
    if (warm) require(warm).warmGlobals();
    const { Worker } = require('node:worker_threads');
    const w = new Worker(${JSON.stringify(worker)}, { eval: true });
    w.once('online', () => {
      w.postMessage('go');
      const t = Date.now();
      while (globalThis.__evals === undefined && Date.now() - t < ${FLOOD_WAIT_MS}) {}
      const evalsBefore = globalThis.__evals || 0;
      let headers;
      try {
        new Headers();
        headers = 'ok';
      } catch (e) {
        headers = 'threw: ' + e.message;
      }
      console.log(JSON.stringify({
        headers,
        readMidLoad: globalThis.__readMidLoad !== undefined,
        performance: typeof globalThis.performance,
        evalsBefore,
        evalsDuring: (globalThis.__evals || 0) - evalsBefore,
      }));
      process.exit(0);
    });
  `;
}

/** Runs one child; resolves to its JSON line, parsed. */
function runChild(warm) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  // Nothing may load or read anything ahead of the program.
  delete env.NODE_OPTIONS;
  return new Promise((resolve, reject) => {
    execFile(
      ELECTRON,
      ["-e", raceProgram(warm)],
      { env, timeout: CHILD_MS, killSignal: "SIGKILL" },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`the child failed: ${err.message}\n${stderr}`));
          return;
        }
        try {
          resolve(JSON.parse(stdout.trim().split("\n").pop()));
        } catch {
          reject(new Error(`the child printed no answer:\n${stdout}\n${stderr}`));
        }
      },
    );
  });
}

/** Runs `CHILDREN` children one after another. Other test files may run
 *  beside them (`node --test` runs files concurrently); the race does
 *  not need the machine to itself. */
async function runChildren(warm) {
  const results = [];
  for (let i = 0; i < CHILDREN; i++) results.push(await runChild(warm));
  return results;
}

test("with the warm-up first, an inspector read during fetch's first load breaks nothing", { timeout: CHILDREN * CHILD_MS }, async (t) => {
  const results = await runChildren(WARM_MODULE);
  t.diagnostic(`children: ${JSON.stringify(results)}`);
  // A child whose load no evaluation reached exercised nothing: its
  // `performance` is intact whether or not the warm-up works.
  const unexercised = results.filter((r) => !(r.evalsDuring > 0));
  assert.deepEqual(unexercised, [], `${unexercised.length} of ${CHILDREN} children made their load with no evaluation arriving`);
  const broken = results.filter((r) => r.headers !== "ok" || r.performance !== "object");
  assert.deepEqual(
    broken,
    [],
    `${broken.length} of ${CHILDREN} children lost \`performance\` with the warm-up made first`,
  );
});

test("without the warm-up, the same harness reaches the race and breaks fetch's globals", { timeout: CHILDREN * CHILD_MS }, async (t) => {
  const results = await runChildren(null);
  t.diagnostic(`children: ${JSON.stringify(results)}`);
  const broken = results.filter(
    (r) => r.readMidLoad && r.headers.startsWith("threw") && r.performance === "undefined",
  );
  assert.ok(
    broken.length > 0,
    `none of ${CHILDREN} children broke without the warm-up: either this Electron's Node no longer ` +
      "pins `performance` on a read made while perf_hooks loads (the warm-up may then be unneeded), " +
      `or the harness no longer lands its read inside that window. Results: ${JSON.stringify(results)}`,
  );
});
