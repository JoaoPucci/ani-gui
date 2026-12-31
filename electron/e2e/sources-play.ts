/**
 * How a spec plays an episode with the video sources switched on, on
 * the packaged app, end to end: the click on the home page's Continue
 * card, the backend's plan asking the sites in their order, the site
 * that has the episode serving it, and the player playing what it
 * served.
 *
 * Three things stand in for what a test launch cannot reach:
 *
 * - the sites: video-sites.ts's local servers, which the launch names
 *   (`videoSites`), each listing what the spec says it has;
 * - the catalogue: with the switch on, a play is placed by the show's
 *   MyAnimeList number and where its episodes sit on that entry, which
 *   the backend reads from Kitsu and keeps; the spec writes the kept
 *   rows itself (lib/e2e-catalogue.cjs) for the show the card plays,
 *   Kitsu 9001 on MyAnimeList entry 5114, alone on its entry;
 * - the pages' own API requests: real-play.ts's stubs, the play
 *   requests and the source label's let through to the backend.
 *
 * The card's history row is the fixture's, matched to Kitsu 9001, so
 * the play names that entry and the backend takes it into the video
 * sources ([`backend/src/commands/play_sources.rs`]); nothing is
 * replayed on that path.
 */
import type { ElectronApplication, Page } from '@playwright/test';
import { expect } from './policy-guard';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFlagsFile } from './flags-file';
import { continueKitsuEpisode6, continueKitsuMatch } from './fixtures/kitsu';
import { appWindow, launchPackagedApp, routerReady } from './launch';
import { routeRealPlay, type RealPlay } from './real-play';
import type { VideoSites } from './video-sites';
import { seedCatalogue } from '../lib/e2e-catalogue.cjs';

const FLAG = 'video_sources';

/** The show the Continue card plays: its Kitsu entry, the MyAnimeList
 *  entry the sites are asked by, and the AniList media beside it. */
export const SHOW = { kitsu: '9001', mal: 5114, anilist: 5114 } as const;

/** Settings every switch-on play spec runs with, over the stubs'. */
export const SETTINGS = { locale: 'en', use_custom_player_controls: true } as const;

/**
 * Launches the app on a scratch profile with the switch on (or off,
 * for a spec that holds the contrast) and the sites stood in by
 * `sites`, or by none for `null`: the backend then asks the sites'
 * own hosts, which the launch's proxy refuses and records. It checks
 * the window was opened with the switch in that state, and writes the
 * catalogue's rows for SHOW. `before` runs on the app
 * once it is launched and before its window is awaited (a main-process
 * stub, say).
 */
export async function launchOnSources(
	sites: VideoSites | null,
	{
		on = true,
		before
	}: { on?: boolean; before?: (app: ElectronApplication) => Promise<void> } = {}
): Promise<{ app: ElectronApplication; page: Page; profile: string }> {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-sources-play-'));
	const flagsFile = on ? writeFlagsFile(profile, { [FLAG]: true }, 'test-run key') : undefined;
	const app = await launchPackagedApp(
		{
			...(process.env as Record<string, string>),
			HOME: profile,
			XDG_STATE_HOME: path.join(profile, 'state'),
			XDG_CONFIG_HOME: path.join(profile, 'config'),
			XDG_CACHE_HOME: path.join(profile, 'cache'),
			XDG_DATA_HOME: path.join(profile, 'data'),
			ANI_GUI_UNATTENDED: '1'
		},
		{
			profile,
			...(sites ? { videoSites: sites.named } : {}),
			...(flagsFile ? { flagsFile } : {})
		}
	);
	await before?.(app);
	const page = await appWindow(app);
	await routerReady(app, page);
	await page.waitForFunction(() => Boolean(window.aniGui?.apiBase));
	expect(await page.evaluate(() => window.aniGui?.flags)).toMatchObject({ [FLAG]: on });
	// The backend opened its cache before the window: the rows go in
	// beside it.
	seedCatalogue(path.join(profile, 'cache'), SHOW);
	return { app, page, profile };
}

/** Routes the pages' requests as real-play.ts does, for SHOW, with
 *  the Continue card on `episode`, and lets the player's source label
 *  ask the backend. */
export function routeSourcesPlay(
	page: Page,
	profile: string,
	{
		episode = continueKitsuEpisode6.number,
		settings = {}
	}: { episode?: number; settings?: Record<string, unknown> } = {}
): Promise<RealPlay> {
	return routeRealPlay(page, {
		profile,
		settings: { ...SETTINGS, ...settings },
		show: {
			match: { ...continueKitsuMatch, id: SHOW.kitsu },
			episode: { ...continueKitsuEpisode6, id: `ep-${episode}`, number: episode }
		},
		source: true
	});
}

/** Clicks the Continue card and waits for the player's page, opened on
 *  a session the video sources served: one no replay opened. */
export async function playFromContinueOnSources(page: Page, play: RealPlay): Promise<void> {
	const strip = page.getByRole('region', { name: /continue watching/i });
	const card = strip.getByRole('button').first();
	await expect(card).toContainText(String(play.episode), { timeout: 30_000 });
	await card.click();
	await page.waitForURL(/\/play\//, { timeout: 30_000 });
	expect(new URL(page.url()).searchParams.get('cache_hit'), 'no replay opened the session').toBeNull();
}

/** Waits until the player's video draws a picture. */
export async function pictureUp(page: Page): Promise<void> {
	await expect
		.poll(() => page.evaluate(() => document.querySelector('video')?.videoHeight ?? 0), {
			timeout: 30_000,
			message: 'the player draws the served video'
		})
		.toBeGreaterThan(0);
}

/** The pages `site` was asked for an episode by number, as
 *  `<mal>/<episode>/<mode>`, in the order asked. */
export function episodePagesAsked(sites: VideoSites, site: 'megaplay' | 'zokoanime'): string[] {
	return sites
		.askedOf(site)
		.map((a) => /^\/stream\/mal\/(\d+\/\d+\/(?:sub|dub))$/.exec(a.url)?.[1])
		.filter((p): p is string => p !== undefined);
}
