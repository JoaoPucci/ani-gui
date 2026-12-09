/**
 * A "no" that arrives after the search page has painted, in the
 * packaged app, in each state of the video sources' rollout switch.
 *
 * Four finished shows are found. Show 2 is kept as not carried, so
 * the batch read says "no" for it before the page paints; show 3's
 * check is held until the test lets it answer "no". With the switch
 * on, no card moves: every card paints at once where Kitsu put it,
 * the kept "no" among them, and stays exactly where it is, at the same
 * place on screen, when the late "no" lands; each carries its verdict
 * for the page to draw. With the switch off the page is the released
 * one: show 2 is left out before the first paint and show 3 is removed
 * when its "no" lands.
 *
 * The search, the availability check, its batch, the warm Home hands
 * its rows to, the images, the settings, the history and Home's rows
 * are stubbed on the page, so the backend is asked none of them. What
 * else a page asks goes to the backend, which a test launch lets reach
 * no host. The switch is read from a flags file, as on a real launch:
 * signed by the test-run key to turn it on, none to leave it off.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appInfo, defaultSettings, emptyHistory, topRated, trending } from './fixtures/kitsu';
import { writeFlagsFile } from './flags-file';
import {
	appWindow,
	cardLinesAnswer,
	launchPackagedApp,
	packagedBinary,
	stopApp,
	stopDeadApp
} from './launch';
import { answer } from './stubs';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

function show(n: number) {
	return {
		id: String(n),
		canonical_title: `Show ${n}`,
		slug: `show-${n}`,
		synopsis: null,
		start_date: '2019-01-01',
		end_date: null,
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

const json = (body: unknown) => ({
	status: 200,
	contentType: 'application/json',
	body: JSON.stringify(body)
});

/** The check's answer, in the shape the released check sends. */
const checked = (available: boolean) =>
	json({
		available,
		episode_count: available ? 12 : null,
		extra_episodes: [],
		episode_count_approximate: false,
		provider: null
	});

/** Show 3's check, held until `release`. */
interface Held {
	release: () => void;
	asked: Promise<void>;
	/** Every show whose check was asked, in order. */
	checked: string[];
}

async function launchOnce(on: boolean, held: Held, onLaunch: (app: ElectronApplication) => void) {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-search-late-no-'));
	const flagsFile = on ? writeFlagsFile(tmp, { video_sources: true }, 'test-run key') : undefined;
	const app = await launchPackagedApp(
		{
			...process.env,
			HOME: tmp,
			XDG_STATE_HOME: path.join(tmp, 'state'),
			XDG_CONFIG_HOME: path.join(tmp, 'config'),
			XDG_CACHE_HOME: path.join(tmp, 'cache'),
			XDG_DATA_HOME: path.join(tmp, 'data'),
			ANI_GUI_UNATTENDED: '1'
		},
		{ profile: tmp, ...(flagsFile ? { flagsFile } : {}) }
	);
	onLaunch(app);
	const page = await appWindow(app);
	let routed: () => void = () => {};
	let live: Promise<void> = Promise.resolve();
	let asked: () => void = () => {};
	held.asked = new Promise<void>((resolve) => (asked = resolve));
	held.checked = [];
	const released = new Promise<void>((resolve) => (held.release = resolve));
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		if (p.endsWith('/api/app-info')) return answer(r, json(appInfo));
		if (p.endsWith('/api/settings')) return answer(r, json(defaultSettings));
		if (p.endsWith('/api/availability/warm')) return answer(r, { status: 202 });
		if (p.endsWith('/api/history')) return answer(r, json(emptyHistory));
		if (p.endsWith('/api/history/card-lines')) {
			return answer(r, json(cardLinesAnswer(r.request().postDataJSON())));
		}
		if (p.endsWith('/api/kitsu/trending-anilist')) return answer(r, json(trending));
		if (p.endsWith('/api/kitsu/top-rated')) {
			routed();
			return answer(r, json(topRated));
		}
		if (p.endsWith('/api/kitsu/search')) return answer(r, json([]));
		if (p.includes('/api/image')) return answer(r, { status: 503 });
		if (p.endsWith('/api/availability/batch')) {
			const { kitsu_ids } = r.request().postDataJSON() as { kitsu_ids: string[] };
			const kept = kitsu_ids.includes('2') ? { '2': false } : {};
			return answer(r, json({ cached: kept, playable_episode_counts: {} }));
		}
		if (p.endsWith('/api/availability')) {
			const { kitsu_id } = r.request().postDataJSON() as { kitsu_id: string };
			held.checked.push(kitsu_id);
			if (kitsu_id === '3') {
				asked();
				await released;
				return answer(r, checked(false));
			}
			return answer(r, checked(true));
		}
		if (p.endsWith('/api/kitsu/search/page')) {
			return answer(r, json({ hits: [1, 2, 3, 4].map(show), next_offset: null }));
		}
		return r.fallback();
	});
	await page.waitForURL((u) => u.protocol !== 'about:');
	const home = page.url();
	await page.goto('about:blank');
	live = new Promise<void>((resolve) => (routed = resolve));
	await page.goto(home, { waitUntil: 'domcontentloaded' });
	await live;
	return { app, page };
}

async function launch(on: boolean, held: Held) {
	let pending: ElectronApplication | null = null;
	return withColdLaunchRetry(
		async () => {
			const launched = await launchOnce(on, held, (app) => {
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
			}
		}
	);
}

const card = (page: Page, id: string) => page.locator(`li.card[data-card-id="${id}"]`);

/** Where each card is on screen, by id, in the page's order. */
const placed = (page: Page) =>
	page.locator('li.card').evaluateAll((cards) =>
		cards.map((el) => {
			const box = el.getBoundingClientRect();
			return {
				id: (el as HTMLElement).dataset.cardId,
				left: Math.round(box.left),
				top: Math.round(box.top)
			};
		})
	);

async function search(page: Page) {
	const field = page.getByRole('searchbox');
	await field.fill('late');
	await field.press('Enter');
}

test('video_sources on: no card moves when a late no arrives', async () => {
	const held: Held = { release: () => {}, asked: Promise.resolve(), checked: [] };
	const { app, page } = await launch(true, held);
	try {
		await search(page);
		await expect(page.locator('li.card')).toHaveCount(4);
		// The kept "no" is in its place, from the batch: its show is
		// never checked.
		await expect(card(page, '2')).toHaveAttribute('data-verdict', 'no');
		await held.asked;
		await expect(card(page, '1')).toHaveAttribute('data-verdict', 'yes');
		// Let any entrance animation settle before measuring.
		await page.waitForTimeout(800);
		const before = await placed(page);
		expect(before.map((c) => c.id)).toEqual(['1', '2', '3', '4']);

		held.release();
		await expect(card(page, '3')).toHaveAttribute('data-verdict', 'no');
		await expect(page.locator('li.card')).toHaveCount(4);
		expect(await placed(page)).toEqual(before);
		expect(held.checked).not.toContain('2');
	} finally {
		held.release();
		await stopApp(app);
	}
});

test('video_sources off: the released page leaves the kept no out and removes the late one', async () => {
	const held: Held = { release: () => {}, asked: Promise.resolve(), checked: [] };
	const { app, page } = await launch(false, held);
	try {
		await search(page);
		await held.asked;
		// The grace render: the kept "no" was left out before it.
		await expect(page.locator('li.card')).toHaveCount(3);
		await expect(card(page, '2')).toHaveCount(0);
		await expect(card(page, '1')).not.toHaveAttribute('data-verdict', /.*/);

		held.release();
		await expect(card(page, '3')).toHaveCount(0);
		await expect(page.locator('li.card')).toHaveCount(2);
	} finally {
		held.release();
		await stopApp(app);
	}
});
