/**
 * The rail's labels keep to the rail, in every locale.
 *
 * The rail down the window's side is 5.5rem wide (88px, --rail-width),
 * and each link in it shows its label under its icon in the mono face,
 * in capitals, at 12px with the eyebrows' letter spacing: about 8.6px
 * a letter. The label starts after the link's 8px padding, which leaves
 * it 80px to the rail's far edge, so a word of ten letters or more runs
 * past it. A word cannot break where it has no break, so such a label
 * ran out past the rail's inline-end edge, over the page: "Depuración",
 * ten letters, by 7px, and "Configurações" and "Configuración", the
 * Settings page's name in Portuguese and Spanish, thirteen letters and
 * 113px, by 33px.
 * They carry a soft hyphen where the word breaks, which draws nothing
 * where the word fits and a hyphen where it wraps to a second line.
 *
 * The labels are drawn in IBM Plex Mono, which the app ships, so the
 * widths read on this machine are the widths on every other. Should
 * its file fail to load, the chain's other mono faces (JetBrains Mono,
 * DejaVu Sans Mono, Liberation Mono) set letters about as wide, six
 * tenths of the size, and Cascadia Mono and Consolas a little
 * narrower, which only leaves more room.
 *
 * Layout is the subject, so this runs the packaged app in each locale
 * it ships (read from the frontend's inlang project, so a locale added
 * there is walked here), against its own backend, on the Settings page,
 * at the smallest window the app opens (electron/lib/app-window.cjs),
 * at the shortest one whose links keep their full padding (the layout
 * takes some back at 680px tall and under, for the second lines), and
 * at a full-HD one. In each, every link of the rail:
 *
 *   - shows its label, every line of it, inside the link's box, which
 *     is the rail's width;
 *   - on one line, or on two where the word breaks at its soft hyphen;
 *   - and the links stand one under the other without overlapping,
 *     above the version chip at the rail's foot, with nothing in the
 *     rail pushed out of it.
 *
 * What it does not see: a label read aloud. The soft hyphen is not
 * spoken, and the link is named by its label's text either way.
 */
import { type Page } from "@playwright/test";
import { expect, test } from "./policy-guard";
import fs, { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appWindow,
  launchPackagedApp,
  packagedBinary,
  stopApp,
} from "./launch";

/** The locales the app ships: the frontend's inlang project lists them. */
const LOCALES = (
  JSON.parse(
    fs.readFileSync(
      path.join(
        __dirname,
        "..",
        "..",
        "frontend",
        "project.inlang",
        "settings.json",
      ),
      "utf8",
    ),
  ) as { locales: string[] }
).locales;

/** The Settings page's name for its language picker, in `locale`: the
 *  page is on show once it is. */
function pickerName(locale: string): string {
  const messages = JSON.parse(
    fs.readFileSync(
      path.join(
        __dirname,
        "..",
        "..",
        "frontend",
        "messages",
        locale,
        "settings.json",
      ),
      "utf8",
    ),
  ) as Record<string, string>;
  return messages.language_aria_label;
}

/** Where the rail is looked at: the smallest window the app opens, the
 *  shortest that keeps the links' full padding, and a full-HD one. The
 *  rail is as wide in all three; the first two are where a label's
 *  second line has the least height to take. */
const views = [
  { label: "smallest", width: 960, height: 600 },
  { label: "short", width: 960, height: 681 },
  { label: "full-hd", width: 1920, height: 1080 },
] as const;

test.beforeAll(() => {
  if (!existsSync(packagedBinary)) {
    throw new Error(
      `prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`,
    );
  }
  // The four the app ships today; a list read wrong must not pass as
  // a short walk.
  expect(LOCALES.length).toBeGreaterThanOrEqual(4);
});

/** Lays the page out at `width` × `height`. The compositor a test
 *  runs under may hold the window maximized, so the page's viewport is
 *  set through DevTools rather than by resizing the window. */
async function sizeViewport(page: Page, width: number, height: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 0,
    mobile: false,
  });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface Link {
  text: string;
  link: Box;
  /** Every line the label draws, by the boxes of its text. */
  lines: Box[];
}

/** The rail, its links, their labels' lines and the foot, in one frame. */
function geometry(page: Page) {
  return page.locator("aside.rail").evaluate((rail) => {
    const box = (r: DOMRect) => ({
      left: r.left,
      right: r.right,
      top: r.top,
      bottom: r.bottom,
    });
    const links = Array.from(rail.querySelectorAll(".nav-link")).map(
      (link) => {
        const label = link.querySelector(".nav-label") as HTMLElement;
        const range = document.createRange();
        range.selectNodeContents(label);
        // A line's pieces share a top; one box per line, their union.
        const byTop = new Map<number, Box>();
        for (const r of Array.from(range.getClientRects())) {
          if (r.width <= 0) continue;
          const top = Math.round(r.top);
          const line = byTop.get(top);
          byTop.set(
            top,
            line
              ? {
                  left: Math.min(line.left, r.left),
                  right: Math.max(line.right, r.right),
                  top: Math.min(line.top, r.top),
                  bottom: Math.max(line.bottom, r.bottom),
                }
              : box(r),
          );
        }
        return {
          text: label.textContent ?? "",
          link: box(link.getBoundingClientRect()),
          lines: [...byTop.entries()]
            .sort(([a], [b]) => a - b)
            .map(([, l]) => l),
        };
      },
    );
    const foot = rail.querySelector(".rail-foot") as HTMLElement;
    return {
      rail: box(rail.getBoundingClientRect()),
      overflowX: rail.scrollWidth - rail.clientWidth,
      overflowY: rail.scrollHeight - rail.clientHeight,
      foot: box(foot.getBoundingClientRect()),
      links: links as Link[],
    };
  });
}

for (const locale of LOCALES) {
  test(`the rail's labels keep to the rail in ${locale}`, async () => {
    test.setTimeout(120_000);
    const testInfo = test.info();
    const profile = fs.mkdtempSync(
      path.join(os.tmpdir(), "ani-gui-rail-labels-"),
    );
    const configFile = path.join(profile, "config", "ani-gui", "config.toml");
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    fs.writeFileSync(configFile, `locale = "${locale}"\n`);
    const app = await launchPackagedApp(
      {
        ...process.env,
        XDG_STATE_HOME: path.join(profile, "state"),
        XDG_CONFIG_HOME: path.join(profile, "config"),
        XDG_CACHE_HOME: path.join(profile, "cache"),
        XDG_DATA_HOME: path.join(profile, "data"),
        ANI_GUI_UNATTENDED: "1",
      },
      { profile },
    );
    try {
      const page = await appWindow(app);
      await page.emulateMedia({ reducedMotion: "reduce" });
      // Settings, loaded as a page of its own once the first page's own
      // requests settle, as in document-language.spec.ts; bounded, for
      // one that never answers.
      const settings = new URL("/settings", page.url()).href;
      await page
        .waitForLoadState("networkidle", { timeout: 5_000 })
        .catch(() => {});
      await page.goto("about:blank");
      await page.goto(settings, { waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("combobox", { name: pickerName(locale), exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      // The faces are in before anything is measured.
      await page.evaluate(() => document.fonts.ready);

      for (const view of views) {
        await sizeViewport(page, view.width, view.height);
        const g = await geometry(page);
        const at = `${locale}, ${view.label}: ${JSON.stringify(g)}`;
        testInfo.annotations.push({ type: "geometry", description: at });
        // Shot first, so a failing walk leaves the picture behind.
        await page.screenshot({
          path: testInfo.outputPath(`rail-${locale}-${view.label}.png`),
          clip: {
            x: g.rail.left,
            y: g.rail.top,
            width: g.rail.right - g.rail.left + 48,
            height: Math.min(g.rail.bottom - g.rail.top, view.height),
          },
        });

        // The five links the rail holds, each with words on show.
        expect(g.links.length, at).toBe(5);
        for (const l of g.links) {
          const of = `${at}\n${JSON.stringify(l.text)}`;
          expect(l.lines.length, of).toBeGreaterThanOrEqual(1);
          // A second line only where the word breaks at its soft hyphen.
          expect(l.lines.length, of).toBeLessThanOrEqual(
            l.text.includes("\u00ad") ? 2 : 1,
          );
          for (const line of l.lines) {
            expect(line.left, of).toBeGreaterThanOrEqual(l.link.left - 0.5);
            expect(line.right, of).toBeLessThanOrEqual(l.link.right + 0.5);
            expect(line.top, of).toBeGreaterThanOrEqual(l.link.top - 0.5);
            expect(line.bottom, of).toBeLessThanOrEqual(l.link.bottom + 0.5);
          }
          // The link is the rail's width, inside it.
          expect(l.link.left, of).toBeGreaterThanOrEqual(g.rail.left - 0.5);
          expect(l.link.right, of).toBeLessThanOrEqual(g.rail.right + 0.5);
        }
        // One under the other, clear of each other and of the foot.
        for (let i = 1; i < g.links.length; i++) {
          expect(g.links[i].link.top, at).toBeGreaterThanOrEqual(
            g.links[i - 1].link.bottom - 0.5,
          );
        }
        expect(g.links[g.links.length - 1].link.bottom, at).toBeLessThanOrEqual(
          g.foot.top + 0.5,
        );
        expect(g.foot.bottom, at).toBeLessThanOrEqual(g.rail.bottom + 0.5);
        // Nothing in the rail pushed out of it.
        expect(g.overflowX, at).toBeLessThanOrEqual(0);
        expect(g.overflowY, at).toBeLessThanOrEqual(0);
      }
    } finally {
      await stopApp(app);
    }
  });
}
