// The Browse pickers (the download dialog's folder, Settings' external
// player and Syncplay programs) open over the window that asked for
// them. Opened with no window, the app behind a picker went on taking
// clicks, and on Linux the picker could come up behind the app's
// window, where the viewer could not see it.

const test = require("node:test");
const assert = require("node:assert/strict");

const { pickerHandlers, pickerOwner } = require("./pickers.cjs");

/** A stand-in for a BrowserWindow. */
function fakeWindow({ destroyed = false } = {}) {
  return { isDestroyed: () => destroyed };
}

/** BrowserWindow.fromWebContents over a fixed table of contents → window. */
function fakeBrowserWindow(table) {
  return {
    fromWebContents: (contents) => (table.has(contents) ? table.get(contents) : null),
  };
}

/** dialog.showOpenDialog that records each call and answers `result`. */
function fakeDialog(result = { canceled: false, filePaths: ["/picked"] }) {
  const calls = [];
  return {
    calls,
    dialog: {
      showOpenDialog: (...args) => {
        calls.push(args);
        return Promise.resolve(result);
      },
    },
  };
}

const sender = { id: 1 };

for (const [name, pick, expected] of [
  [
    "the folder picker",
    (h, event) => h.pickDirectory(event, { title: "Pick", defaultPath: "/home/me" }),
    { properties: ["openDirectory", "createDirectory"], title: "Pick", defaultPath: "/home/me" },
  ],
  [
    "the file picker",
    (h, event) =>
      h.pickFile(event, { title: "Pick", filters: [{ name: "Programs", extensions: ["exe"] }] }),
    {
      properties: ["openFile"],
      title: "Pick",
      defaultPath: undefined,
      filters: [{ name: "Programs", extensions: ["exe"] }],
    },
  ],
]) {
  test(`${name} opens over the window that asked`, async () => {
    const win = fakeWindow();
    const { calls, dialog } = fakeDialog();
    const handlers = pickerHandlers({ dialog, BrowserWindow: fakeBrowserWindow(new Map([[sender, win]])) });
    assert.equal(await pick(handlers, { sender }), "/picked");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].length, 2, "the picker was opened without its window");
    assert.equal(calls[0][0], win);
    assert.deepEqual(calls[0][1], expected);
  });

  test(`${name} opens on its own when the caller has no window`, async () => {
    const { calls, dialog } = fakeDialog();
    const handlers = pickerHandlers({ dialog, BrowserWindow: fakeBrowserWindow(new Map()) });
    assert.equal(await pick(handlers, { sender }), "/picked");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], [expected]);
  });

  test(`${name} answers null when cancelled or empty`, async () => {
    for (const result of [{ canceled: true, filePaths: [] }, { canceled: false, filePaths: [] }, { canceled: false }]) {
      const { dialog } = fakeDialog(result);
      const handlers = pickerHandlers({ dialog, BrowserWindow: fakeBrowserWindow(new Map([[sender, fakeWindow()]])) });
      assert.equal(await pick(handlers, { sender }), null, JSON.stringify(result));
    }
  });
}

// The defaults a call without options gets, as before the pickers
// took their window.
test("a picker asked with no options keeps its defaults", async () => {
  const { calls, dialog } = fakeDialog();
  const handlers = pickerHandlers({ dialog, BrowserWindow: fakeBrowserWindow(new Map()) });
  await handlers.pickDirectory({ sender }, undefined);
  await handlers.pickFile({ sender }, { filters: "not a list" });
  assert.deepEqual(calls, [
    [{ properties: ["openDirectory", "createDirectory"], title: "Choose download folder", defaultPath: undefined }],
    [{ properties: ["openFile"], title: "Choose file", defaultPath: undefined, filters: undefined }],
  ]);
});

// An empty default path is none, and the folder picker takes no
// filters, whatever it is handed.
test("an empty default path is dropped, and the folder picker ignores filters", async () => {
  const { calls, dialog } = fakeDialog();
  const handlers = pickerHandlers({ dialog, BrowserWindow: fakeBrowserWindow(new Map()) });
  await handlers.pickDirectory({ sender }, { defaultPath: "", filters: [{ name: "x", extensions: ["x"] }] });
  await handlers.pickFile({ sender }, { defaultPath: "" });
  assert.deepEqual(calls, [
    [{ properties: ["openDirectory", "createDirectory"], title: "Choose download folder", defaultPath: undefined }],
    [{ properties: ["openFile"], title: "Choose file", defaultPath: undefined, filters: undefined }],
  ]);
});

// dialog.showOpenDialog is looked up when a picker opens, not when the
// handlers are made: the e2e suite swaps it in the running app to see
// what a picker is opened with (electron/e2e/pickers.spec.ts).
test("the dialog's picker is looked up when a picker opens", async () => {
  const dialog = { showOpenDialog: () => Promise.reject(new Error("the old picker was used")) };
  const handlers = pickerHandlers({ dialog, BrowserWindow: fakeBrowserWindow(new Map()) });
  dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: ["/later"] });
  assert.equal(await handlers.pickDirectory({ sender }, {}), "/later");
});

test("the owner is the sender's window", () => {
  const win = fakeWindow();
  assert.equal(pickerOwner(fakeBrowserWindow(new Map([[sender, win]])), sender), win);
});

test("there is no owner for a sender with no window", () => {
  assert.equal(pickerOwner(fakeBrowserWindow(new Map()), sender), null);
  assert.equal(pickerOwner(fakeBrowserWindow(new Map()), undefined), null);
});

// A window already destroyed is none to open over.
test("a destroyed window is no owner", () => {
  assert.equal(pickerOwner(fakeBrowserWindow(new Map([[sender, fakeWindow({ destroyed: true })]])), sender), null);
});

// Should the lookup throw, the picker opens on its own rather than not
// at all.
test("a lookup that throws leaves the picker without an owner", async () => {
  const BrowserWindow = {
    fromWebContents: () => {
      throw new TypeError("Object has been destroyed");
    },
  };
  assert.equal(pickerOwner(BrowserWindow, sender), null);
  const { calls, dialog } = fakeDialog();
  assert.equal(await pickerHandlers({ dialog, BrowserWindow }).pickDirectory({ sender }, {}), "/picked");
  assert.equal(calls[0].length, 1);
});
