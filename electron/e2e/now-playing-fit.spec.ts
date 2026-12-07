/**
 * The row under the player keeps the show's title, in every locale, at
 * every window the app opens.
 *
 * The row holds the show (poster, title, episode line) and, at its end,
 * the controls: previous, current and next episode, the auto-play
 * switch and the menu. The controls take the width they need; the show
 * takes what is left. The column under the player takes its width from
 * the window's height as well as its width, (height − the player's
 * reserve) × 16/9, so at the smallest window the app opens
 * (electron/lib/app-window.cjs) it is 533px. The controls alone were,
 * with the body text in Noto Sans, 444px in English and Portuguese,
 * 484px in Spanish and 544px in Russian, whose auto-play label is the
 * longest: the title was cut to a
 * letter or two, in Spanish and Russian it was gone, and in Russian the
 * controls ran past the column's edge.
 *
 * In a narrow column the controls give room back and stay on one line:
 * the auto-play switch shows its icon alone, then the previous and next
 * buttons show their arrows alone.
 *
 * Layout is the subject, so this runs in the packaged app's Chromium,
 * in each locale the app ships (read from the frontend's inlang
 * project, so a locale added there is walked here), over windows from
 * the smallest up: 960 wide at heights that put the column either side
 * of the second step and up to the widest it gets there, wider windows
 * that put it between the steps and either side of the first, then two
 * common desktop sizes. Each window is walked twice, the second time
 * with the controls' words set wider, as a wider face than this
 * machine's would draw them. At every window:
 *
 *   - the title shows: at least ten rem of it, or all of it where it is
 *     shorter;
 *   - a title that does not fit is cut with an ellipsis on one line,
 *     and its full text is on its `title` exactly while it is cut;
 *   - the episode line's label ("EPISODE 6") is whole;
 *   - the row keeps to the column: nothing in it reaches past the
 *     column's edge, and the show and the controls do not overlap;
 *   - the controls sit on one line, each at least as wide as it is
 *     tall, with nothing inside one cut off;
 *   - every control has an accessible name, and draws its label or an
 *     icon.
 *
 * Which controls show their words follows the column's width at every
 * window, and the walk has to have measured a column just under and
 * just over each step.
 *
 * Every API request is stubbed, but for the player's play and stream,
 * which run on the backend's replay of a seeded row (see real-play.ts).
 * The show's poster is answered with no image, so its frame is there
 * and empty.
 */
import { type CDPSession, type Page } from "@playwright/test";
import { expect, test } from "./policy-guard";
import fs, { existsSync } from "node:fs";
import http from "node:http";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { continueKitsuEpisode6, continueKitsuMatch } from "./fixtures/kitsu";
import {
  appWindow,
  launchPackagedApp,
  packagedBinary,
  stopApp,
} from "./launch";
import {
  playFromContinue,
  routeRealPlay,
  writeReplayConfig,
} from "./real-play";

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

/** The column's widths at which the controls give room back, in rem
 *  (the play page's two `@container watch-column` steps): at or under
 *  the first the auto-play switch drops its label, at or under the
 *  second the previous and next buttons drop theirs. */
const STEPS = { autoPlay: 53, neighbours: 42 } as const;

/** The windows walked. The column under the player is
 *  (height − 300) × 16/9 wide while the window is wide enough for that:
 *  533px at 960×600. At 960 wide it stops growing at 697px, short of
 *  the first step (848px), so the windows either side of that step are
 *  1120 wide. The walk itself checks that it measured a column within a
 *  rem of each step on both sides. */
const WINDOWS = [
  [960, 600],
  [960, 620],
  [960, 640],
  [960, 660],
  // 668px and 676px: either side of the second step (672px).
  [960, 676],
  [960, 680],
  // As wide as the column gets at 960.
  [960, 760],
  // 789px: between the steps, where a wider face first cost the title
  // its room.
  [1060, 744],
  // 843px and 853px: either side of the first step (848px).
  [1120, 774],
  [1120, 780],
  [1280, 800],
  [1440, 900],
] as const;

/** A title longer than the row has room for at the smallest window. */
const TITLE = "The Long Road Home: Second Season";

const show = {
  ...continueKitsuMatch,
  canonical_title: TITLE,
  english_title: TITLE,
  titles: { en_jp: TITLE },
};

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

/** One DevTools session per page, kept open: an override lasts only as
 *  long as the session that set it. */
const sessions = new WeakMap<Page, CDPSession>();

/** Lays the page out at `width` by `height`, and waits for two frames
 *  drawn at that size. */
async function sizeViewport(page: Page, width: number, height: number) {
  let cdp = sessions.get(page);
  if (!cdp) {
    cdp = await page.context().newCDPSession(page);
    sessions.set(page, cdp);
  }
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 0,
    mobile: false,
  });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(height);
  await page.evaluate(
    () =>
      new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
}

/** Sets the words on the row's controls wider, or back. How wide the
 *  controls are depends on the face the system gives the body text, and
 *  the app ships none: with every label showing, this row's Russian
 *  controls are 19px wider in DejaVu Sans than in Noto Sans, and with
 *  the steps where they first were, the title had its ten rem under the
 *  one and not under the other.
 *
 *  Six hundredths of an em between letters is a stand-in for such a
 *  face on a machine without one. Measured in Russian under both, it
 *  adds more to the controls than DejaVu Sans does over Noto Sans in
 *  each of the row's three states: 26px against 19px with every label,
 *  12px against 10px without the auto-play label, 4px against 3px with
 *  the arrows alone. A face wider than that by more is not covered.
 *  The walk also checks that the spacing reached the words: the
 *  controls must come out wider than in the plain walk at the same
 *  window.
 *
 *  A button does not inherit the spacing, so it is set on the buttons
 *  themselves, and their labels take it from them. */
async function widerLetters(page: Page, wider: boolean) {
  // A constructed sheet: the window's policy refuses inline style.
  await page.evaluate((on) => {
    const doc = document as Document & { rowWiderLetters?: CSSStyleSheet };
    const sheets = document.adoptedStyleSheets.filter(
      (s) => s !== doc.rowWiderLetters,
    );
    if (on) {
      doc.rowWiderLetters ??= new CSSStyleSheet();
      doc.rowWiderLetters.replaceSync(
        ".now-playing .np-actions button { letter-spacing: 0.06em; }",
      );
      sheets.push(doc.rowWiderLetters);
    }
    document.adoptedStyleSheets = sheets;
  }, wider);
}

/** A server for the captions media fixture (see player-start.spec.ts). */
async function mediaServer(): Promise<{ origin: string; close: () => void }> {
  const dir = path.join(__dirname, "fixtures", "captions");
  const types: Record<string, string> = {
    ".m3u8": "application/vnd.apple.mpegurl",
    ".ts": "video/mp2t",
  };
  const server = http.createServer((req, res) => {
    const name = path.basename(new URL(req.url ?? "/", "http://x").pathname);
    const file = path.join(dir, name);
    if (!existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    const body = fs.readFileSync(file);
    res.writeHead(200, {
      "content-type": types[path.extname(name)] ?? "application/octet-stream",
      "content-length": body.length,
    });
    res.end(body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as net.AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, close: () => server.close() };
}

/** The row under the player, measured in one frame. */
function readRow(page: Page) {
  return page.evaluate(() => {
    const q = (s: string) => document.querySelector<HTMLElement>(s);
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return {
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        width: r.width,
      };
    };
    /** The width `el`'s text takes when nothing cuts it. */
    const textWidth = (el: Element) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().width;
    };
    const column = q(".watch-column");
    const row = q(".watch-column > .now-playing");
    const link = q(".now-playing .np-link");
    const title = q(".now-playing .np-show");
    const label = q(".now-playing .np-ep");
    const actions = q(".now-playing .np-actions");
    if (!column || !row || !link || !title || !label || !actions) return null;
    const ts = getComputedStyle(title);
    const controls = [...actions.querySelectorAll<HTMLElement>("button")]
      // The menu's own items, when it is open, are not the row's.
      .filter((b) => !b.closest('[role="menu"]'))
      .map((b) => {
        const r = b.getBoundingClientRect();
        const drawn = (el: Element) => {
          const e = el.getBoundingClientRect();
          return (
            e.width > 0 &&
            e.height > 0 &&
            getComputedStyle(el).visibility !== "hidden"
          );
        };
        const words = [...b.querySelectorAll("span")].filter(
          (s) => drawn(s) && (s.textContent ?? "").trim().length > 0,
        );
        return {
          name: (b.getAttribute("aria-label") ?? b.textContent ?? "").trim(),
          says: words.map((s) => (s.textContent ?? "").trim()).join(" "),
          icon: [...b.querySelectorAll("svg")].some(drawn),
          ...box(b),
          height: r.height,
          middle: (r.top + r.bottom) / 2,
          spill: b.scrollWidth - b.clientWidth,
        };
      });
    return {
      window: [window.innerWidth, window.innerHeight],
      rem: Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      ),
      column: box(column),
      row: { ...box(row), spill: row.scrollWidth - row.clientWidth },
      link: box(link),
      title: {
        ...box(title),
        text: (title.textContent ?? "").trim(),
        full: textWidth(title),
        attr: title.getAttribute("title"),
        overflow: ts.overflowX,
        textOverflow: ts.textOverflow,
        whiteSpace: ts.whiteSpace,
      },
      label: {
        ...box(label),
        full: textWidth(label),
        text: (label.textContent ?? "").trim(),
      },
      actions: box(actions),
      controls,
    };
  });
}

for (const locale of LOCALES) {
  test(`the row under the player keeps the show's title at every window (${locale})`, async () => {
    test.setTimeout(180_000);
    const media = await mediaServer();
    try {
      const profile = fs.mkdtempSync(
        path.join(os.tmpdir(), "ani-gui-now-playing-fit-"),
      );
      writeReplayConfig(profile, `locale = "${locale}"\n`);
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
        const play = await routeRealPlay(page, {
          profile,
          settings: { locale, use_custom_player_controls: true },
          stream: {
            upstreamUrl: `${media.origin}/master.m3u8`,
            mediaKind: "hls",
          },
          show: { match: show, episode: continueKitsuEpisode6 },
        });
        await sizeViewport(page, 1280, 800);
        await playFromContinue(page, play);
        await expect(page.locator(".now-playing .np-show")).toHaveText(TITLE, {
          timeout: 30_000,
        });
        await expect(page.locator(".np-actions .ep-nav")).toBeVisible({
          timeout: 15_000,
        });
        const columns: number[] = [];
        const plain = new Map<string, number>();
        // Every window twice: in the face the machine gives, then with
        // the controls' words set wider.
        const walk = [false, true].flatMap((wider) =>
          WINDOWS.map(([width, height]) => [width, height, wider] as const),
        );
        for (const [width, height, wider] of walk) {
          await widerLetters(page, wider);
          await sizeViewport(page, width, height);
          const row = await readRow(page);
          const face = wider ? ", wider letters" : "";
          expect(
            row,
            `${locale}, ${width}×${height}${face}: the row is there`,
          ).not.toBeNull();
          if (!row) continue;
          expect(
            row.window,
            `${locale}, ${width}×${height}${face}: measured at the window asked for`,
          ).toEqual([width, height]);
          columns.push(row.column.width / row.rem);
          // The second walk is a wider one: the spacing reached the words.
          const controlsWidth = row.actions.right - row.actions.left;
          if (wider) {
            expect(
              controlsWidth,
              `${locale}, ${width}×${height}${face}: the controls are wider than in the plain walk`,
            ).toBeGreaterThan(
              (plain.get(`${width}×${height}`) ?? Infinity) + 1,
            );
          } else {
            plain.set(`${width}×${height}`, controlsWidth);
          }
          const at = `${locale}, ${width}×${height}${face} (column ${Math.round(row.column.width)}px)`;
          const t = row.title;

          // The title shows: ten rem of it, or all of it.
          expect
            .soft(
              t.width,
              `${at}: the title "${t.text}" keeps its room (${Math.round(t.full)}px whole)`,
            )
            .toBeGreaterThanOrEqual(Math.min(t.full, 10 * row.rem) - 0.5);
          // Cut, it ends in an ellipsis, on one line, and can be read whole.
          if (t.full > t.width + 0.5) {
            expect
              .soft(t.textOverflow, `${at}: a cut title ends in an ellipsis`)
              .toBe("ellipsis");
            expect
              .soft(t.overflow, `${at}: a cut title hides what does not fit`)
              .toBe("hidden");
            expect
              .soft(t.whiteSpace, `${at}: a cut title stays on one line`)
              .toBe("nowrap");
          }
          // Its tooltip is there exactly while it is cut: whole, it
          // would only repeat the words on screen. Within a pixel
          // and a half of fitting, the two readings can differ by
          // rounding, and neither answer is held.
          if (Math.abs(t.full - t.width) > 1.5) {
            expect
              .soft(
                t.attr,
                `${at}: the title carries its text as a tooltip exactly while it is cut`,
              )
              .toBe(t.full > t.width ? TITLE : null);
          }
          // The episode line's label is whole, inside the link.
          expect
            .soft(
              row.label.width,
              `${at}: the label "${row.label.text}" is whole`,
            )
            .toBeGreaterThanOrEqual(row.label.full - 0.5);
          expect
            .soft(
              row.label.right,
              `${at}: the label "${row.label.text}" is inside the link`,
            )
            .toBeLessThanOrEqual(row.link.right + 0.5);

          // The row keeps to the column, and its halves do not overlap.
          expect
            .soft(row.row.spill, `${at}: the row holds what is in it`)
            .toBeLessThanOrEqual(0);
          expect
            .soft(
              row.actions.right,
              `${at}: the controls end inside the column`,
            )
            .toBeLessThanOrEqual(row.column.right + 0.5);
          expect
            .soft(row.link.left, `${at}: the show starts inside the column`)
            .toBeGreaterThanOrEqual(row.column.left - 0.5);
          expect
            .soft(row.link.right, `${at}: the show ends before the controls`)
            .toBeLessThanOrEqual(row.actions.left + 0.5);

          // The controls: all there, on one line, none squeezed or cut.
          expect.soft(row.controls.length, `${at}: five controls`).toBe(5);
          // Which of them show their words follows the column's width:
          // previous, current, next, auto-play; the menu is an icon.
          const wide = row.column.width / row.rem;
          expect
            .soft(
              row.controls.map((c) => c.says.length > 0),
              `${at}: the labels shown`,
            )
            .toEqual([
              wide > STEPS.neighbours,
              true,
              wide > STEPS.neighbours,
              wide > STEPS.autoPlay,
              false,
            ]);
          const middles = row.controls.map((c) => c.middle);
          expect
            .soft(
              Math.max(...middles) - Math.min(...middles),
              `${at}: the controls sit on one line`,
            )
            .toBeLessThanOrEqual(2);
          for (const c of row.controls) {
            const which = `${at}: "${c.name}"`;
            expect
              .soft(c.name.length, `${which} has a name`)
              .toBeGreaterThan(0);
            expect
              .soft(
                c.says.length > 0 || c.icon,
                `${which} draws a label or an icon`,
              )
              .toBe(true);
            expect
              .soft(c.width, `${which} is as wide as it is tall`)
              .toBeGreaterThanOrEqual(c.height - 0.5);
            expect
              .soft(c.spill, `${which} holds what is in it`)
              .toBeLessThanOrEqual(0);
          }
        }
        // The walk saw each step from both sides, a rem away at most.
        for (const [which, step] of Object.entries(STEPS)) {
          expect(
            columns.some((c) => c > step && c <= step + 1),
            `${locale}: a column just over the ${which} step (${step}rem) was measured`,
          ).toBe(true);
          expect(
            columns.some((c) => c <= step && c > step - 1),
            `${locale}: a column just under the ${which} step (${step}rem) was measured`,
          ).toBe(true);
        }
      } finally {
        await stopApp(app);
      }
    } finally {
      media.close();
    }
  });
}
