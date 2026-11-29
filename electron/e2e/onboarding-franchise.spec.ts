/**
 * The franchise page's tour, on the packaged app with the real backend
 * deciding (its first-ever detection, its window, its record): after an
 * update, the first franchise page lights its heading, then the order
 * note, then the first row, and Done ends it, seen; it does not come
 * back. A first-ever install never sees it.
 */
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { existsSync } from 'node:fs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appInfo, defaultSettings, topRated, trending } from './fixtures/kitsu';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from './launch';
import { answer } from './stubs';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** The backend's recorded watch-order answers (tests/fixtures/watch-order/scenarios). */
function scenarioAnswer(file: string, name: string): unknown {
	const scenario = JSON.parse(
		fs.readFileSync(
			path.resolve(__dirname, '../../tests/fixtures/watch-order/scenarios', `${file}.json`),
			'utf8'
		)
	) as { cases: { name: string; answer: unknown }[] };
	const found = scenario.cases.find((c) => c.name.includes(name));
	if (!found) throw new Error(`no case "${name}" in ${file}.json`);
	return found.answer;
}

const stripShow = { ...topRated[0], id: '42', canonical_title: 'Saga: Second Arc' };
const stripAnswer = scenarioAnswer(
	'detail-watch-order-strip',
	'shows what comes before and after, and the place in the run'
);
const franchiseAnswer = scenarioAnswer(
	'franchise-page',
	'shows the name the franchise read gives and counts what it lists'
);

type Profile = 'update' | 'first-ever';

async function launch(profile: Profile): Promise<{ app: ElectronApplication; page: Page }> {
	const tmp = path.join(os.tmpdir(), `ani-gui-onboarding-${process.pid}-${Date.now()}`);
	fs.mkdirSync(tmp, { recursive: true });
	if (profile === 'update') {
		// An earlier release ran here: it left a watch history.
		const state = path.join(tmp, 'state', 'ani-gui');
		fs.mkdirSync(state, { recursive: true });
		fs.writeFileSync(path.join(state, 'history'), '');
	}
	const app = await launchPackagedApp(
		{
			...process.env,
			XDG_STATE_HOME: path.join(tmp, 'state'),
			XDG_CONFIG_HOME: path.join(tmp, 'config'),
			XDG_CACHE_HOME: path.join(tmp, 'cache'),
			XDG_DATA_HOME: path.join(tmp, 'data')
		},
		{ profile: tmp, onboardingVersion: '0.19.0' }
	);
	const page = await appWindow(app);
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
		// The feature tips are the backend's own.
		if (p.startsWith('/api/onboarding')) return r.continue();
		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') {
			return r.request().method() === 'PUT' ? answer(r, { status: 204 }) : j(defaultSettings);
		}
		if (p.startsWith('/api/home/hero')) return r.continue();
		if (p === '/api/kitsu/trending-anilist') return j(trending);
		if (p === '/api/kitsu/top-rated') return j([stripShow]);
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === '/api/history') return j([]);
		if (p === '/api/history/card-lines') return j({});
		if (p === '/api/watched-at') return j({});
		if (p === '/api/availability/batch') {
			const { kitsu_ids } = r.request().postDataJSON() as { kitsu_ids: string[] };
			return j({
				cached: Object.fromEntries(kitsu_ids.map((id) => [id, true])),
				playable_episode_counts: {}
			});
		}
		if (p === '/api/availability/warm') return answer(r, { status: 202 });
		if (p === '/api/update-check') return answer(r, { status: 204 });
		if (p.startsWith('/api/kitsu/anime/')) return j(stripShow);
		if (p.startsWith('/api/kitsu/episodes/')) return j([]);
		if (p === '/api/download/default-dir') return j(null);
		if (p === '/api/availability') {
			return j({ available: true, episode_count: 12, extra_episodes: [] });
		}
		if (p === `/api/watch-order/${stripShow.id}/show`) return j(stripAnswer);
		if (p === `/api/watch-order/${stripShow.id}/franchise`) return j(franchiseAnswer);
		if (p === `/api/kitsu/franchise/${stripShow.id}/first-hop`) return j({ signal: 'strip' });
		if (p === '/api/kitsu/search') return j([]);
		if (p.startsWith('/api/play/stream')) return answer(r, { status: 503 });
		return j(null);
	});
	await remount(page);
	return { app, page };
}

/** Load the app's first page again, now that the stubs answer it. */
async function remount(page: Page): Promise<void> {
	const home = new URL('/', page.url()).toString();
	await page.goto('about:blank');
	await page.goto(home, { waitUntil: 'domcontentloaded' });
}

/** Navigate inside the app, as a link press does, keeping the session. */
async function go(page: Page, href: string): Promise<void> {
	await page.evaluate((to) => {
		const a = document.createElement('a');
		a.href = to;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, href);
	await expect.poll(() => new URL(page.url()).pathname).toBe(href);
}

const balloon = (page: Page) => page.getByTestId('onboarding-balloon');
const litTop = (page: Page) =>
	page.evaluate(() => {
		const f = document.querySelector<HTMLElement>('[data-testid="onboarding-scrim"] .frame');
		return f ? f.style.translate : null;
	});

/** Whether the lit frame covers the place marked `place`. */
const litCovers = (page: Page, place: string) =>
	page.evaluate((p) => {
		const f = document.querySelector('[data-testid="onboarding-scrim"] .frame');
		const el = document.querySelector(`[data-onboard="${p}"]`);
		if (!f || !el) return false;
		const a = f.getBoundingClientRect();
		const b = el.getBoundingClientRect();
		const across = a.left <= b.left + 1 && a.right >= b.right - 1;
		return across && a.top <= b.top + 1 && a.bottom >= b.bottom - 1;
	}, place);

test('after an update the franchise page is toured once, step by step, to Done', async () => {
	test.setTimeout(240_000);
	const { app, page } = await launch('update');
	try {
		await page.setViewportSize({ width: 1280, height: 800 });
		await go(page, `/anime/${stripShow.id}/franchise`);
		await expect(balloon(page)).toBeVisible({ timeout: 15_000 });
		await expect(balloon(page)).toContainText('0.19.0');
		await expect(balloon(page)).toContainText(/1 of 3/);
		await expect(balloon(page).getByRole('button', { name: /next/i })).toBeFocused();
		await expect.poll(() => litCovers(page, 'franchise-masthead')).toBe(true);
		const first = await litTop(page);
		await balloon(page).getByRole('button', { name: /next/i }).click();
		await expect(balloon(page)).toContainText(/2 of 3/);
		await expect.poll(() => litTop(page)).not.toBe(first);
		await expect.poll(() => litCovers(page, 'franchise-order')).toBe(true);
		await balloon(page).getByRole('button', { name: /next/i }).click();
		await expect(balloon(page)).toContainText(/3 of 3/);
		await expect.poll(() => litCovers(page, 'franchise-row')).toBe(true);
		await expect(page.locator('[data-onboard="franchise-row"]')).toHaveCount(1);
		// The mark is on the first row the main story shows.
		expect(
			await page.evaluate(
				() =>
					document.querySelector('.main-story li') ===
					document.querySelector('[data-onboard="franchise-row"]')
			)
		).toBe(true);
		await balloon(page).getByRole('button', { name: /done/i }).click();
		await expect(balloon(page)).toHaveCount(0);

		// The backend recorded it: a fresh read does not bring it back.
		await remount(page);
		await go(page, `/anime/${stripShow.id}/franchise`);
		await page.waitForTimeout(2_000);
		await expect(balloon(page)).toHaveCount(0);
	} finally {
		await stopApp(app);
	}
});

test('a first-ever install is never toured', async () => {
	test.setTimeout(240_000);
	const { app, page } = await launch('first-ever');
	try {
		await go(page, `/anime/${stripShow.id}/franchise`);
		await expect(page.locator('[data-onboard="franchise-row"]')).toHaveCount(1, { timeout: 15_000 });
		await page.waitForTimeout(2_500);
		await expect(balloon(page)).toHaveCount(0);
	} finally {
		await stopApp(app);
	}
});
