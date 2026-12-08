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
 * every flag takes its default. Never rejects. Every way to `null`
 * says why through `logError`, once, before this answers: the error
 * status, an answer that is not a flags answer, a request that threw or
 * an answer that could not be read (with its error), or the give-up at
 * `timeoutMs`. Whatever the request does after the give-up is not
 * logged again, and a `logError` that throws loses only its line. An
 * error status's unread body is cancelled.
 */
async function waitForLaunchFlags(
  apiBase,
  { fetch, secret, timeoutMs = FLAGS_WAIT_MS, logError = console.error },
) {
  const controller = new AbortController();
  // The one line that says why the window opens on defaults. The first
  // reason wins: after the give-up, what the request does is moot.
  let said = false;
  // A logger that throws loses the line, never the answer or the bound.
  const defaults = (reason, ...detail) => {
    if (said) return null;
    said = true;
    try {
      logError(`[main] the launch's flags: ${reason}; the window opens with every flag at its default`, ...detail);
    } catch {
      // Nowhere left to say it.
    }
    return null;
  };
  let timer;
  const gaveUp = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve(defaults(`no answer within ${timeoutMs} ms`));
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
        return defaults(`the backend answered ${res.status}`);
      }
      const body = await res.json();
      return isFlagsAnswer(body) ? body : defaults("the backend's answer is not a flags answer");
    } catch (err) {
      return defaults("the request failed, or its answer could not be read", err);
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

module.exports = { FLAGS_WAIT_MS, bootedWith, isFlagsAnswer, launchFlagsOf, waitForLaunchFlags };
