"use strict";

// The size the desktop actually gave the app's window when a launch
// revealed it maximized, remembered per display, so the next launch can make
// its hidden window at that size and reveal it there.
//
// The window is made hidden and paints its first page before it is
// mapped (lib/splash.cjs). It is made at the display's work area,
// which is the maximized size where the platform reports one; native
// Wayland reports none until a window is on screen, so there the
// work area is the whole screen, and the compositor's maximize then
// takes the top bar's height off a window already on screen — a
// visible correction. Made at the size the compositor granted last
// time on the same display, the window is already the size it will
// be. The first launch on a display, or after its size, scale or top
// bar changes, may still correct once.

const path = require("node:path");

/** How many displays are remembered; the oldest is dropped past it. */
const MAX_DISPLAYS = 8;

/** What identifies a display's maximized size: which display, its
 *  size and its scale. */
function displayKey(display) {
  const { width, height } = display.bounds;
  return `${display.id}:${width}x${height}@${display.scaleFactor}`;
}

/** Whether `size` could be a window's size on `display`. */
function fits(size, display) {
  if (!size || typeof size !== "object") return false;
  const ok = (v, max) => Number.isInteger(v) && v > 0 && v <= max;
  return ok(size.width, display.bounds.width) && ok(size.height, display.bounds.height);
}

/** The size to make the hidden window on `display`: the maximized
 *  size remembered for it, or its work area. */
function initialSize(store, display) {
  const remembered = store[displayKey(display)];
  if (fits(remembered, display)) {
    // Never larger than today's work area: a panel may have grown.
    return {
      width: Math.min(remembered.width, display.workAreaSize.width),
      height: Math.min(remembered.height, display.workAreaSize.height),
    };
  }
  return { width: display.workAreaSize.width, height: display.workAreaSize.height };
}

/** `store` with the maximized `bounds` remembered for `display`, as
 *  its newest entry, keeping at most MAX_DISPLAYS. */
function remember(store, display, bounds) {
  const key = displayKey(display);
  const old = store[key];
  const keys = Object.keys(store);
  const unchanged = old && old.width === bounds.width && old.height === bounds.height;
  if (unchanged && keys[keys.length - 1] === key) return store;
  const entries = Object.entries(store).filter(([k]) => k !== key);
  entries.push([key, { width: bounds.width, height: bounds.height }]);
  return Object.fromEntries(entries.slice(-MAX_DISPLAYS));
}

/**
 * The remembered sizes in `file`, or none. A missing file is a fresh
 * install and says nothing; one that cannot be read, is not JSON, or
 * is not a JSON object says why through `logError` and is none all the
 * same. An object is taken whatever its entries hold: initialSize
 * ignores the ones it cannot use. The line is built and written inside
 * a try, so a logger that throws, or a failure that cannot be printed,
 * loses only its line.
 */
function readGeometry(file, fs, logError = console.error) {
  return readSizes(file, fs, logError).sizes;
}

/** readGeometry's sizes, and whether the file is there and could not
 *  be read (`unread`): what it holds is then not known. */
function readSizes(file, fs, logError) {
  const fallBack = (why) => {
    try {
      logError(`[main] ${path.basename(file)} ${why()}; the window opens without its remembered size`);
    } catch {
      // The line is lost; the window opens all the same.
    }
    return { sizes: {}, unread: false };
  };
  let text;
  try {
    text = fs.readFileSync(file, "utf-8");
  } catch (err) {
    if (err?.code === "ENOENT") return { sizes: {}, unread: false };
    return { ...fallBack(() => `could not be read (${err?.code ?? err?.message ?? err})`), unread: true };
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    return fallBack(() => `is not JSON (${err?.message ?? err})`);
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? { sizes: value, unread: false }
    : fallBack(() => "is not a JSON object");
}

/**
 * `logError`, spent after its first line: the launch reads the
 * remembered sizes again for each size the reveal records, and a file
 * that stays unreadable needs saying once.
 */
function onceLogger(logError) {
  let said = false;
  return (...parts) => {
    if (said) return;
    said = true;
    logError(...parts);
  };
}

/** Write `store` to `file`; a failure only loses the memory. */
function writeGeometry(file, store, fs) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(store));
  } catch {
    // The next launch makes the window at the work area instead.
  }
}

/**
 * Remember in `file` that `display` granted the maximized `size`,
 * beside the sizes already there. A file that is there and could not be
 * read is left as it is: the sizes it holds for other displays would be
 * written over. This launch's size is then not remembered.
 */
function saveGeometry(file, display, size, fs, logError = console.error) {
  const { sizes, unread } = readSizes(file, fs, logError);
  if (unread) return;
  const next = remember(sizes, display, size);
  if (next !== sizes) writeGeometry(file, next, fs);
}

/** How long after the reveal begins its granted size is still being
 *  settled: the compositor's configure lands within ~100 ms on GNOME,
 *  so two seconds is generous, and short enough that a user's later
 *  move is not mistaken for it. */
const GRANT_SETTLE_MS = 2000;

/**
 * Records the size this launch's window is granted as it is revealed
 * maximized on the display it was made for, through `save`. Recording
 * runs from `revealing()` — just before the reveal maximizes the
 * window — for GRANT_SETTLE_MS, and nothing else ends it: on GNOME
 * under Wayland the window reports unmaximized for a moment right after
 * its show (263 ms in, measured), before the compositor's maximized
 * configure brings the size that must be kept, so an unmaximize must
 * not end it. main.js records only while the window is maximized, so
 * that moment stores nothing. A later maximize, or a maximized window moved to another
 * monitor (by keyboard it stays maximized, and Wayland gives no
 * position to tell), falls outside the window and is not recorded.
 */
function grantedSizeRecorder({ save }) {
  let recording = false;
  let armed = false;
  return {
    revealing() {
      if (armed) return;
      armed = true;
      recording = true;
      setTimeout(() => {
        recording = false;
      }, GRANT_SETTLE_MS);
    },
    maximized(size) {
      if (recording) save({ width: size.width, height: size.height });
    },
  };
}

module.exports = {
  GRANT_SETTLE_MS,
  MAX_DISPLAYS,
  displayKey,
  grantedSizeRecorder,
  initialSize,
  onceLogger,
  readGeometry,
  remember,
  saveGeometry,
  writeGeometry,
};
