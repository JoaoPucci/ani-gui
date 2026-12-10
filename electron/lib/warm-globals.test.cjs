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
// main thread and keeps sending it evaluations, each of which reads
// `performance` only if it lands inside the window: after undici has
// started loading `perf_hooks` and before `perf_hooks` has finished.
// The main thread waits until the flood has reached it (an evaluation
// has run on it), then makes its first `new Headers()`, and tells the
// worker to stop once that has returned. Without the warm-up, a child
// breaks most of the time; with it, `perf_hooks` is loaded before
// undici is, and no read can pin it part-loaded.
//
// The wait is for that witness, not for a fixed time. The main thread
// once gave the worker 5 ms and went on, and nothing held the worker to
// that: a worker not yet scheduled when the load starts sends nothing
// into its window. Each child also reports how many evaluations ran
// before and during its load, and each test puts every child's report
// in the run's output as a diagnostic, so a run says whether the flood
// was there, passing or not.
//
// Node runs the inspector's messages on the main thread from an
// interrupt that drains their queue and returns only when it finds the
// queue empty. The worker once sent an evaluation about every 20 µs for
// half a second without waiting for answers, and a main thread that
// evaluated more slowly than that, as one can on a busy runner, never
// found the queue empty: the first interrupt it took, in its wait for
// the witness, ran every evaluation sent until the flood stopped, and
// its load then ran with none arriving. On Linux and Windows runners,
// now and then a child reported thousands of evaluations before its
// load and none during it.
//
// Two things now hold that off. The flood runs until the main thread
// says its load has returned, so however long an interrupt holds the
// main thread before its load, evaluations are still coming once the
// load starts. And the worker sends its next evaluation only once the
// previous one has answered, so no more than one is ever waiting: an
// interrupt ends at the first moment the main thread looks at the
// queue before the worker's next evaluation is in it. The first needs
// the second: a flood that ran until the load had returned without
// waiting for answers could hold a slow main thread for good, before
// it ever made the load. Who wins that moment is the scheduler's to
// decide, not this harness's; on an idle machine the main thread wins
// it after one evaluation, and with the child held to one CPU it has
// taken up to a couple of hundred. A hold that never ended would show
// as a child killed at `CHILD_MS`, failing the test, not as a load
// that passed unexercised.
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
 *  for `FLOOD_WAIT_MS` at most, its worker floods until the main thread's
 *  `new Headers()` has returned, and the child then exits. */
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
  // Each evaluation's answer sends the next, until the main thread sets
  // `loaded`. The listener stays (`on`, not `once`): between answers the
  // worker has nothing else pending, and without it the worker would
  // exit after its first few evaluations.
  const worker = `
    const { Session } = require('node:inspector');
    const { parentPort, workerData } = require('node:worker_threads');
    const loaded = new Int32Array(workerData);
    const session = new Session();
    session.connectToMainThread();
    const expression = ${JSON.stringify(read)};
    const next = () => {
      if (Atomics.load(loaded, 0) === 0) session.post('Runtime.evaluate', { expression }, next);
    };
    parentPort.on('message', next);
  `;
  return `
    const warm = ${JSON.stringify(warm)};
    if (warm) require(warm).warmGlobals();
    const { Worker } = require('node:worker_threads');
    const loaded = new Int32Array(new SharedArrayBuffer(4));
    const w = new Worker(${JSON.stringify(worker)}, { eval: true, workerData: loaded.buffer });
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
      const evalsDuring = (globalThis.__evals || 0) - evalsBefore;
      Atomics.store(loaded, 0, 1);
      console.log(JSON.stringify({
        headers,
        readMidLoad: globalThis.__readMidLoad !== undefined,
        performance: typeof globalThis.performance,
        evalsBefore,
        evalsDuring,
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
