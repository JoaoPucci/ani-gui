"use strict";

const { SECRET_HEADER } = require("./secret-handoff.cjs");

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
// offering Restart and Quit (lib/splash-stuck.cjs).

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
 * launch is quitting, which is checked before each ask and after each
 * pause; no window is opened then. Never rejects. Each reason an ask
 * failed is logged once, however often it recurs, and an answer that
 * ends a run of failures is logged through `log` with the ask it came
 * on; a logger that throws loses only its line.
 */
async function waitForLaunchFlags(
  apiBase,
  {
    fetch,
    secret,
    timeoutMs = FLAGS_WAIT_MS,
    retryMs = FLAGS_RETRY_MS,
    stopped = () => false,
    logError = console.error,
    log = console.log,
  },
) {
  const said = new Set();
  const once = (line, ...detail) => {
    if (said.has(line)) return;
    said.add(line);
    logError(line, ...detail);
  };
  for (let ask = 1; ; ask++) {
    if (stopped()) return null;
    const answer = await askLaunchFlags(apiBase, { fetch, secret, timeoutMs, logError: once });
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
  isFlagsAnswer,
  launchFlagsOf,
  waitForLaunchFlags,
};
