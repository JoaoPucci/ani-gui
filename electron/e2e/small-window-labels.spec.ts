/**
 * At a small window the player's page cuts no label mid-word, in any
 * locale: the "Now playing" flag on the playing episode's card, and
 * the show's title in the topbar's breadcrumb.
 *
 * The flag. The strip under the player shows five episode cards to a
 * row, and the playing one carries a flag on its thumbnail: a dot and
 * the words. A thumbnail is a fifth of the column under the player,
 * and that column takes its width from the window's height as well as
 * its width, (height − 300) × 16/9: 533px at the smallest window the
 * app opens (electron/lib/app-window.cjs), which makes a thumbnail
 * 97px. The flag was a pill pinned to the thumbnail's end, so words
 * wider than the thumbnail ran out past its start and were cut there:
 * "ODUCCIÓN" in Spanish, "SSISTINDO" over "GORA" in Portuguese. Now the words
 * show where they fit on one line beside the dot, and the dot shows
 * alone, in a round pill, where they do not.
 *
 * The breadcrumb. The topbar holds the trail (Home · the show · the
 * episode), the search pill and the window's buttons. The trail is the
 * one that gives way, by its longest label, the show's title; the
 * search pill was meant to give way first, down to its narrowest, but
 * a text field is twenty characters wide whatever it says, so its
 * narrowest was 350px and more, and at 960 wide the title was left
 * "Fr…" in Russian, whose other labels are the longest. Now an idle,
 * empty field is as wide as its placeholder, and the title has the
 * rest.
 *
 * Layout is the subject, so this runs in the packaged app's Chromium,
 * in each locale the app ships (read from the frontend's inlang
 * project, so a locale added there is walked here), over windows from
 * the smallest up: 960 wide at growing heights, which widen the column
 * under the player, then wider ones, a common laptop size and a
 * full-HD one. Each window is walked twice, the second time
 * with the labels set wider, as a wider face than this machine's would
 * draw them. At every window:
 *
 *   the flag
 *   - shows its words exactly when their pill fits the thumbnail's
 *     room, whole, on one line, inside the thumbnail, over the dot's
 *     pill;
 *   - otherwise shows the dot's pill alone, round, inside the
 *     thumbnail, with the words' pill nowhere it could be drawn;
 *   - and either way the card is named with the words, and the dot
 *     carries them as its tooltip.
 *   At the smallest window that is the dot in every locale, and at the
 *   full-HD one the words in every locale, so both are seen.
 *
 *   the rest of the card row
 *   - every card's number and length line and its title keep to the
 *     card: nothing in them is wider than its box.
 *
 *   the topbar
 *   - the show's title keeps at least TITLE_ROOM_REM of the row, or
 *     all its own cap allows where that is less;
 *   - a label that is cut is cut with an ellipsis, on one line, and
 *     carries its whole text as its `title` exactly while it is cut;
 *     no label but the title is cut;
 *   - the search field's placeholder is whole;
 *   - the trail, the search pill and what follows them sit in that
 *     order without overlapping, inside the window, and the page does
 *     not scroll sideways.
 *
 * The search pill in use, at the smallest window, at one where the
 * pill's floor is the widest thing about it, and at one with room:
 *   - focused, it is never narrower than 22rem, the least it was
 *     before, or than a narrow window can spare (100vw less 44rem), so
 *     the results under it have their room, the trail's labels theirs
 *     and the title its own;
 *   - left holding a query, short or longer than any field, the title
 *     keeps the same room as beside an empty one, and the pill is as
 *     wide for the long query as for the short;
 *   - and the playing card offers no play glyph under the mouse, where
 *     its flag is.
 *
 * A show opened from a search: the trail names the search between Home
 * and the show, and the field still holds the query. On the show's
 * page, at the smallest window, the title keeps its room, the other
 * labels are whole, and focusing the field cuts no label but the
 * title, which keeps its room. Then a page whose trail is short
 * (Settings): its widest label shows whole, and carries no tooltip.
 *
 * And the wrapped pill draws nothing. With motion on, at points along
 * the ring's beat, the playing card's thumbnail is the same picture
 * with the words' pill there as with it taken out of the drawing,
 * where the dot shows alone (at the window whose thumbnail is tallest
 * among those); where the words show, taking it out changes the
 * picture, so the comparison can tell.
 *
 * What it does not see: a row that holds more than the trail, the
 * search pill and the window's buttons. An update badge, a download's
 * button and a signed-in account's chip each sit between the pill and
 * the buttons when there is one, and each takes room from the title
 * that is not measured here. Nor a face wider than the stand-in. At
 * the smallest window that row leaves the title no room:
 * docs/deferred-work.md, "A crowded top bar leaves the show's title no
 * room at the smallest window".
 *
 * Every API request is stubbed, but for the player's play and stream,
 * which run on the backend's replay of a seeded row (see real-play.ts).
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
  cardLinesAnswer,
  launchPackagedApp,
  packagedBinary,
  stopApp,
} from "./launch";
import {
  playFromContinue,
  routeRealPlay,
  writeReplayConfig,
} from "./real-play";
import { answer } from "./stubs";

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

/** A message of the frontend's, in `locale`. */
function message(locale: string, namespace: string, key: string): string {
  const file = path.join(
    __dirname,
    "..",
    "..",
    "frontend",
    "messages",
    locale,
    `${namespace}.json`,
  );
  const text = (
    JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>
  )[key];
  if (typeof text !== "string")
    throw new Error(`${locale}/${namespace}.json has no ${key}`);
  return text;
}

/** The smallest window the app opens, and the largest walked: the dot
 *  alone at the one and the words at the other, in every locale. */
const SMALLEST = [960, 600] as const;
const LARGEST = [1920, 1080] as const;

/** The windows walked. The column under the player is
 *  (height − 300) × 16/9 wide while the window is wide enough for that:
 *  533px at the smallest, 697px at most at 960 wide, 889px at 1280×800
 *  and 1360px, its most, at full HD. A thumbnail is a fifth of it, less
 *  the gaps. */
const WINDOWS = [
  SMALLEST,
  [960, 620],
  [960, 640],
  [960, 660],
  [960, 676],
  [960, 680],
  [960, 760],
  [1060, 744],
  [1120, 774],
  [1120, 780],
  [1280, 800],
  [1366, 768],
  [1440, 900],
  LARGEST,
] as const;

/** How much of the row the show's title keeps, in rem, where it is
 *  longer than that. */
const TITLE_ROOM_REM = 6;

/** The search pill's width while focused, in rem, and what a window
 *  keeps back from it where it is too narrow for that (`.topbar-search`
 *  in the layout: `min(22rem, 100vw - 44rem)`). */
const SEARCH_IN_USE_REM = 22;
const SEARCH_WINDOW_REST_REM = 44;

/** A walked window with 44rem and 22rem to spare, where an idle pill
 *  is narrower than 22rem: the focused pill is its floor there. */
const IN_USE_FLOOR = [1060, 744] as const;

/** A query longer than any field the walk meets. */
const LONG_QUERY = "frieren beyond journey's end season two";

/** A title longer than the breadcrumb shows whole at any window. */
const TITLE = "Frieren: Beyond Journey's End";

const show = {
  ...continueKitsuMatch,
  canonical_title: TITLE,
  english_title: TITLE,
  titles: { en_jp: TITLE },
  status: "finished",
  episode_count: 12,
};
const episodes = Array.from({ length: 12 }, (_, i) => ({
  ...continueKitsuEpisode6,
  id: `ep-${i + 1}`,
  number: i + 1,
  relative_number: i + 1,
  canonical_title: `Episode ${i + 1}`,
  length: 24,
}));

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
  await settle(page);
}

/** Two frames, so what was just changed is laid out. */
function settle(page: Page) {
  return page.evaluate(
    () =>
      new Promise<void>((r) =>
        requestAnimationFrame(() => requestAnimationFrame(() => r())),
      ),
  );
}

/** Holds every animation on the playing card (its own and its parts',
 *  the dot's pulse and the pill's ring among them) at `beat` of its
 *  cycle. Answers how many it held. */
function holdBeat(page: Page, beat: number) {
  return page.evaluate((at) => {
    const card = document.querySelector(".ep-row .ep-card-current");
    const running = card?.getAnimations({ subtree: true }) ?? [];
    for (const animation of running) {
      const cycle = Number(animation.effect?.getComputedTiming().duration);
      animation.pause();
      animation.currentTime = Number.isFinite(cycle) ? cycle * at : 0;
    }
    return running.length;
  }, beat);
}

/** Takes the words' pill out of the drawing, or puts it back: a
 *  constructed sheet, as the window's policy refuses inline style. */
async function wordsDrawn(page: Page, drawn: boolean) {
  await page.evaluate((show) => {
    const w = window as unknown as { __noWords?: CSSStyleSheet };
    if (!w.__noWords) {
      w.__noWords = new CSSStyleSheet();
      w.__noWords.replaceSync(
        ".ep-card-thumb-flag-words { visibility: hidden !important; }",
      );
    }
    const others = document.adoptedStyleSheets.filter(
      (sheet) => sheet !== w.__noWords,
    );
    document.adoptedStyleSheets = show ? others : [...others, w.__noWords];
  }, drawn);
}

/** Sets the walked labels wider, or back. How wide they are depends on
 *  the face the system gives the text, and the app ships none: with
 *  DejaVu as the only face on the machine, the flag's words come out a
 *  tenth wider than in Noto Sans (the Spanish pill 186px against
 *  169px) and the search field's placeholder as much (126px against
 *  115px). Space between letters is the stand-in for such a face on a
 *  machine without one: twelve hundredths of an em on the flag's
 *  words, whose capitals DejaVu widens most, and six on the rest,
 *  which adds more to each than DejaVu does. A face wider than that by
 *  more is not covered. It is added to each label's own spacing, as a
 *  constructed sheet (the window's policy refuses inline style). The
 *  walk checks that it reached the words: they come out wider than in
 *  the plain walk. */
async function widerLetters(page: Page, wider: boolean) {
  await page.evaluate((wider) => {
    const doc = document as Document & { labelsWiderLetters?: CSSStyleSheet };
    const sheets = document.adoptedStyleSheets.filter(
      (s) => s !== doc.labelsWiderLetters,
    );
    if (wider) {
      doc.labelsWiderLetters ??= new CSSStyleSheet();
      doc.labelsWiderLetters.replaceSync(
        [
          // `!important`: the page's own rules for these carry their
          // component's class as well, and would win over a plain rule.
          ".ep-card-thumb-flag-words { letter-spacing: calc(var(--tracking-micro) + 0.12em) !important; }",
          ".ep-card-foot-row { letter-spacing: 0.2em !important; }",
          ".ep-card-foot-len, .ep-card-foot-title { letter-spacing: 0.06em !important; }",
          ".crumbs ol { letter-spacing: calc(var(--tracking-meta) + 0.06em) !important; }",
          ".topbar-search input { letter-spacing: 0.06em !important; }",
        ].join("\n"),
      );
      sheets.push(doc.labelsWiderLetters);
    }
    document.adoptedStyleSheets = sheets;
  }, wider);
  await settle(page);
}

/** Serves the caption fixtures: the stream the player plays. */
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

/** The player's page on episode 6 of the show, in `locale`, handed to
 *  `walk`. */
async function onThePlayer(
  locale: string,
  walk: (page: Page) => Promise<void>,
) {
  const media = await mediaServer();
  try {
    const profile = fs.mkdtempSync(
      path.join(os.tmpdir(), "ani-gui-small-window-"),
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
      // Still: the dot's pulse scales it, and a measure taken mid-beat
      // would read a size it does not rest at.
      await page.emulateMedia({ reducedMotion: "reduce" });
      const play = await routeRealPlay(page, {
        profile,
        settings: { locale, use_custom_player_controls: true },
        stream: {
          upstreamUrl: `${media.origin}/master.m3u8`,
          mediaKind: "hls",
        },
        show: { match: show, episode: episodes[5] },
      });
      await page.route("**/api/**", async (r) => {
        const p = new URL(r.request().url()).pathname;
        const json = (body: unknown) =>
          answer(r, {
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(body),
          });
        if (p === "/api/history/card-lines")
          return json(cardLinesAnswer(r.request().postDataJSON()));
        if (p.startsWith("/api/kitsu/episodes/")) return json(episodes);
        // The topbar's live results, and the search page's own.
        if (p === "/api/kitsu/search") return json([show]);
        if (p === "/api/kitsu/search/page")
          return json({ hits: [show], next_offset: null });
        // Settings asks where each player's program is installed:
        // nowhere, here.
        if (p === "/api/external-player/standard") {
          const kind = new URL(r.request().url()).searchParams.get("kind");
          return json({
            name: kind === "custom" ? null : kind,
            path: null,
            supported: kind !== "iina",
          });
        }
        return r.fallback();
      });
      const url = page.url();
      await page
        .waitForLoadState("networkidle", { timeout: 5_000 })
        .catch(() => {});
      await page.goto("about:blank");
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await sizeViewport(page, 1280, 800);
      await playFromContinue(page, play);
      await expect(page.locator(".now-playing .np-show")).toHaveText(TITLE, {
        timeout: 30_000,
      });
      await expect(page.locator(".ep-row .ep-card-current")).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.locator(".ep-row > li")).toHaveCount(5);
      await walk(page);
    } finally {
      await stopApp(app);
    }
  } finally {
    media.close();
  }
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

/** The playing card's flag and the row's cards, measured in one frame
 *  with the row scrolled to the middle of the window. */
function readCards(page: Page) {
  return page.evaluate(() => {
    const box = (el: Element): Box => {
      const r = el.getBoundingClientRect();
      return {
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      };
    };
    type Box = {
      left: number;
      right: number;
      top: number;
      bottom: number;
      width: number;
      height: number;
    };
    document.querySelector(".ep-row")?.scrollIntoView({ block: "center" });
    const card = document.querySelector(".ep-row .ep-card-current");
    const thumb = card?.querySelector(".ep-card-thumb");
    const strip = card?.querySelector(".ep-card-thumb-flag");
    const words = strip?.querySelector(".ep-card-thumb-flag-words");
    const dot = strip?.querySelector(".ep-card-thumb-flag-dot");
    const flag =
      thumb && strip && words && dot
        ? (() => {
            const text = document.createRange();
            text.selectNodeContents(words);
            const d = box(dot);
            const under = document.elementFromPoint(
              (d.left + d.right) / 2,
              (d.top + d.bottom) / 2,
            );
            const style = getComputedStyle(strip);
            // How a pill is drawn: its edge, and what fills it.
            const drawn = (el: Element) => {
              const s = getComputedStyle(el);
              return {
                edge: Number.parseFloat(s.borderTopWidth) || 0,
                edgeColour: s.borderTopColor,
                fill: s.backgroundColor,
                picture: s.backgroundImage,
              };
            };
            return {
              wordsDrawn: drawn(words),
              dotDrawn: drawn(dot),
              thumb: box(thumb),
              strip: box(strip),
              words: box(words),
              text: box(text as unknown as Element),
              dot: d,
              // What a click on the middle of the dot's pill lands on.
              overDot:
                under === dot ? "dot" : under === words ? "words" : "neither",
              said: (words.textContent ?? "").trim(),
              tooltip: dot.getAttribute("title"),
              clipMargin: Number.parseFloat(style.overflowClipMargin) || 0,
              hidden: words.closest('[aria-hidden="true"]') !== null,
            };
          })()
        : null;
    const cards = [...document.querySelectorAll(".ep-row > li")].map((li) => {
      const fits = (selector: string) => {
        const el = li.querySelector<HTMLElement>(selector);
        if (!el) return null;
        const text = document.createRange();
        text.selectNodeContents(el);
        const t = text.getBoundingClientRect();
        const c = li.getBoundingClientRect();
        return {
          // Not wider than its box, and inside the card.
          overflows: el.scrollWidth > el.clientWidth + 1,
          inside: t.left >= c.left - 0.5 && t.right <= c.right + 0.5,
          width: t.width,
        };
      };
      return {
        number: fits(".ep-card-foot-num"),
        row: fits(".ep-card-foot-row"),
        title: fits(".ep-card-foot-title"),
      };
    });
    return {
      window: [window.innerWidth, window.innerHeight],
      rem: Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      ),
      flag,
      cards,
    };
  });
}

/** The topbar's row, measured in one frame. */
function readTopbar(page: Page) {
  return page.evaluate(() => {
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, width: r.width };
    };
    const bar = document.querySelector(".topbar");
    const crumbs = bar?.querySelector(".crumbs");
    const search = bar?.querySelector(".topbar-search");
    const input = search?.querySelector("input");
    if (!bar || !crumbs || !search || !input) return null;
    const labels = [...crumbs.querySelectorAll("ol > li:not(.sep)")].map(
      (li) => {
        const label =
          li.querySelector<HTMLElement>("a, span") ?? (li as HTMLElement);
        const text = document.createRange();
        text.selectNodeContents(label);
        const style = getComputedStyle(label);
        return {
          text: (label.textContent ?? "").trim(),
          yields: li.classList.contains("yields"),
          shown: label.getBoundingClientRect().width,
          // As wide as the label's box could get: its own cap, in px.
          cap: Number.parseFloat(style.maxInlineSize),
          cut: label.scrollWidth > label.clientWidth,
          ellipsis:
            style.textOverflow === "ellipsis" &&
            style.whiteSpace === "nowrap" &&
            style.overflowX === "hidden",
          lines: Math.round(
            label.getBoundingClientRect().height /
              Number.parseFloat(style.lineHeight) || 1,
          ),
          tooltip: label.getAttribute("title"),
        };
      },
    );
    // The placeholder's width as the field draws it: its own face,
    // weight and spacing.
    const field = getComputedStyle(input);
    const hint = getComputedStyle(input, "::placeholder");
    const pen = document.createElement("canvas").getContext("2d")!;
    pen.font = `${hint.fontStyle} ${hint.fontWeight} ${field.fontSize} ${field.fontFamily}`;
    const spacing = Number.parseFloat(field.letterSpacing) || 0;
    const placeholder =
      pen.measureText(input.placeholder).width +
      spacing * input.placeholder.length;
    // What follows the search pill in the row, as far as the window's
    // own buttons: whatever has a box.
    const after = [...bar.children]
      .slice([...bar.children].indexOf(search) + 1)
      .map((el) => box(el))
      .filter((b) => b.width > 0);
    return {
      window: window.innerWidth,
      rem: Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      ),
      bar: box(bar),
      crumbs: box(crumbs),
      labels,
      search: box(search),
      field: {
        width: input.clientWidth,
        placeholder,
        words: input.placeholder,
        value: input.value,
      },
      after,
      scrolls:
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    };
  });
}

type Topbar = NonNullable<Awaited<ReturnType<typeof readTopbar>>>;

/** Every label on one line and cut, if at all, with an ellipsis; none
 *  but the one that gives way cut at all. */
function expectLabels(bar: Topbar, at: string) {
  for (const label of bar.labels) {
    expect(label.lines, `${at}: "${label.text}" is on one line`).toBe(1);
    expect(
      label.ellipsis,
      `${at}: "${label.text}" would be cut with an ellipsis`,
    ).toBe(true);
    if (!label.yields) {
      expect(label.cut, `${at}: "${label.text}" is whole`).toBe(false);
    }
    expect(
      label.tooltip,
      `${at}: "${label.text}" carries its text as a tooltip exactly while it is cut`,
    ).toBe(label.cut ? label.text : null);
  }
}

/** The label that gives way keeps its room: TITLE_ROOM_REM of the row,
 *  or all its own cap allows where that is less. */
function expectTitleRoom(bar: Topbar, at: string) {
  const title = bar.labels.find((l) => l.yields);
  expect(title, `${at}: a label gives way`).toBeDefined();
  if (!title) return;
  expect(
    title.shown,
    `${at}: the title shows ${title.shown.toFixed(1)}px (the search pill takes ${bar.search.width.toFixed(1)}px)`,
  ).toBeGreaterThanOrEqual(Math.min(TITLE_ROOM_REM * bar.rem, title.cap) - 0.5);
}

/** The trail, the search pill and what follows it in that order,
 *  apart, inside the window, and the page not scrolling sideways. */
function expectApart(bar: Topbar, at: string, width: number) {
  expect(
    bar.crumbs.right,
    `${at}: the trail ends before the search pill`,
  ).toBeLessThanOrEqual(bar.search.left + 0.5);
  let edge = bar.search.right;
  expect(
    bar.after.length,
    `${at}: the window's buttons follow the search pill`,
  ).toBeGreaterThan(0);
  for (const [i, next] of bar.after.entries()) {
    expect(
      next.left,
      `${at}: item ${i + 1} after the search pill starts after it`,
    ).toBeGreaterThanOrEqual(edge - 0.5);
    edge = next.right;
  }
  expect(edge, `${at}: the row ends inside the window`).toBeLessThanOrEqual(
    width + 0.5,
  );
  expect(bar.scrolls, `${at}: the page does not scroll sideways`).toBe(false);
}

/** Every window, in the face the machine gives, then with the labels
 *  set wider. */
const WALK = [false, true].flatMap((wider) =>
  WINDOWS.map(([width, height]) => [width, height, wider] as const),
);

for (const locale of LOCALES) {
  test(`the playing card's flag shows its words whole or its dot alone, at every window (${locale})`, async () => {
    test.setTimeout(240_000);
    await onThePlayer(locale, async (page) => {
      const words = message(locale, "play", "episode_now_playing");
      const plain = new Map<string, number>();
      const seen = { words: 0, dot: 0 };
      // The window with the tallest thumbnail among those that showed
      // the dot alone in the machine's own face.
      let tallestDot: readonly [number, number] | null = null;
      let tallest = 0;
      for (const [width, height, wider] of WALK) {
        await widerLetters(page, wider);
        await sizeViewport(page, width, height);
        // Off the cards: a hovered card lifts.
        await page.mouse.move(2, height - 2);
        await settle(page);
        const read = await readCards(page);
        const face = wider ? ", wider letters" : "";
        const at = `${locale}, ${width}×${height}${face}`;
        expect(read.window, `${at}: measured at the window asked for`).toEqual([
          width,
          height,
        ]);
        const flag = read.flag;
        expect(
          flag,
          `${at}: the playing card carries the flag, its dot and its words`,
        ).not.toBeNull();
        if (!flag) continue;

        // The second walk is a wider one: the spacing reached the words.
        const key = `${width}×${height}`;
        if (wider) {
          expect(
            flag.words.width,
            `${at}: the words are wider than in the plain walk`,
          ).toBeGreaterThan(plain.get(key)! + 2);
        } else {
          plain.set(key, flag.words.width);
        }

        // Said, whichever shows: in the card's name, and under the
        // mouse on the dot.
        expect(flag.said, `${at}: the words`).toBe(words);
        expect(flag.tooltip, `${at}: the dot's tooltip`).toBe(words);
        expect(
          flag.hidden,
          `${at}: the words are not hidden from a screen reader`,
        ).toBe(false);

        // The strip is the thumbnail's width less a margin each side.
        const room = flag.strip.width;
        expect(
          flag.strip.left,
          `${at}: the strip starts inside the thumbnail`,
        ).toBeGreaterThan(flag.thumb.left);
        expect(
          flag.strip.right,
          `${at}: the strip ends inside the thumbnail`,
        ).toBeLessThan(flag.thumb.right);

        const shown = Math.abs(flag.words.top - flag.strip.top) < 1;
        // Within a pixel of the room the two answers can differ by
        // rounding; anywhere else the words show exactly when they fit.
        if (Math.abs(flag.words.width - room) >= 1) {
          expect(
            shown,
            `${at}: the words show exactly when their pill (${flag.words.width.toFixed(1)}px) fits the room (${room.toFixed(1)}px)`,
          ).toBe(flag.words.width < room);
        }

        // The dot's pill, always in its place: round, at the strip's end.
        expect(
          Math.abs(flag.dot.width - flag.dot.height),
          `${at}: the dot's pill is round`,
        ).toBeLessThan(0.5);
        expect(
          Math.abs(flag.dot.right - flag.strip.right),
          `${at}: the dot's pill ends the strip`,
        ).toBeLessThan(0.5);
        expect(
          Math.abs(flag.dot.top - flag.strip.top),
          `${at}: the dot's pill is on the strip`,
        ).toBeLessThan(0.5);

        if (shown) {
          seen.words += 1;
          expect(
            flag.words.left,
            `${at}: the words' pill starts inside the strip`,
          ).toBeGreaterThanOrEqual(flag.strip.left - 0.5);
          expect(
            Math.abs(flag.words.right - flag.strip.right),
            `${at}: and ends it`,
          ).toBeLessThan(0.5);
          expect(
            Math.abs(flag.words.height - flag.strip.height),
            `${at}: the words' pill is one line tall`,
          ).toBeLessThan(0.5);
          // The words themselves, whole inside their pill.
          expect(
            flag.text.left,
            `${at}: the words start inside their pill`,
          ).toBeGreaterThan(flag.words.left);
          expect(
            flag.text.right,
            `${at}: the words end inside their pill`,
          ).toBeLessThan(flag.words.right);
          expect(flag.overDot, `${at}: the words' pill covers the dot's`).toBe(
            "words",
          );
        } else {
          seen.dot += 1;
          const tall = flag.thumb.bottom - flag.thumb.top;
          if (!wider && tall > tallest) {
            tallest = tall;
            tallestDot = [width, height];
          }
          // Wrapped under the strip, past what the clip leaves drawn.
          expect(
            flag.words.top,
            `${at}: the words' pill is clear of the strip and its margin`,
          ).toBeGreaterThan(flag.strip.bottom + flag.clipMargin);
          expect(flag.overDot, `${at}: the dot's pill is what shows`).toBe(
            "dot",
          );
        }

        // The two ends of the walk, whatever the face: too narrow for
        // any locale's words, and wide enough for every locale's.
        if (width === SMALLEST[0] && height === SMALLEST[1]) {
          expect(shown, `${at}: the dot alone at the smallest window`).toBe(
            false,
          );
        }
        if (width === LARGEST[0] && height === LARGEST[1]) {
          expect(shown, `${at}: the words at the largest window`).toBe(true);
        }

        // The card is named with the words whether they show or not.
        await expect(
          page.locator(".ep-row .ep-card-current"),
          `${at}: the playing card's name`,
        ).toHaveAccessibleName(
          new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"),
        );

        // The rest of the row: no card's lines are wider than their box.
        expect(read.cards, `${at}: five cards`).toHaveLength(5);
        for (const [i, lines] of read.cards.entries()) {
          for (const [what, line] of Object.entries(lines)) {
            expect(line, `${at}: card ${i + 1} has its ${what}`).not.toBeNull();
            if (!line) continue;
            expect(
              line.overflows,
              `${at}: card ${i + 1}, its ${what} fits its box`,
            ).toBe(false);
            expect(
              line.inside,
              `${at}: card ${i + 1}, its ${what} is inside the card`,
            ).toBe(true);
          }
        }
      }
      expect(seen.words, `${locale}: the walk saw the words`).toBeGreaterThan(
        0,
      );
      expect(seen.dot, `${locale}: the walk saw the dot alone`).toBeGreaterThan(
        0,
      );

      // The wrapped pill draws nothing: not itself, not its ring, not
      // its share of the glow. With motion on and every animation on
      // the card held at a point of its beat, the thumbnail is the
      // same picture with the words' pill as without it. At the window
      // whose thumbnail was tallest among those that showed the dot
      // alone: the wrapped pill starts 72px under the thumbnail's top,
      // so the taller the thumbnail the more of the pill it would show
      // if the strip did not clip it (most of it in Spanish and
      // Portuguese, whose dot shows up to 1280×800, a sliver in
      // English and Russian).
      await widerLetters(page, false);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const thumb = page.locator(".ep-row .ep-card-current .ep-card-thumb");
      for (const [where, [width, height]] of [
        ["dot", tallestDot!],
        ["words", LARGEST],
      ] as const) {
        await sizeViewport(page, width, height);
        await page.mouse.move(2, height - 2);
        for (const beat of [0.125, 0.25, 0.375, 0.5]) {
          const at = `${locale}, ${width}×${height}, ${beat} of the beat`;
          const held = await holdBeat(page, beat);
          expect(held, `${at}: the card's animations, held`).toBeGreaterThan(0);
          await settle(page);
          const withPill = await thumb.screenshot();
          expect(
            Buffer.compare(withPill, await thumb.screenshot()),
            `${at}: the picture holds still`,
          ).toBe(0);
          await wordsDrawn(page, false);
          await settle(page);
          const without = await thumb.screenshot();
          await wordsDrawn(page, true);
          if (where === "dot") {
            expect(
              Buffer.compare(withPill, without),
              `${at}: the wrapped pill draws nothing on the thumbnail`,
            ).toBe(0);
          } else {
            expect(
              Buffer.compare(withPill, without),
              `${at}: taking the shown pill out changes the picture`,
            ).not.toBe(0);
          }
        }
      }

      // A forced-colours theme (a Windows contrast theme) drops a fill,
      // which would leave the round pill a bare dot on the picture:
      // there whichever pill shows has an edge, in a colour that is not
      // its fill's. At the walk's two ends, the dot alone and the words.
      await widerLetters(page, false);
      await page.emulateMedia({
        reducedMotion: "reduce",
        forcedColors: "active",
      });
      for (const [width, height] of [SMALLEST, LARGEST]) {
        await sizeViewport(page, width, height);
        await page.mouse.move(2, height - 2);
        await settle(page);
        const flag = (await readCards(page)).flag;
        const at = `${locale}, ${width}×${height}, forced colours`;
        expect(flag, `${at}: the flag`).not.toBeNull();
        if (!flag) continue;
        const shown = Math.abs(flag.words.top - flag.strip.top) < 1;
        expect(shown, `${at}: the words show at the largest window only`).toBe(
          width === LARGEST[0],
        );
        expect(flag.overDot, `${at}: what shows`).toBe(shown ? "words" : "dot");
        const pill = shown ? flag.wordsDrawn : flag.dotDrawn;
        expect(pill.edge, `${at}: the pill has an edge`).toBeGreaterThanOrEqual(
          1,
        );
        expect(
          pill.edgeColour,
          `${at}: the edge is not the fill's colour`,
        ).not.toBe(pill.fill);
        expect(pill.picture, `${at}: no gradient under it`).toBe("none");
        if (shown) {
          expect(
            flag.text.left,
            `${at}: the words start inside their pill`,
          ).toBeGreaterThan(flag.words.left);
          expect(
            flag.text.right,
            `${at}: the words end inside their pill`,
          ).toBeLessThan(flag.words.right);
          expect(
            flag.words.left,
            `${at}: the words' pill starts inside the strip`,
          ).toBeGreaterThanOrEqual(flag.strip.left - 0.5);
        }
      }
    });
  });

  test(`the topbar keeps the show's title readable beside the search pill, at every window (${locale})`, async () => {
    test.setTimeout(240_000);
    await onThePlayer(locale, async (page) => {
      const plain = new Map<string, [number, number]>();
      for (const [width, height, wider] of WALK) {
        await widerLetters(page, wider);
        await sizeViewport(page, width, height);
        await page.mouse.move(2, height - 2);
        await settle(page);
        const bar = await readTopbar(page);
        const face = wider ? ", wider letters" : "";
        const at = `${locale}, ${width}×${height}${face}`;
        expect(
          bar,
          `${at}: the topbar, its trail and its search pill`,
        ).not.toBeNull();
        if (!bar) continue;
        expect(bar.window, `${at}: measured at the window asked for`).toBe(
          width,
        );

        // Home, the show, the episode: the show's title gives way.
        expect(
          bar.labels.map((l) => l.text)[1],
          `${at}: the trail names the show`,
        ).toBe(TITLE);
        expect(bar.labels, `${at}: three labels`).toHaveLength(3);
        const title = bar.labels[1];
        expect(
          title.yields,
          `${at}: the title is the label that gives way`,
        ).toBe(true);

        // The second walk is a wider one: the spacing reached the field
        // and the trail's labels (the two short ones, which never cut).
        const key = `${width}×${height}`;
        const short = bar.labels[0].shown + bar.labels[2].shown;
        if (wider) {
          expect(
            bar.field.placeholder,
            `${at}: the placeholder is wider than in the plain walk`,
          ).toBeGreaterThan(plain.get(key)![0] + 2);
          expect(
            short,
            `${at}: the trail's short labels are wider than in the plain walk`,
          ).toBeGreaterThan(plain.get(key)![1] + 2);
        } else {
          plain.set(key, [bar.field.placeholder, short]);
        }

        // The title keeps its room: TITLE_ROOM_REM of it, or all its
        // own cap allows where that is less.
        const floor = Math.min(TITLE_ROOM_REM * bar.rem, title.cap) - 0.5;
        expect(
          title.shown,
          `${at}: the title shows ${title.shown.toFixed(1)}px (the search pill takes ${bar.search.width.toFixed(1)}px)`,
        ).toBeGreaterThanOrEqual(floor);
        expect(
          title.tooltip,
          `${at}: the title's full text is on its tooltip`,
        ).toBe(TITLE);

        expectLabels(bar, at);

        // The idle, empty field shows its placeholder whole.
        expect(bar.field.value, `${at}: the field is empty`).toBe("");
        expect(
          bar.field.words.trim().length,
          `${at}: the field has a placeholder`,
        ).toBeGreaterThan(0);
        expect(
          bar.field.width,
          `${at}: the field (${bar.field.width}px) holds its placeholder "${bar.field.words}" (${bar.field.placeholder.toFixed(1)}px)`,
        ).toBeGreaterThanOrEqual(bar.field.placeholder - 1.5);

        // In order, apart, inside the window.
        expectApart(bar, at, width);
      }

      // The pill in use: at the smallest window, at one where its floor
      // is what holds it, and at one with room.
      const field = page.locator(".topbar-search input");
      for (const [width, height] of [
        SMALLEST,
        IN_USE_FLOOR,
        [1280, 800],
      ] as const) {
        const at = `${locale}, ${width}×${height}`;
        await widerLetters(page, false);
        await sizeViewport(page, width, height);
        await page.mouse.move(2, height - 2);
        await settle(page);
        const idle = (await readTopbar(page))!;
        const room = Math.min(
          SEARCH_IN_USE_REM * idle.rem,
          width - SEARCH_WINDOW_REST_REM * idle.rem,
        );

        // Focused: its floor, and the trail still in order beside it,
        // the title with its room, in each face.
        await field.focus();
        await settle(page);
        const focused = (await readTopbar(page))!;
        expect(
          Math.abs(focused.search.width - Math.max(room, idle.search.width)),
          `${at}: focused, the pill is ${focused.search.width.toFixed(1)}px wide`,
        ).toBeLessThan(1);
        if (width === IN_USE_FLOOR[0]) {
          // Here the floor is what holds the pill: idle it is narrower.
          expect(
            idle.search.width,
            `${at}: idle, the pill is narrower than its focused floor`,
          ).toBeLessThan(SEARCH_IN_USE_REM * idle.rem - 1);
          expect(
            Math.abs(focused.search.width - SEARCH_IN_USE_REM * idle.rem),
            `${at}: focused, the pill is ${SEARCH_IN_USE_REM}rem wide`,
          ).toBeLessThan(1);
        }
        expectLabels(focused, `${at}, focused`);
        expectApart(focused, `${at}, focused`, width);
        expectTitleRoom(focused, `${at}, focused`);
        await widerLetters(page, true);
        await settle(page);
        const focusedWider = (await readTopbar(page))!;
        expectLabels(focusedWider, `${at}, wider letters, focused`);
        expectApart(focusedWider, `${at}, wider letters, focused`, width);
        expectTitleRoom(focusedWider, `${at}, wider letters, focused`);
        await widerLetters(page, false);

        // Left holding a query, in each face: the title keeps the room
        // it has beside an empty field, whatever the query's length.
        for (const wider of [false, true]) {
          await widerLetters(page, wider);
          const face = wider ? ", wider letters" : "";
          const widths: number[] = [];
          for (const query of ["fr", LONG_QUERY]) {
            await field.fill(query);
            await field.blur();
            await page.mouse.move(2, height - 2);
            await settle(page);
            const left = (await readTopbar(page))!;
            const here = `${at}${face}, left holding "${query}"`;
            expect(left.field.value, `${here}: the field holds it`).toBe(query);
            const title = left.labels[1];
            expect(
              title.shown,
              `${here}: the title shows ${title.shown.toFixed(1)}px (the search pill takes ${left.search.width.toFixed(1)}px)`,
            ).toBeGreaterThanOrEqual(
              Math.min(TITLE_ROOM_REM * left.rem, title.cap) - 0.5,
            );
            expectLabels(left, here);
            expectApart(left, here, width);
            widths.push(left.search.width);
          }
          expect(
            Math.abs(widths[0] - widths[1]),
            `${at}${face}: the pill is as wide for a long query as for a short one`,
          ).toBeLessThan(1);
          const cut = await field.evaluate(
            (el: HTMLInputElement) =>
              el.scrollWidth > el.clientWidth &&
              getComputedStyle(el).textOverflow === "ellipsis",
          );
          if (width === SMALLEST[0]) {
            expect(
              cut,
              `${at}${face}: the long query ends in an ellipsis`,
            ).toBe(true);
          }
        }
        await widerLetters(page, false);
        await field.fill("");
        await field.blur();
        await settle(page);
        const back = (await readTopbar(page))!;
        expect(
          Math.abs(back.search.width - idle.search.width),
          `${at}: emptied and left, the pill is back to its idle width`,
        ).toBeLessThan(1);
      }

      // Under the mouse the playing card offers no play glyph: its flag
      // is where the glyph would come up.
      await sizeViewport(page, SMALLEST[0], SMALLEST[1]);
      await settle(page);
      const playing = page.locator(".ep-row .ep-card-current");
      await playing.scrollIntoViewIfNeeded();
      await playing.hover();
      await settle(page);
      expect(
        await playing.locator(".ep-card-thumb-play").isVisible(),
        `${locale}: the playing card's play glyph under the mouse`,
      ).toBe(false);
      // Another card's does come up, so the check above can tell.
      const other = page
        .locator(".ep-row .ep-card:not(.ep-card-current)")
        .first();
      await other.hover();
      await expect
        .poll(
          () =>
            other
              .locator(".ep-card-thumb-play")
              .evaluate((el) => getComputedStyle(el).opacity),
          { message: `${locale}: another card's play glyph under the mouse` },
        )
        .toBe("1");
      await page.mouse.move(2, SMALLEST[1] - 2);

      // A show opened from a search: the trail names the search, and
      // the field still holds the query.
      await field.fill("frieren");
      await field.press("Enter");
      await page.waitForURL(/\/search\?/);
      const hit = page.locator("a.card-link").first();
      await expect(hit).toBeVisible({ timeout: 30_000 });
      await hit.click();
      await page.waitForURL(/\/anime\//);
      await expect(page.locator(".crumbs li.yields")).toHaveText(TITLE, {
        timeout: 30_000,
      });
      for (const wider of [false, true]) {
        await widerLetters(page, wider);
        await sizeViewport(page, SMALLEST[0], SMALLEST[1]);
        await page.mouse.move(2, SMALLEST[1] - 2);
        await settle(page);
        const face = wider ? ", wider letters" : "";
        const at = `${locale}, ${SMALLEST[0]}×${SMALLEST[1]}${face}, a show opened from a search`;
        const from = (await readTopbar(page))!;
        expect(from.field.value, `${at}: the field holds the query`).toBe(
          "frieren",
        );
        expect(
          from.labels.map((l) => l.yields),
          `${at}: Home, the search, the show, which gives way`,
        ).toEqual([false, false, true]);
        const title = from.labels[2];
        expect(title.text, `${at}: the trail names the show`).toBe(TITLE);
        expect(
          title.shown,
          `${at}: the title shows ${title.shown.toFixed(1)}px (the search pill takes ${from.search.width.toFixed(1)}px)`,
        ).toBeGreaterThanOrEqual(
          Math.min(TITLE_ROOM_REM * from.rem, title.cap) - 0.5,
        );
        expectLabels(from, at);
        expectApart(from, at, SMALLEST[0]);
        await field.focus();
        await settle(page);
        const focused = (await readTopbar(page))!;
        expectLabels(focused, `${at}, focused`);
        expectApart(focused, `${at}, focused`, SMALLEST[0]);
        expectTitleRoom(focused, `${at}, focused`);
        await field.blur();
      }

      // A short trail: its widest label is the one that would give
      // way, and it shows whole, so it has no tooltip to repeat it.
      await widerLetters(page, false);
      await page.locator('.rail a[href$="/settings"]').click();
      await page.waitForURL(/\/settings/);
      await page.mouse.move(2, SMALLEST[1] - 2);
      await settle(page);
      const short = (await readTopbar(page))!;
      const here = `${locale}, ${SMALLEST[0]}×${SMALLEST[1]}, Settings`;
      expect(
        short.labels.map((l) => l.yields),
        `${here}: Home and the page, which would give way`,
      ).toEqual([false, true]);
      expect(short.labels[1].cut, `${here}: the page's label is whole`).toBe(
        false,
      );
      expectLabels(short, here);
    });
  });
}
