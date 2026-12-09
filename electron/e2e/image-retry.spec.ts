/**
 * An image that failed to load is asked for again when the page is
 * returned to.
 *
 * A frame whose image fails falls to the next image it holds, then to
 * its plain state, and does not ask for the failed address again while
 * the page is on screen. That record lasts one visit. A drop in the
 * network while a page is drawn fails every size of every image on it;
 * were the record kept until the app is restarted, those frames would
 * stay on their plain state for the rest of the run, long after the
 * network came back.
 *
 * Here the image route refuses every request while a show's page is
 * open: its banner falls to the band's accent and its poster to the
 * titled placeholder. The reader follows a link to Search, the image
 * route answers again, and the reader goes back. The banner and the
 * poster are drawn. The banner is counted: asked for once on the first
 * visit, not at all while the page was being left, and once more on
 * the return. The poster's address is asked for by its own frame and
 * by the band, which falls to it, so its count is not one a visit: it
 * is held not to grow while the page is being left and to grow on the
 * return.
 *
 * Every API request is stubbed; nothing leaves the machine.
 */
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appInfo, defaultSettings } from './fixtures/kitsu';
import {
	appWindow,
	cardLinesAnswer,
	launchPackagedApp,
	packagedBinary,
	stopApp,
	stopDeadApp
} from './launch';
import { answer } from './stubs';

/** A 1×1 PNG. */
const PIXEL = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
	'base64'
);

const ID = 'image-retry-1';
const TITLE = 'A Show Whose Images Fail Once';
const POSTER = 'https://media.kitsu.app/anime/poster_images/image-retry/large.jpg';
const BANNER = 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/image-retry.jpg';
const show = {
	id: ID,
	slug: 'image-retry',
	canonical_title: TITLE,
	titles: { en_jp: TITLE },
	synopsis: 'Test show used by the image-retry e2e suite.',
	start_date: '2024-01-12',
	end_date: null,
	episode_count: 12,
	average_rating: 70,
	subtype: 'TV',
	status: 'finished',
	age_rating: null,
	popularity_rank: null,
	poster_image: { large: POSTER },
	cover_image: null,
	anilist_banner: BANNER
};

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** The image route: refusing while `down`, and counting what it was
 *  asked for, by the address the app holds. */
const images = { down: true, asked: [] as string[] };

async function launchOnce(onLaunch: (app: ElectronApplication) => void) {
	const tmp = path.join(os.tmpdir(), `ani-gui-e2e-image-retry-${process.pid}-${Date.now()}`);
	fs.mkdirSync(tmp, { recursive: true });
	const app = await launchPackagedApp(
		{
			...process.env,
			XDG_STATE_HOME: path.join(tmp, 'state'),
			XDG_CONFIG_HOME: path.join(tmp, 'config'),
			XDG_CACHE_HOME: path.join(tmp, 'cache'),
			XDG_DATA_HOME: path.join(tmp, 'data'),
			ANI_GUI_UNATTENDED: '1'
		},
		{ profile: tmp }
	);
	onLaunch(app);
	const page = await appWindow(app);
	await page.route('**/api/**', async (r) => {
		const url = new URL(r.request().url());
		const p = url.pathname;
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') return j(defaultSettings);
		if (p.startsWith('/api/image')) {
			images.asked.push(url.searchParams.get('url') ?? '');
			// The network is down: the request fails, as with no route out.
			if (images.down) return r.abort('internetdisconnected');
			return answer(r, { status: 200, contentType: 'image/png', body: PIXEL });
		}
		if (p.startsWith('/api/kitsu/anime/')) return j(show);
		if (p === '/api/kitsu/search') return j([]);
		if (p.startsWith('/api/kitsu/episodes/')) return j([]);
		if (p === '/api/history') return j([]);
		if (p === '/api/history/card-lines') return j(cardLinesAnswer(r.request().postDataJSON()));
		if (p === '/api/watched-at') return j({});
		return j(null);
	});
	const homeUrl = page.url();
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	await page.goto(homeUrl, { waitUntil: 'domcontentloaded' });
	return { app, page };
}

async function launch() {
	let pending: ElectronApplication | null = null;
	return withColdLaunchRetry(
		async () => {
			const launched = await launchOnce((app) => {
				pending = app;
			});
			pending = null;
			return launched;
		},
		{
			cleanup: async () => {
				const dead = pending;
				pending = null;
				if (dead) await stopDeadApp(dead);
			}
		}
	);
}

/** Navigates inside the app, as a link the reader follows would. */
async function follow(page: Page, href: string) {
	await page.evaluate((h) => {
		const a = document.createElement('a');
		a.href = h;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, href);
}

const asked = (address: string) => images.asked.filter((a) => a === address).length;

test('a banner and a poster that failed are asked for again when the page is returned to', async () => {
	test.setTimeout(120_000);
	const { app, page } = await launch();
	try {
		const band = page.locator('section.hero:not(.hero-skeleton)');
		const poster = page.locator('.masthead .poster-frame');

		// The first visit, with the network down.
		await follow(page, `/anime/${ID}`);
		await expect(page.locator('.masthead h1')).toHaveText(TITLE);
		await expect(poster.locator('.poster-placeholder-title')).toHaveText(TITLE);
		await expect(band).toBeVisible();
		await expect(band.locator('img.hero-img')).toHaveCount(0);
		await expect(poster.locator('img.poster-img')).toHaveCount(0);
		expect(asked(BANNER)).toBe(1);
		expect(asked(POSTER)).toBeGreaterThanOrEqual(1);
		const posterAsks = asked(POSTER);

		// Away, and the network comes back. Nothing is asked for while
		// the page is being left.
		await follow(page, '/search?q=nothing');
		await expect(page.locator('.masthead h1')).toHaveCount(0);
		expect(asked(BANNER)).toBe(1);
		expect(asked(POSTER)).toBe(posterAsks);
		images.down = false;

		// The second visit asks again, once, and draws both.
		await page.goBack();
		await expect(page.locator('.masthead h1')).toHaveText(TITLE);
		await expect(band.locator('img.hero-img')).toBeVisible();
		await expect(poster.locator('img.poster-img')).toBeVisible();
		await expect(poster.locator('.poster-placeholder')).toHaveCount(0);
		const drawn = await page.evaluate(() => ({
			banner: document.querySelector<HTMLImageElement>('section.hero img.hero-img')?.naturalWidth,
			poster: document.querySelector<HTMLImageElement>('.masthead img.poster-img')?.naturalWidth
		}));
		expect(drawn).toEqual({ banner: 1, poster: 1 });
		expect(asked(BANNER)).toBe(2);
		expect(asked(POSTER)).toBeGreaterThan(posterAsks);
	} finally {
		await stopApp(app);
	}
});
