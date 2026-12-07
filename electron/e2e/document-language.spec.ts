/**
 * The document says which language it is in: the one the app runs in,
 * from the first thing it draws, and again after the language is
 * changed in Settings.
 *
 * The page's template is one file for every locale, so its `<html>`
 * cannot name the reader's language. The client hook sets `lang` and
 * `dir` from the session's locale before any route renders
 * (frontend/src/hooks.client.ts). A screen reader picks its voice by
 * `lang`, and the engine its hyphenation, its capitals and, for some
 * scripts, its font; with `lang="en"` on every page the Russian,
 * Spanish and Portuguese interfaces were announced and set as English.
 *
 * This runs the packaged app in each locale it ships (read from the
 * frontend's inlang project, so a locale added there is walked here),
 * against its own backend with nothing stubbed: the language picker
 * has to write config.toml for the reloaded page to come back in the
 * new language. In each:
 *
 *   - the document's `lang` is the locale and its `dir` is `ltr`, as
 *     every shipped locale reads;
 *   - both were set by the time the app had put its first element on
 *     the page (a recorder installed before the page's own scripts
 *     notes them when it is told of the first element added under
 *     `#app`, the template's own start-up script aside);
 *   - choosing another language in Settings reloads the page, and the
 *     document, the picker and config.toml all name the new one, the
 *     attributes again in place by the first element.
 *
 * What it does not see: the order inside the run of script that adds
 * the first element. The recorder is a MutationObserver, which is told
 * once that run is over and before anything is drawn, so attributes set
 * in the same run after the element would pass here; that the hook
 * sets them ahead of any render is held by its place in
 * hooks.client.ts and by hooks.client.test.ts. Nor what a screen reader
 * does with the attribute, nor a locale that reads right to left,
 * which the app does not ship.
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

/** The Settings page's name for its language picker, in `locale`. */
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
  // The namespace file's key: `settings_language_aria_label` once built.
  return messages.language_aria_label;
}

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

interface Said {
  lang: string;
  dir: string;
}

/** What the document says now. */
function said(page: Page): Promise<Said> {
  return page.evaluate(() => ({
    lang: document.documentElement.lang,
    dir: document.documentElement.dir,
  }));
}

/** What the document said when the app first added an element under
 *  `#app` in the page now loaded; null while it has added none. The
 *  start-up script the template puts there is not the app's. */
function saidAtFirstElement(page: Page): Promise<Said | null> {
  return page.evaluate(
    () =>
      (window as unknown as { documentSaidAtFirstElement?: Said })
        .documentSaidAtFirstElement ?? null,
  );
}

for (const [i, locale] of LOCALES.entries()) {
  const next = LOCALES[(i + 1) % LOCALES.length];
  test(`the document is in the app's language, and follows a change of it (${locale} → ${next})`, async () => {
    test.setTimeout(120_000);
    const profile = fs.mkdtempSync(
      path.join(os.tmpdir(), "ani-gui-document-language-"),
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

      // The launch's own first page. The window is handed over as soon
      // as it exists, which can be before its first page has loaded: a
      // read that lands on that navigation is thrown out with the
      // page's context, and is no answer either way.
      await page.waitForURL((u) => u.protocol !== "about:");
      await expect
        .poll(() => said(page).catch(() => null))
        .toEqual({ lang: locale, dir: "ltr" });

      // Every page loaded from here on notes what the document says at
      // the moment the app first adds an element of its own under `#app`.
      await page.addInitScript(() => {
        const w = window as unknown as { documentSaidAtFirstElement?: Said };
        type Said = { lang: string; dir: string };
        const watch = () => {
          const host = document.getElementById("app");
          if (!host) return false;
          const note = () => {
            // The template's own child is the script that starts the app;
            // anything else under the host is the app's.
            const drawn = Array.from(host.children).some(
              (child) => child.tagName !== "SCRIPT",
            );
            if (w.documentSaidAtFirstElement || !drawn) return;
            w.documentSaidAtFirstElement = {
              lang: document.documentElement.lang,
              dir: document.documentElement.dir,
            };
          };
          new MutationObserver(note).observe(host, { childList: true });
          note();
          return true;
        };
        if (!watch())
          document.addEventListener("DOMContentLoaded", () => watch(), {
            once: true,
          });
      });

      // Settings, loaded as a page of its own.
      const settings = new URL("/settings", page.url()).href;
      // The first page's own requests settle first, as in
      // remountFirstPage (launch.ts); bounded, for one that never answers.
      await page
        .waitForLoadState("networkidle", { timeout: 5_000 })
        .catch(() => {});
      await page.goto("about:blank");
      await page.goto(settings, { waitUntil: "domcontentloaded" });
      const picker = page.getByRole("combobox", {
        name: pickerName(locale),
        exact: true,
      });
      await expect(picker).toBeVisible({ timeout: 30_000 });
      await expect(picker).toHaveValue(locale);
      expect(
        await saidAtFirstElement(page),
        `${locale}: at the first element`,
      ).toEqual({
        lang: locale,
        dir: "ltr",
      });
      expect(await said(page)).toEqual({ lang: locale, dir: "ltr" });

      // Another language, chosen in the picker: the page reloads in it.
      // The reload itself is waited for: two locales can name the
      // picker alike (Portuguese and Spanish both say "Idioma"), and
      // the checks below would then find the old page's.
      // This page's own load is over first, so the one waited for is
      // the reload's.
      await page.waitForLoadState("load");
      await Promise.all([page.waitForEvent("load"), picker.selectOption(next)]);
      const pickerAfter = page.getByRole("combobox", {
        name: pickerName(next),
        exact: true,
      });
      await expect(pickerAfter).toBeVisible({ timeout: 30_000 });
      await expect(pickerAfter).toHaveValue(next);
      await expect
        .poll(() => said(page).catch(() => null), {
          message: `${locale} → ${next}: after the change`,
        })
        .toEqual({ lang: next, dir: "ltr" });
      expect(
        await saidAtFirstElement(page),
        `${locale} → ${next}: at the reloaded page's first element`,
      ).toEqual({ lang: next, dir: "ltr" });
      expect(fs.readFileSync(configFile, "utf8")).toContain(
        `locale = "${next}"`,
      );
    } finally {
      await stopApp(app);
    }
  });
}
