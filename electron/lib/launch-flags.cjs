"use strict";

const { SECRET_HEADER } = require("./secret-handoff.cjs");

// The launch's remote flags, read once from the backend before the
// app's window opens (see backend/src/flags). The backend decides them
// within two seconds of starting its refresh and never changes them in
// the session; `/api/flags` answers once they are decided. The window is
// opened with them (lib/window-args.cjs), so the renderer has its
// flags before its first page renders.

/** The longest the main process waits for `/api/flags`. The route
 *  waits at most three seconds for the decision before deciding the
 *  defaults itself (backend/src/flags/store.rs); this is the bound on
 *  a backend that does not answer at all, and is longer than the
 *  route's own so it never cuts an answer short. */
const FLAGS_WAIT_MS = 4000;

/**
 * Ask the backend at `apiBase` for the launch's flags, carrying the
 * launch's `secret` from the handshake, which the backend answers its
 * API only with (backend/src/api/gate.rs). Resolves to
 * `{ origin, flags }`, or `null` when the backend does not answer
 * within `timeoutMs`, answers with an error, or answers with something
 * that is not a flags answer; the window then opens without flags and
 * every flag takes its default. Never rejects. A request that throws,
 * or an answer that cannot be read, is logged through `logError`, with
 * its error, before this answers; a request this cut off at
 * `timeoutMs` is not.
 */
async function waitForLaunchFlags(
  apiBase,
  { fetch, secret, timeoutMs = FLAGS_WAIT_MS, logError = console.error },
) {
  const controller = new AbortController();
  let timer;
  const gaveUp = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, timeoutMs);
  });
  const asked = (async () => {
    try {
      const res = await fetch(`${apiBase}/api/flags`, {
        headers: { [SECRET_HEADER]: secret ?? "" },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const body = await res.json();
      return isFlagsAnswer(body) ? body : null;
    } catch (err) {
      // Cut off by the give-up above, which has answered already.
      if (!controller.signal.aborted) {
        logError("[main] the launch's flags could not be read; the window opens with every flag at its default:", err);
      }
      return null;
    }
  })();
  try {
    return await Promise.race([asked, gaveUp]);
  } finally {
    clearTimeout(timer);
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

module.exports = { FLAGS_WAIT_MS, bootedWith, isFlagsAnswer, launchFlagsOf, waitForLaunchFlags };
