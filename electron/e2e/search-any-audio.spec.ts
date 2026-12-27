/**
 * The search page in Dub, in the packaged app, in each state of the
 * video sources' rollout switch: a show is shown when any audio has it.
 *
 * The Settings audio is Dub. Four shows are found: one with subtitles
 * and no dub, one with a dub and no subtitles, one with neither, all
 * finished, and one with neither that is still on air. Nothing is kept,
 * so each is checked: its subtitles first, its dub only after the
 * subtitles say no, and only of a finished show, the one show a dub
 * answer can change the card of. With the switch on every card stays
 * where it is and only the finished show neither audio has is dimmed
 * "No video"; the show on air, its dub not asked, carries no verdict.
 * With the switch off the released page leaves the finished show
 * neither audio has out, and keeps the others.
 *
 * The search, the availability check, its batch and seed, the warm
 * Home hands its rows to, the images, the settings, the history and
 * Home's rows are stubbed on the page, so the backend is asked none
 * of them. What else a page asks goes to the backend, which a test
 * launch lets reach no host. The switch is read from a flags file,
 * as on a real launch: signed by the test-run key to turn it on, none
 * to leave it off.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import { type ElectronApplication, type Page } from "@playwright/test";
import { expect, test } from "./policy-guard";
import { withColdLaunchRetry } from "../lib/cold-launch.cjs";
import fs, { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appInfo,
  defaultSettings,
  emptyHistory,
  topRated,
  trending,
} from "./fixtures/kitsu";
import { writeFlagsFile } from "./flags-file";
import {
  appWindow,
  cardLinesAnswer,
  launchPackagedApp,
  packagedBinary,
  stopApp,
  stopDeadApp,
} from "./launch";
import { answer } from "./stubs";

test.beforeAll(() => {
  if (!existsSync(packagedBinary)) {
    throw new Error(
      `prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`,
    );
  }
});

const SHOWS = [
  { id: "1", status: "finished", sub: true, dub: false },
  { id: "2", status: "finished", sub: false, dub: true },
  { id: "3", status: "finished", sub: false, dub: false },
  { id: "4", status: "current", sub: false, dub: false },
];

function show(s: (typeof SHOWS)[number]) {
  return {
    id: s.id,
    canonical_title: `Show ${s.id}`,
    slug: `show-${s.id}`,
    synopsis: null,
    start_date: "2019-01-01",
    end_date: null,
    episode_count: 12,
    average_rating: null,
    subtype: "TV",
    status: s.status,
    age_rating: null,
    popularity_rank: null,
    poster_image: null,
    cover_image: null,
  };
}

const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

/** The check's answer, in the shape the released check sends. */
const checked = (available: boolean) =>
  json({
    available,
    episode_count: available ? 12 : null,
    extra_episodes: [],
    episode_count_approximate: false,
    provider: null,
  });

async function launchOnce(
  on: boolean,
  checks: string[],
  onLaunch: (app: ElectronApplication) => void,
) {
  const tmp = fs.mkdtempSync(
    path.join(os.tmpdir(), "ani-gui-e2e-search-any-audio-"),
  );
  const flagsFile = on
    ? writeFlagsFile(tmp, { video_sources: true }, "test-run key")
    : undefined;
  const app = await launchPackagedApp(
    {
      ...process.env,
      HOME: tmp,
      XDG_STATE_HOME: path.join(tmp, "state"),
      XDG_CONFIG_HOME: path.join(tmp, "config"),
      XDG_CACHE_HOME: path.join(tmp, "cache"),
      XDG_DATA_HOME: path.join(tmp, "data"),
      ANI_GUI_UNATTENDED: "1",
    },
    { profile: tmp, ...(flagsFile ? { flagsFile } : {}) },
  );
  onLaunch(app);
  const page = await appWindow(app);
  let routed: () => void = () => {};
  let live: Promise<void> = Promise.resolve();
  await page.route("**/api/**", async (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p.endsWith("/api/app-info")) return answer(r, json(appInfo));
    if (p.endsWith("/api/settings"))
      return answer(r, json({ ...defaultSettings, mode: "dub" }));
    if (p.endsWith("/api/availability/warm")) return answer(r, { status: 202 });
    if (p.endsWith("/api/availability/seed")) return answer(r, { status: 204 });
    if (p.endsWith("/api/history")) return answer(r, json(emptyHistory));
    if (p.endsWith("/api/history/card-lines")) {
      return answer(r, json(cardLinesAnswer(r.request().postDataJSON())));
    }
    if (p.endsWith("/api/kitsu/trending-anilist"))
      return answer(r, json(trending));
    if (p.endsWith("/api/kitsu/top-rated")) {
      routed();
      return answer(r, json(topRated));
    }
    if (p.endsWith("/api/kitsu/search")) return answer(r, json([]));
    if (p.includes("/api/image")) return answer(r, { status: 503 });
    if (p.endsWith("/api/availability/batch")) {
      return answer(r, json({ cached: {}, playable_episode_counts: {} }));
    }
    if (p.endsWith("/api/availability")) {
      const { kitsu_id, mode } = r.request().postDataJSON() as {
        kitsu_id: string;
        mode: string;
      };
      const s = SHOWS.find((x) => x.id === kitsu_id);
      if (!s) return answer(r, checked(true));
      checks.push(`${kitsu_id} ${mode}`);
      return answer(r, checked(mode === "dub" ? s.dub : s.sub));
    }
    if (p.endsWith("/api/kitsu/search/page")) {
      return answer(r, json({ hits: SHOWS.map(show), next_offset: null }));
    }
    return r.fallback();
  });
  await page.waitForURL((u) => u.protocol !== "about:");
  const home = page.url();
  await page.goto("about:blank");
  live = new Promise<void>((resolve) => (routed = resolve));
  await page.goto(home, { waitUntil: "domcontentloaded" });
  await live;
  return { app, page };
}

async function launch(on: boolean, checks: string[]) {
  let pending: ElectronApplication | null = null;
  return withColdLaunchRetry(
    async () => {
      checks.length = 0;
      const launched = await launchOnce(on, checks, (app) => {
        pending = app;
      });
      pending = null;
      return launched;
    },
    {
      cleanup: async () => {
        const dead = pending as ElectronApplication | null;
        pending = null;
        if (dead) await stopDeadApp(dead);
      },
    },
  );
}

const card = (page: Page, id: string) =>
  page.locator(`li.card[data-card-id="${id}"]`);

async function search(page: Page) {
  const field = page.getByRole("searchbox");
  await field.fill("audio");
  await field.press("Enter");
}

/** Each show's checks, in the order they were asked. */
const checksOf = (checks: string[], id: string) =>
  checks
    .filter((c) => c.startsWith(`${id} `))
    .map((c) => c.slice(id.length + 1));

function expectAskedInTurn(checks: string[]) {
  expect(checksOf(checks, "1")).toEqual(["sub"]);
  expect(checksOf(checks, "2")).toEqual(["sub", "dub"]);
  expect(checksOf(checks, "3")).toEqual(["sub", "dub"]);
  expect(checksOf(checks, "4")).toEqual(["sub"]);
}

test("video_sources on, Dub: only a finished show neither audio has is dimmed", async () => {
  const checks: string[] = [];
  const { app, page } = await launch(true, checks);
  try {
    await search(page);
    await expect(page.locator("li.card")).toHaveCount(4);
    await expect(card(page, "1")).toHaveAttribute("data-verdict", "yes");
    await expect(card(page, "2")).toHaveAttribute("data-verdict", "yes");
    await expect(card(page, "3")).toHaveAttribute("data-verdict", "no");
    await expect.poll(() => checks.length).toBe(6);
    await expect(card(page, "4")).not.toHaveAttribute("data-verdict");
    await expect(card(page, "3")).toHaveClass(/card-no-video/);
    await expect(card(page, "1")).not.toHaveClass(/card-no-video/);
    await expect(card(page, "2")).not.toHaveClass(/card-no-video/);
    await expect(card(page, "4")).not.toHaveClass(/card-no-video/);
    expectAskedInTurn(checks);
  } finally {
    await stopApp(app);
  }
});

test("video_sources off, Dub: the released page leaves out only a finished show neither audio has", async () => {
  const checks: string[] = [];
  const { app, page } = await launch(false, checks);
  try {
    await search(page);
    await expect(card(page, "3")).toHaveCount(0);
    await expect(page.locator("li.card")).toHaveCount(3);
    await expect(card(page, "1")).toHaveCount(1);
    await expect(card(page, "2")).toHaveCount(1);
    await expect(card(page, "4")).toHaveCount(1);
    await expect.poll(() => checks.length).toBe(6);
    expectAskedInTurn(checks);
  } finally {
    await stopApp(app);
  }
});
