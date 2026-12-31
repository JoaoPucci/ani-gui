// The splash draws its text in the app's own faces, from copies of the
// app's files.
//
// The splash page is loaded on its own (lib/splash.cjs) and cannot reach
// the frontend's static/fonts, so the faces it draws ship beside it in
// splash/fonts. Each copy is the app's file byte for byte, so the title
// and the rail read the same on the splash as in the app, and a face
// updated in one place cannot silently stay old in the other. Each is
// declared in splash.css from that folder and swaps in once loaded,
// and its licence ships with it.
//
// That the packaged splash is drawn in them is the end-to-end suite's
// to see (e2e/bundled-faces.spec.ts).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const splashDir = path.join(__dirname, "..", "splash");
const appFonts = path.join(__dirname, "..", "..", "frontend", "static", "fonts");
const css = fs.readFileSync(path.join(splashDir, "splash.css"), "utf-8");

/** The @font-face blocks of splash.css, each as its family and file. */
function faces() {
  return [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => ({
    family: /font-family:\s*'([^']+)'/.exec(m[1])?.[1],
    display: /font-display:\s*([a-z]+)/.exec(m[1])?.[1],
    url: /src:\s*url\('([^']+)'\)/.exec(m[1])?.[1],
  }));
}

test("the splash declares its faces from its own folder", () => {
  const declared = faces();
  assert.deepEqual([...new Set(declared.map((f) => f.family))].sort(), ["Fraunces", "IBM Plex Mono"]);
  for (const face of declared) {
    assert.match(face.url, /^fonts\/[^/]+\.woff2$/, `${face.family}: a file beside the page`);
    assert.equal(face.display, "swap", `${face.family}: never held invisible`);
  }
});

test("each face the splash ships is the app's own file, byte for byte", () => {
  for (const face of faces()) {
    const name = path.basename(face.url);
    const own = fs.readFileSync(path.join(splashDir, face.url));
    const apps = fs.readFileSync(path.join(appFonts, name));
    assert.ok(own.equals(apps), `splash/${face.url} is frontend/static/fonts/${name}`);
  }
});

test("each face's licence ships with the splash", () => {
  const licences = fs
    .readdirSync(path.join(splashDir, "fonts"))
    .filter((n) => n.endsWith(".txt"))
    .map((n) => fs.readFileSync(path.join(splashDir, "fonts", n), "utf-8"));
  for (const family of ["Fraunces", "IBM"]) {
    assert.ok(
      licences.some((t) => t.includes("SIL Open Font License, Version 1.1") && t.includes(family)),
      `an OFL text naming ${family} in splash/fonts`,
    );
  }
});
