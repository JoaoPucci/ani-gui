"use strict";

// The OS keyring as the main process uses it: every call asynchronous,
// none of them on the thread the windows run on.
//
// On Linux the calls go to the keyring helper (lib/keyring-helper.cjs),
// a windowless run of the app's own binary started on the first call
// and kept for the rest of the session: safeStorage's first call there
// waits for the keyring however long it takes (see that file), and only
// another process can do that waiting without freezing the app. A
// token read that waits is a pending promise here and a pending IPC
// call in the renderer, which renders signed out meanwhile and takes
// the accounts when the keyring answers.
//
// Nothing here times a call out. A keyring waiting on its unlock prompt
// is waiting on the user, and a write cut off while the helper still
// holds it could land after the app reported it failed. Nor does a read
// that fails delete or rewrite the token file: only a sign-out deletes
// it (clearToken), without asking the keyring.
//
// On Windows the keyring is DPAPI, which answers in-process without a
// prompt, and safeStorage is called directly. macOS is not packaged and
// is called directly too, though its Keychain can prompt and block the
// same way; it is not handled here.

const path = require("node:path");
const { KEYRING_HELPER_SWITCH, REPLY_MARK } = require("./keyring-helper.cjs");

/**
 * The command that starts the keyring helper: this binary again, with
 * the app's path in front when it is not packaged (`electron .`). The
 * helper opens no window and loads no web content: headless Ozone, no
 * GPU, and no sandbox for renderers it never starts.
 */
function helperCommand({ execPath, isPackaged, appPath, env }) {
  const args = isPackaged ? [] : [appPath];
  args.push(
    KEYRING_HELPER_SWITCH,
    "--ozone-platform=headless",
    "--disable-gpu",
    "--no-sandbox",
  );
  const childEnv = { ...env };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  return { command: execPath, args, env: childEnv };
}

/**
 * A client of the keyring helper. `request(op, fields)` resolves with
 * the helper's answer or rejects with its error; the helper is started
 * on the first request, and again on the next after it ended. Requests
 * still out when it ends reject. `stop()` kills it: a helper waiting on
 * the keyring answers no signal it could handle.
 */
function createHelperClient({ spawn, command, args, env }) {
  let current = null;
  let nextId = 1;

  function start() {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "ignore"],
      env,
    });
    const run = { child, pending: new Map(), ended: false };
    const end = (err) => {
      if (run.ended) return;
      run.ended = true;
      if (current === run) current = null;
      for (const { reject } of run.pending.values()) reject(err);
      run.pending.clear();
    };
    let buffered = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffered += chunk;
      let nl;
      while ((nl = buffered.indexOf("\n")) >= 0) {
        const line = buffered.slice(0, nl);
        buffered = buffered.slice(nl + 1);
        if (!line.startsWith(REPLY_MARK)) continue;
        let reply;
        try {
          reply = JSON.parse(line.slice(REPLY_MARK.length));
        } catch {
          continue;
        }
        const waiter = run.pending.get(reply.id);
        if (!waiter) continue;
        run.pending.delete(reply.id);
        if (reply.ok) waiter.resolve(reply);
        else
          waiter.reject(new Error(reply.message || "keyring request failed"));
      }
    });
    // A write to a helper that already ended fails with EPIPE; the
    // exit below rejects what was waiting.
    child.stdin.on("error", () => {});
    child.on("error", (err) => end(err));
    child.on("exit", (code, signal) =>
      end(new Error(`keyring helper ended (${signal || `code ${code}`})`)),
    );
    return run;
  }

  return {
    request(op, fields = {}) {
      if (!current) current = start();
      const run = current;
      const id = nextId++;
      return new Promise((resolve, reject) => {
        run.pending.set(id, { resolve, reject });
        run.child.stdin.write(`${JSON.stringify({ id, op, ...fields })}\n`);
      });
    },
    stop() {
      if (current) {
        const { child } = current;
        current = null;
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }
    },
  };
}

/**
 * The keyring: `status()`, `encrypt(text)` and `decrypt(buffer)`, each
 * a promise. On Linux through `helper`; elsewhere `safeStorage` itself.
 */
function createKeyring({ platform, safeStorage, helper }) {
  if (platform === "linux") {
    return {
      status: () =>
        helper
          .request("status")
          .then((r) => ({
            available: Boolean(r.available),
            backend: r.backend ?? null,
          })),
      encrypt: (text) =>
        helper
          .request("encrypt", { text })
          .then((r) => Buffer.from(r.data, "base64")),
      decrypt: (buffer) =>
        helper
          .request("decrypt", { data: buffer.toString("base64") })
          .then((r) => r.text),
    };
  }
  return {
    status: async () => ({
      available: safeStorage.isEncryptionAvailable(),
      backend:
        typeof safeStorage.getSelectedStorageBackend === "function"
          ? safeStorage.getSelectedStorageBackend()
          : null,
    }),
    encrypt: async (text) => safeStorage.encryptString(text),
    decrypt: async (buffer) => safeStorage.decryptString(buffer),
  };
}

/**
 * Whether the keyring encrypts for real. safeStorage reports itself
 * available on Linux even when it fell back to `basic_text`, which
 * XORs the payload with a fixed string; that, and an `unknown` backend,
 * count as no encryption. A platform that names no backend (Windows,
 * macOS) has none of those fallbacks.
 */
function isRealEncryption({ available, backend }) {
  if (!available) return false;
  if (backend == null) return true;
  return backend !== "basic_text" && backend !== "unknown";
}

const message = (err) => String((err && err.message) || err);

/**
 * Read and decrypt the token file `file()` names. A missing file is
 * `not_found` and asks the keyring nothing.
 */
async function readToken({ file, fs, keyring }) {
  try {
    const p = file();
    if (!fs.existsSync(p)) {
      const unreached = outOfReach(p, fs);
      if (unreached) return { ok: false, kind: "io_error", message: message(unreached) };
      return { ok: false, kind: "not_found" };
    }
    // The file is there but the keychain that wrote it is not usable
    // (or never was): refuse rather than hand back a plaintext-fallback
    // token.
    if (!isRealEncryption(await keyring.status())) {
      return { ok: false, kind: "encryption_unavailable" };
    }
    const plain = await keyring.decrypt(fs.readFileSync(p));
    return { ok: true, payload: JSON.parse(plain) };
  } catch (err) {
    return { ok: false, kind: "decrypt_error", message: message(err) };
  }
}

/**
 * Why the token file at `p`, which does not exist by `existsSync`, may
 * still be there: the error of the first look that is not "not found",
 * or null when nothing is there. A link that leads nowhere (a drive not
 * mounted) and a folder that may not be opened are both "not there" to
 * `existsSync`, as the backend's `kept_file` explains for its own files;
 * the nearest thing that is there must be a folder that can be reached.
 */
function outOfReach(p, fs) {
  try {
    for (let at = p; ; at = path.dirname(at)) {
      try {
        fs.lstatSync(at);
      } catch (err) {
        if (err?.code !== "ENOENT") return err;
        // Nothing all the way up: the drive itself has gone.
        if (path.dirname(at) === at) return err;
        continue;
      }
      // A link that leads nowhere throws here.
      fs.statSync(at);
      return null;
    }
  } catch (err) {
    return err;
  }
}

/** Encrypt `payload` and write it to the token file `file()` names. */
async function writeToken({ file, fs, keyring, payload }) {
  let status;
  try {
    status = await keyring.status();
  } catch (err) {
    // The keyring could not be asked (the helper ended or never
    // started): that says nothing about whether one is installed.
    return { ok: false, kind: "io_error", message: message(err) };
  }
  if (!isRealEncryption(status))
    return { ok: false, kind: "encryption_unavailable" };
  if (typeof payload !== "object" || payload == null)
    return { ok: false, kind: "bad_request" };
  try {
    const encrypted = await keyring.encrypt(JSON.stringify(payload));
    fs.writeFileSync(file(), encrypted);
    return { ok: true };
  } catch (err) {
    return { ok: false, kind: "io_error", message: message(err) };
  }
}

/**
 * Delete the token file `file()` names. Only a file known to be missing
 * is one already deleted: one that cannot be reached is still there, and
 * a sign-out must not say it is gone.
 */
function clearToken({ file, fs }) {
  try {
    const p = file();
    // A link that leads nowhere is not deleted: it is the user's, and
    // what it names may come back with its drive.
    const unreached = isLink(p, fs) ? outOfReach(p, fs) : null;
    if (unreached) return { ok: false, kind: "io_error", message: message(unreached) };
    try {
      fs.unlinkSync(p);
    } catch (err) {
      // "Not found" is a token never saved only when nothing on the way
      // to it leads nowhere.
      if (err?.code !== "ENOENT") throw err;
      const gone = outOfReach(p, fs);
      if (gone) throw gone;
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, kind: "io_error", message: message(err) };
  }
}

/** Whether `p` is itself a link; a look that fails says no. */
function isLink(p, fs) {
  try {
    return fs.lstatSync?.(p)?.isSymbolicLink?.() === true;
  } catch {
    return false;
  }
}

module.exports = {
  clearToken,
  createHelperClient,
  createKeyring,
  helperCommand,
  isRealEncryption,
  readToken,
  writeToken,
};
