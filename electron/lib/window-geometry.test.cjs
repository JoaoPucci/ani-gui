const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  MAX_DISPLAYS,
  GRANT_SETTLE_MS,
  displayKey,
  grantedSizeRecorder,
  initialSize,
  onceLogger,
  readGeometry,
  remember,
  saveGeometry,
  writeGeometry,
} = require("./window-geometry.cjs");

// The headless GNOME Wayland session: Wayland reports no work area, so
// the work area is the whole screen; the compositor maximizes to the
// height below its top bar.
const wayland = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workAreaSize: { width: 1920, height: 1080 },
  scaleFactor: 1,
};

test("a display is known by which it is, its size and its scale", () => {
  assert.equal(displayKey(wayland), "1:1920x1080@1");
  assert.notEqual(displayKey({ ...wayland, scaleFactor: 2 }), displayKey(wayland));
  assert.notEqual(
    displayKey({ ...wayland, bounds: { ...wayland.bounds, height: 1200 } }),
    displayKey(wayland),
  );
  assert.notEqual(displayKey({ ...wayland, id: 2 }), displayKey(wayland));
});

test("the first launch on a display makes the window at its work area", () => {
  assert.deepEqual(initialSize({}, wayland), { width: 1920, height: 1080 });
});

test("a later launch makes it at the size the desktop granted last time", () => {
  const store = remember({}, wayland, { x: 0, y: 32, width: 1920, height: 1048 });
  assert.deepEqual(initialSize(store, wayland), { width: 1920, height: 1048 });
});

test("a size remembered for another display, size or scale is not used", () => {
  const store = remember({}, wayland, { x: 0, y: 32, width: 1920, height: 1048 });
  const scaled = { ...wayland, scaleFactor: 1.25 };
  assert.deepEqual(initialSize(store, scaled), { width: 1920, height: 1080 });
  const other = { ...wayland, id: 7 };
  assert.deepEqual(initialSize(store, other), { width: 1920, height: 1080 });
});

test("a remembered size that could not be the display's is not used", () => {
  for (const bad of [
    { width: 4000, height: 1048 },
    { width: 1920, height: 0 },
    { width: -1, height: 1048 },
    { width: 1920.5, height: 1048 },
    { width: "1920", height: 1048 },
    null,
    "1920x1048",
  ]) {
    const store = { [displayKey(wayland)]: bad };
    assert.deepEqual(initialSize(store, wayland), { width: 1920, height: 1080 }, JSON.stringify(bad));
  }
});

test("remembering keeps the newest few displays and replaces a display's old size", () => {
  let store = {};
  for (let id = 1; id <= MAX_DISPLAYS + 3; id += 1) {
    store = remember(store, { ...wayland, id }, { x: 0, y: 0, width: 1000 + id, height: 700 });
  }
  assert.equal(Object.keys(store).length, MAX_DISPLAYS);
  assert.deepEqual(initialSize(store, { ...wayland, id: 1 }), { width: 1920, height: 1080 });
  assert.deepEqual(initialSize(store, { ...wayland, id: MAX_DISPLAYS + 3 }), {
    width: 1000 + MAX_DISPLAYS + 3,
    height: 700,
  });
  const again = remember(store, { ...wayland, id: MAX_DISPLAYS + 3 }, { x: 0, y: 0, width: 900, height: 600 });
  assert.equal(Object.keys(again).length, MAX_DISPLAYS);
  assert.deepEqual(initialSize(again, { ...wayland, id: MAX_DISPLAYS + 3 }), { width: 900, height: 600 });
});

test("the remembered sizes survive a write and read back, and a missing or broken file is none", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ani-gui-geometry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "window-geometry.json");
  const lines = [];
  const log = (...p) => lines.push(p.join(" "));
  assert.deepEqual(readGeometry(file, fs, log), {});
  const store = remember({}, wayland, { x: 0, y: 32, width: 1920, height: 1048 });
  writeGeometry(file, store, fs);
  assert.deepEqual(readGeometry(file, fs, log), store);
  assert.deepEqual(lines, []);
  for (const body of ["", "{", "[]", "null", '"x"']) {
    fs.writeFileSync(file, body);
    assert.deepEqual(readGeometry(file, fs, log), {}, body);
  }
  assert.equal(lines.length, 5);
});

test("a size saved while the file cannot be read leaves the file as it is", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ani-gui-geometry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "window-geometry.json");
  const other = { ...wayland, id: 77 };
  writeGeometry(file, remember({}, other, { x: 0, y: 0, width: 900, height: 600 }), fs);
  const before = fs.readFileSync(file, "utf8");
  // What a file another program holds answers on Windows, once.
  let held = true;
  const busy = {
    ...fs,
    readFileSync: (...args) => {
      if (!held) return fs.readFileSync(...args);
      throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
    },
  };
  const lines = [];
  const save = () => saveGeometry(file, wayland, { width: 1920, height: 1048 }, busy, (...p) => lines.push(p.join(" ")));
  save();
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.match(lines[0], /EBUSY/);

  held = false;
  save();
  const store = readGeometry(file, fs);
  assert.deepEqual(initialSize(store, other), { width: 900, height: 600 });
  assert.deepEqual(initialSize(store, wayland), { width: 1920, height: 1048 });
});

test("a size saved starts the file, replaces a damaged one, and leaves one that has it", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ani-gui-geometry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "folder", "window-geometry.json");
  const size = { width: 1920, height: 1048 };
  saveGeometry(file, wayland, size, fs, () => {});
  assert.deepEqual(initialSize(readGeometry(file, fs), wayland), size);
  fs.writeFileSync(file, "{");
  saveGeometry(file, wayland, size, fs, () => {});
  assert.deepEqual(initialSize(readGeometry(file, fs), wayland), size);
  const readOnly = {
    ...fs,
    writeFileSync: () => assert.fail("the size is already there"),
  };
  saveGeometry(file, wayland, size, readOnly, () => {});
});

test("a write that cannot land only loses the memory", () => {
  const throwing = {
    writeFileSync() {
      throw new Error("read-only file system");
    },
    mkdirSync() {},
  };
  assert.doesNotThrow(() => writeGeometry("/nowhere/window-geometry.json", {}, throwing));
});

test("a remembered size taller or wider than today's work area is cut to it", () => {
  // A panel that grew since: the window must not be made taller than
  // the area it will be maximized into.
  const x11 = {
    id: 3,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workAreaSize: { width: 1920, height: 1000 },
    scaleFactor: 1,
  };
  const store = remember({}, x11, { x: 0, y: 0, width: 1920, height: 1040 });
  assert.deepEqual(initialSize(store, x11), { width: 1920, height: 1000 });
});

test("remembering the same size again leaves the store as it was", () => {
  const store = remember({}, wayland, { x: 0, y: 32, width: 1920, height: 1048 });
  assert.equal(remember(store, wayland, { x: 0, y: 32, width: 1920, height: 1048 }), store);
});

test("remembering a display's unchanged size still makes it the newest", () => {
  let store = {};
  for (let id = 1; id <= MAX_DISPLAYS; id += 1) {
    store = remember(store, { ...wayland, id }, { x: 0, y: 0, width: 1000 + id, height: 700 });
  }
  // Display 1, used again at the same size, is the newest now ...
  store = remember(store, { ...wayland, id: 1 }, { x: 0, y: 0, width: 1001, height: 700 });
  // ... so a new display evicts display 2, not display 1.
  store = remember(store, { ...wayland, id: 99 }, { x: 0, y: 0, width: 900, height: 600 });
  assert.deepEqual(initialSize(store, { ...wayland, id: 1 }), { width: 1001, height: 700 });
  assert.deepEqual(initialSize(store, { ...wayland, id: 2 }), { width: 1920, height: 1080 });
});

test("only the sizes granted while the launch's reveal settles are recorded", (t) => {
  // What the next launch must match is the size this launch's window
  // got as it was revealed maximized on the display it was made for.
  // Recording runs from just before the reveal maximizes the window
  // until the reveal has settled; a later maximize, or a maximized
  // window moved to another monitor (by keyboard it stays maximized),
  // is not recorded.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const writes = [];
  const recorder = grantedSizeRecorder({ save: (size) => writes.push(size) });
  recorder.maximized({ width: 1, height: 1 }); // before the reveal
  recorder.revealing();
  recorder.maximized({ width: 1920, height: 1080 });
  recorder.maximized({ width: 1920, height: 1048 }); // the compositor's configure
  t.mock.timers.tick(GRANT_SETTLE_MS);
  recorder.maximized({ width: 2560, height: 1400 }); // moved by keyboard, still maximized
  assert.deepEqual(writes, [
    { width: 1920, height: 1080 },
    { width: 1920, height: 1048 },
  ]);
});

test("the reveal's own unmaximize while it settles does not stop the recording", (t) => {
  // Measured on GNOME under Wayland: after its show the window reports
  // unmaximized for a moment (263 ms in), and only then does the
  // compositor's maximized configure bring the size that must be kept.
  // main.js records nothing while the window is unmaximized, and the
  // recording itself must still be running when the configure lands.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const writes = [];
  const recorder = grantedSizeRecorder({ save: (size) => writes.push(size) });
  recorder.revealing();
  recorder.maximized({ width: 1920, height: 1080 });
  t.mock.timers.tick(263);
  recorder.maximized({ width: 1920, height: 1048 });
  assert.deepEqual(writes.at(-1), { width: 1920, height: 1048 });
});

test("the recording is armed once: a second reveal after it settled records nothing", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const writes = [];
  const recorder = grantedSizeRecorder({ save: (size) => writes.push(size) });
  recorder.revealing();
  t.mock.timers.tick(GRANT_SETTLE_MS);
  recorder.revealing();
  recorder.maximized({ width: 2560, height: 1400 });
  assert.deepEqual(writes, []);
});

// What a launch logs about the file. A missing one is a fresh install
// and says nothing; one that cannot be read, or is not a JSON object,
// says why. Either way the window opens as it did: at the work area.

test("a missing file is a fresh install and says nothing", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ani-gui-geometry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lines = [];
  assert.deepEqual(readGeometry(path.join(dir, "window-geometry.json"), fs, (...p) => lines.push(p.join(" "))), {});
  assert.deepEqual(lines, []);
});

test("a file that cannot be read says why, and is none", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ani-gui-geometry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lines = [];
  // A directory where the file should be: a real read failure that is
  // not ENOENT, whoever runs the test.
  const file = path.join(dir, "window-geometry.json");
  fs.mkdirSync(file);
  assert.deepEqual(readGeometry(file, fs, (...p) => lines.push(p.join(" "))), {});
  assert.equal(lines.length, 1);
  assert.match(lines[0], /window-geometry\.json/);
  assert.match(lines[0], /EISDIR/);
  const denied = {
    readFileSync: () => {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    },
  };
  assert.deepEqual(readGeometry(file, denied, (...p) => lines.push(p.join(" "))), {});
  assert.equal(lines.length, 2);
  assert.match(lines[1], /EACCES/);
});

test("a file that is not a JSON object says why, and is none", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ani-gui-geometry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "window-geometry.json");
  for (const body of ["", "{", "[]", "null", '"x"']) {
    fs.writeFileSync(file, body);
    const lines = [];
    assert.deepEqual(readGeometry(file, fs, (...p) => lines.push(p.join(" "))), {}, body);
    assert.equal(lines.length, 1, body);
    assert.match(lines[0], /window-geometry\.json/, body);
  }
});

test("a file that holds sizes says nothing", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ani-gui-geometry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "window-geometry.json");
  const store = remember({}, wayland, { x: 0, y: 32, width: 1920, height: 1048 });
  writeGeometry(file, store, fs);
  const lines = [];
  assert.deepEqual(readGeometry(file, fs, (...p) => lines.push(p.join(" "))), store);
  assert.deepEqual(lines, []);
});

test("a logger that throws leaves the read as none", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ani-gui-geometry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "window-geometry.json");
  fs.writeFileSync(file, "{");
  const throwing = () => {
    throw new Error("log closed");
  };
  assert.deepEqual(readGeometry(file, fs, throwing), {});
});

// The launch reads the file again for each size the reveal records, so
// a file that stays unreadable would say the same thing several times.
test("the launch's logger says its first line and drops the rest", () => {
  const lines = [];
  const log = onceLogger((...p) => lines.push(p.join(" ")));
  log("first", "line");
  log("second");
  log("third");
  assert.deepEqual(lines, ["first line"]);
});

test("the launch's logger is spent even when its first line throws", () => {
  let calls = 0;
  const log = onceLogger(() => {
    calls += 1;
    throw new Error("log closed");
  });
  assert.throws(() => log("first"));
  log("second");
  assert.equal(calls, 1);
});

// A thrown value that cannot be turned into text: the line about it is
// lost, and the read is none all the same.
test("a failure that cannot be printed still reads as none", () => {
  const unprintable = {
    readFileSync: () => {
      throw Object.create(null);
    },
  };
  assert.deepEqual(readGeometry("window-geometry.json", unprintable, () => {}), {});
});

test("a sizes file that is a link is written through it, and the link stays", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ani-gui-geometry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const synced = path.join(dir, "synced");
  fs.mkdirSync(synced);
  const real = path.join(synced, "window-geometry.json");
  fs.writeFileSync(real, "{}");
  const file = path.join(dir, "window-geometry.json");
  const to = path.join("synced", "window-geometry.json");
  try {
    fs.symlinkSync(to, file, "file");
  } catch (error) {
    // Windows grants links only to an elevated user or in developer
    // mode; CI's runners are elevated.
    if (error.code === "EPERM") return t.skip("this user may not make links");
    throw error;
  }
  const size = { width: 1920, height: 1048 };
  saveGeometry(file, wayland, size, fs, () => {});
  assert.equal(fs.readlinkSync(file), to);
  assert.deepEqual(initialSize(readGeometry(real, fs), wayland), size);
});
