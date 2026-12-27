"use strict";

const { SECRET_HEADER } = require("./secret-handoff.cjs");
const { APP_READY_WAIT_MS, abortWhenLost } = require("./app-window.cjs");

// The launch's remote flags, read from the backend before the app's
// window opens (see backend/src/flags). The backend decides them once,
// within two seconds of starting its refresh, and never changes them in
// the session; `/api/flags` answers once they are decided. The window is
// opened with them (lib/window-args.cjs), so the renderer has its
// flags before its first page renders.
//
// The window opens only with the backend's own answer. The decision
// cannot be taken back once made, so a window opened on the defaults
// while the backend decided a flag on would disagree with it for the
// whole session: with the video sources switched on, the show page
// selected Uncensored while Standard played. An ask that comes back
// without flags is made again until one answers; while it does not, the
// splash stays on its flags step and goes stuck as for any late start,
// offering Restart and Quit (lib/splash-stuck.cjs). Where nothing can
// offer them, or the backend is gone, the wait is given up and the boot
// fails with its dialog (`flagsGiveUp`), never opening the window on
// the defaults.

/** The longest one ask waits for `/api/flags`. The route waits at most
 *  three seconds for the decision before deciding the defaults itself
 *  (backend/src/flags/store.rs); this is the bound on a backend that
 *  does not answer at all, and is longer than the route's own so it
 *  never cuts an answer short. A request it cuts off is asked again. */
const FLAGS_WAIT_MS = 4000;

/** The pause between one ask that came back without flags and the
 *  next, so a backend that refuses the connection is not asked in a
 *  busy loop. */
const FLAGS_RETRY_MS = 500;

/**
 * The launch's flags: `/api/flags` asked of the backend at `apiBase`
 * (`askLaunchFlags`), again after `retryMs` each time an ask comes back
 * without them, until one answers. Resolves to the backend's
 * `{ origin, flags }`, or to `null` only when `stopped()` says the
 * launch is quitting, which is checked before each ask and again after
 * an ask that failed; no window is opened then. Rejects with `abort`'s
 * error when `abort` rejects first (`flagsGiveUp`), and asks nothing
 * after it. Each failure is logged once per distinct reason and error,
 * however often it recurs, and an answer that ends a run of failures is
 * logged through `log` with the ask it came on; a logger that throws
 * loses only its line.
 */
async function waitForLaunchFlags(
  apiBase,
  {
    fetch,
    secret,
    timeoutMs = FLAGS_WAIT_MS,
    retryMs = FLAGS_RETRY_MS,
    stopped = () => false,
    abort = new Promise(() => {}),
    logError = console.error,
    log = console.log,
  },
) {
  let given = false;
  const gaveUp = Promise.resolve(abort).then(
    () => new Promise(() => {}),
    (err) => {
      given = true;
      throw err;
    },
  );
  // Read by the race below; a give-up after the answer goes nowhere.
  gaveUp.catch(() => {});
  const said = new Set();
  const once = (line, ...detail) => {
    // Node's fetch reports every network failure as "fetch failed",
    // with what went wrong on its cause, so the cause is part of it.
    const key = [line, ...detail.map(describe)].join("\n");
    if (said.has(key)) return;
    said.add(key);
    logError(line, ...detail);
  };
  const asking = (async () => {
    for (let ask = 1; ; ask++) {
      if (given || stopped()) return null;
      const answer = await askLaunchFlags(apiBase, { fetch, secret, timeoutMs, logError: once });
      if (given) return null;
      if (answer) {
        if (ask > 1) {
          try {
            log(`[main] the launch's flags: the backend answered on ask ${ask}`);
          } catch {
            // Nowhere left to say it.
          }
        }
        return answer;
      }
      if (stopped()) return null;
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  })();
  return Promise.race([asking, gaveUp]);
}

/**
 * When the wait for the launch's flags is given up: a promise that
 * rejects, with an error naming why, when the launch cannot sit the
 * wait out, and never settles otherwise.
 *
 * - The backend exited (`exited` resolves with `{ code, signal }`)
 *   before `answered` did: there is nobody left to answer.
 * - No splash stands in for the window as the wait starts
 *   (`standsIn()` false: it could not be made): `graceMs` without an
 *   answer, since nothing on screen could end or continue the launch.
 * - The splash stood in and then lost its page (`lost` rejects:
 *   lib/splash.cjs): `graceMs` after the loss without an answer, as the
 *   page step's own wait does (lib/app-window.cjs abortWhenLost).
 *
 * While the splash stands in, the wait has no bound: its stuck state
 * offers Restart and Quit.
 */
function flagsGiveUp({ standsIn, lost, exited, answered, graceMs = APP_READY_WAIT_MS }) {
  let done = false;
  Promise.resolve(answered).then(
    () => (done = true),
    () => {},
  );
  const gone = Promise.resolve(exited).then((how) => {
    if (done) return new Promise(() => {});
    const { code = null, signal = null } = how || {};
    throw new Error(`the backend exited before answering for the launch's flags (code=${code}, signal=${signal})`);
  });
  const ready = Promise.resolve(answered).then(() => true);
  let unwatched;
  if (standsIn()) {
    unwatched = abortWhenLost(lost, ready, { graceMs });
  } else {
    unwatched = new Promise((_resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`no answer for the launch's flags within ${graceMs} ms, and no splash to wait behind`)),
        graceMs,
      );
      ready.then(() => clearTimeout(timer));
    });
  }
  return Promise.race([gone, unwatched]);
}

/**
 * One ask of the backend at `apiBase` for the launch's flags, carrying
 * the launch's `secret` from the handshake, which the backend answers
 * its API only with (backend/src/api/gate.rs). Resolves to
 * `{ origin, flags }`, or `null` when the backend does not answer
 * within `timeoutMs`, answers with an error, or answers with something
 * that is not a flags answer; `waitForLaunchFlags` then asks again.
 * Never rejects. Every way to `null`
 * says why through `logError`, once, before this answers: the error
 * status, an answer that is not a flags answer, a request that threw or
 * an answer that could not be read (with its error), or the give-up at
 * `timeoutMs`. Whatever the request does after the give-up is not
 * logged again, and a `logError` that throws loses only its line. An
 * error status's unread body is cancelled.
 */
async function askLaunchFlags(apiBase, { fetch, secret, timeoutMs = FLAGS_WAIT_MS, logError = console.error }) {
  const controller = new AbortController();
  // The one line that says why this ask came back without flags. The
  // first reason wins: after the give-up, what the request does is moot.
  let said = false;
  // A logger that throws loses the line, never the answer or the bound.
  const without = (reason, ...detail) => {
    if (said) return null;
    said = true;
    try {
      logError(`[main] the launch's flags: ${reason}; asking again`, ...detail);
    } catch {
      // Nowhere left to say it.
    }
    return null;
  };
  let timer;
  const gaveUp = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve(without(`no answer within ${timeoutMs} ms`));
      controller.abort();
    }, timeoutMs);
  });
  const asked = (async () => {
    try {
      const res = await fetch(`${apiBase}/api/flags`, {
        headers: { [SECRET_HEADER]: secret ?? "" },
        signal: controller.signal,
      });
      if (!res.ok) {
        release(res);
        return without(`the backend answered ${res.status}`);
      }
      const body = await res.json();
      return isFlagsAnswer(body) ? body : without("the backend's answer is not a flags answer");
    } catch (err) {
      return without("the request failed, or its answer could not be read", err);
    }
  })();
  try {
    return await Promise.race([asked, gaveUp]);
  } finally {
    clearTimeout(timer);
  }
}

/** `err` as the log tells one failure from another: its text, and its
 *  cause's code or text when it has one. */
function describe(err) {
  const cause = err && typeof err === "object" ? err.cause : undefined;
  if (cause === undefined || cause === null) return String(err);
  return `${err} (${cause.code ?? cause})`;
}

/** Cancels `res`'s unread body, so its connection is not held until
 *  garbage collection; a body that cannot be cancelled is left. */
function release(res) {
  try {
    const cancelled = res.body?.cancel();
    if (cancelled && typeof cancelled.catch === "function") cancelled.catch(() => {});
  } catch {
    // Left to the collector.
  }
}

/** Whether `body` is a flags answer: a string origin and a flags
 *  object whose every value is a boolean. */
function isFlagsAnswer(body) {
  if (!isPlainObject(body) || typeof body.origin !== "string") return false;
  if (!isPlainObject(body.flags)) return false;
  return Object.values(body.flags).every((v) => typeof v === "boolean");
}

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** What the boot's window was opened against, as the window keeper
 *  keeps it for a later window: the handshake and the launch's flags,
 *  which stay the session's. */
function bootedWith(backend, launchFlags) {
  return { ...backend, launchFlags };
}

/** The launch's flags a window opened against `opened` gets: the ones
 *  `bootedWith` kept, or none. */
function launchFlagsOf(opened) {
  return opened.launchFlags ?? null;
}

module.exports = {
  FLAGS_RETRY_MS,
  FLAGS_WAIT_MS,
  askLaunchFlags,
  bootedWith,
  flagsGiveUp,
  isFlagsAnswer,
  launchFlagsOf,
  waitForLaunchFlags,
};
