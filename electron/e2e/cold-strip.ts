/**
 * A cold Home whose Continue strip the backend warms from AniList, for
 * the specs that watch what the packaged app asks AniList
 * (flags/video_sources_home_anilist_order.spec.ts,
 * anilist-release.spec.ts).
 *
 * The strip is three finished shows, each watched to episode 1, each
 * row recording its Kitsu id, so Home hands all three to the backend's
 * warm (`/api/continue/warm`) as soon as it has the history. Their
 * mappings are kept in the cache (lib/e2e-catalogue.cjs), so the warm
 * reads them without asking Kitsu, and Kitsu has no cover for any of
 * them, so the warm asks AniList for each one's banner besides its
 * stills. Every other request the pages make is stubbed.
 */
import type { ElectronApplication, Page } from '@playwright/test';
import { expect } from './policy-guard';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFlagsFile } from './flags-file';
import { appInfo, continueKitsuEpisode6, defaultSettings } from './fixtures/kitsu';
import {
	appWindow,
	cardLinesAnswer,
	launchPackagedApp,
	packagedBinary,
	remountFirstPage,
	routerReady
} from './launch';
import { answer } from './stubs';
import { seedCatalogue } from '../lib/e2e-catalogue.cjs';

/** A finished show of twelve episodes: Kitsu `kitsu`, MyAnimeList and
 *  AniList `mal`, titled `title`. */
export interface Show {
	kitsu: string;
	mal: number;
	title: string;
}

export const STRIP: Show[] = [
	{ kitsu: '9301', mal: 7301, title: 'Strip Show A' },
	{ kitsu: '9302', mal: 7302, title: 'Strip Show B' },
	{ kitsu: '9303', mal: 7303, title: 'Strip Show C' }
];

export const MALS = STRIP.map((s) => s.mal);

/** Kitsu's entry for `show`, as the pages are handed it. */
function entry(show: Show) {
	return {
		id: show.kitsu,
		canonical_title: show.title,
		english_title: show.title,
		titles: { en: show.title },
		slug: show.title.toLowerCase().replace(/ /g, '-'),
		synopsis: null,
		start_date: '2019-01-01',
		end_date: '2019-03-29',
		episode_count: 12,
		average_rating: null,
		subtype: 'TV',
		status: 'finished',
		age_rating: null,
		popularity_rank: null,
		poster_image: null,
		cover_image: null
	};
}

/** Each show watched to episode 1, the row recording its Kitsu id. */
const HISTORY = STRIP.map((s, i) => ({
	id: `row-${i + 1}`,
	ep_no: '1',
	title: s.title,
	kitsu_id: s.kitsu
}));

const json = (body: unknown) => ({
	status: 200,
	contentType: 'application/json',
	body: JSON.stringify(body)
});

/** Launches `binary` on a scratch profile with the switch `on` or off
 *  (a flags file the test-run key signed) and AniList stood in at
 *  `anilist`, and keeps every strip show's catalogue rows. */
export async function launchColdStrip({
	anilist,
	on,
	binary = packagedBinary
}: {
	anilist: string;
	on: boolean;
	binary?: string;
}): Promise<{ app: ElectronApplication; page: Page }> {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-anilist-order-'));
	const flagsFile = on
		? writeFlagsFile(profile, { video_sources: true }, 'test-run key')
		: undefined;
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
		{ binary, profile, anilist, ...(flagsFile ? { flagsFile } : {}) }
	);
	const page = await appWindow(app);
	await routerReady(app, page);
	await page.waitForFunction(() => Boolean(window.aniGui?.apiBase));
	// The backend opened its cache before the window: the rows go in
	// beside it.
	for (const show of STRIP) {
		seedCatalogue(path.join(profile, 'cache'), {
			kitsu: show.kitsu,
			mal: show.mal,
			anilist: show.mal,
			entry: { canonical_title: show.title, titles: { en: show.title } }
		});
	}
	return { app, page };
}

/** The pages' requests stubbed, the warm let through to the backend,
 *  then the first page mounted again behind the routes. */
export async function routeColdStrip(page: Page): Promise<void> {
	let homeAsked: (() => void) | null = null;
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		if (p === '/api/continue/warm') return r.continue();
		if (p === '/api/app-info') return answer(r, json(appInfo));
		if (p === '/api/settings') return answer(r, json({ ...defaultSettings, locale: 'en' }));
		if (p === '/api/history') {
			homeAsked?.();
			return answer(r, json(HISTORY));
		}
		if (p === '/api/watched-at') {
			return answer(r, json(Object.fromEntries(HISTORY.map((h, i) => [h.id, 1_700_000_000 - i]))));
		}
		if (p.startsWith('/api/allmanga-kitsu-map/')) {
			const row = HISTORY.find((h) => p.includes(h.id));
			return answer(r, json(row?.kitsu_id ?? null));
		}
		if (p.startsWith('/api/history/by-kitsu/')) return answer(r, json(null));
		if (p === '/api/history/card-lines') {
			return answer(r, json(cardLinesAnswer(r.request().postDataJSON())));
		}
		if (p.startsWith('/api/kitsu/anime/')) {
			const show = STRIP.find((s) => s.kitsu === p.split('/').pop());
			return answer(r, show ? json(entry(show)) : { status: 404 });
		}
		if (p.startsWith('/api/kitsu/episodes/')) {
			return answer(
				r,
				json([{ ...continueKitsuEpisode6, id: 'ep-2', number: 2, relative_number: 2 }])
			);
		}
		if (p === '/api/kitsu/trending-anilist' || p === '/api/kitsu/top-rated')
			return answer(r, json([]));
		if (p === '/api/home/hero') return r.continue();
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === '/api/availability') {
			return answer(r, json({ available: true, episode_count: 12, extra_episodes: [] }));
		}
		// The steps route, which `answer` sends on to the backend, among
		// them; any other read is answered with nothing.
		return answer(r, json(null));
	});
	await remountFirstPage(page, () => new Promise<void>((resolve) => (homeAsked = resolve)));
}

/** The warm's answer, once it comes: wait on it from before the
 *  strip is routed. (The page lets the request go once its answer is
 *  in, so it ends as a failed request after its response.) */
export function warmAnswered(page: Page) {
	return page.waitForResponse((r) => new URL(r.url()).pathname === '/api/continue/warm', {
		timeout: 60_000
	});
}

/** The Continue strip. */
export const strip = (page: Page) => page.getByRole('region', { name: /continue watching/i });

/** The strip once drawn: a card for every show. */
export async function stripDrawn(page: Page): Promise<void> {
	for (const show of STRIP) {
		await expect(strip(page).getByText(show.title).first()).toBeVisible({ timeout: 30_000 });
	}
}
