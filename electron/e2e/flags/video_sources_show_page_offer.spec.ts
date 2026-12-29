/**
 * The show page with the video sources switched on, drawn from the
 * backend's own answer, on the packaged app.
 *
 * The show's page reads are stubbed (Kitsu's entry and its twelve
 * episodes, the history, the settings), and every availability request
 * and the refill waits go to the backend, which places the show from
 * the catalogue's kept rows (lib/e2e-catalogue.cjs) and asks the sites'
 * stand-ins (video-sites.ts):
 *
 * - megaplay carries episodes 1–8 of the twelve and zokoanime none, and
 *   hianime is up with nothing. The backend answers at once with 1–8,
 *   still reading hianime behind its answer; once hianime has said it
 *   has nothing the page reads again, unasked, and the backend now
 *   holds 9–12 back: every site answered, none has them. Their tiles
 *   then say they cannot be played right now, with "Check again", and
 *   episode 8's does not.
 * - megaplay carries 1–12, hianime is cut off, and hianime's memory
 *   keeps the show's listing with a recap, 12.5, after episode 12, and
 *   a server row for it (fixtures/hianime-memory.json). The first visit
 *   asks hianime, whose connection is cut, which takes it down
 *   (backend/src/sources/health.rs), and draws 12.5 once that reading
 *   fails, as the next case holds, before the page is left. Opened
 *   again, the page draws 1–12 from Kitsu and then 12.5, from the
 *   backend's answer: hianime's memory is offered while hianime cannot
 *   be asked, and hianime is asked nothing.
 * - The same, on the first visit: the page is answered at once with
 *   1–12, and hianime is read behind that answer. The reading fails
 *   and takes hianime down, so the reading lands its ticket, the page's
 *   wait on it ends, and the page checks once more, unasked, on the
 *   same visit and with nothing reloaded: the answer, asking hianime
 *   nothing, offers 12.5, which the page draws after episode 12
 *   (backend/src/offer/answer_behind.rs).
 * - No site but hianime carries the show, and hianime is cut off:
 *   the first visit's answer waits for hianime, whose read fails and
 *   takes it down, and that answer already offers 12.5 from hianime's
 *   memory, holding back the twelve episodes hianime cannot be asked
 *   for (backend/src/offer/answer_behind.rs).
 *
 * The page's download dialog offers a count of numbered episodes
 * (frontend/src/lib/download/download-top.ts), never the recap, so it
 * is not read here.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import type { Page } from '@playwright/test';
import { expect, test } from '../policy-guard';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { appInfo, continueKitsuMatch, defaultSettings } from '../fixtures/kitsu';
import { packagedBinary, remountFirstPage, stopApp } from '../launch';
import { SETTINGS, SHOW, launchOnSources } from '../sources-play';
import { answer } from '../stubs';
import {
	HIANIME_HAS_NOTHING,
	HIANIME_UNREACHABLE,
	videoSites,
	type Listed
} from '../video-sites';
import { seedHianimeMemory } from '../../lib/e2e-catalogue.cjs';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

const TITLE = 'Stand-in Show';
const show = {
	...continueKitsuMatch,
	id: SHOW.kitsu,
	canonical_title: TITLE,
	english_title: TITLE,
	titles: { en: TITLE },
	poster_image: null,
	episode_count: 12,
	status: 'finished'
};
const episodes = Array.from({ length: 12 }, (_, i) => ({
	id: `ep-${i + 1}`,
	number: i + 1,
	relative_number: i + 1,
	canonical_title: `Episode ${i + 1}`,
	thumbnail: null,
	synopsis: null,
	season_number: null,
	length: 24,
	airdate: '2024-01-12'
}));

/** Episodes `from`–`to` of the show on a site, in sub. */
function episodesOf(from: number, to: number): Listed[] {
	return Array.from({ length: to - from + 1 }, (_, i) => ({
		mal: SHOW.mal,
		episode: from + i,
		mode: 'sub' as const,
		stream: 'video' as const
	}));
}

/** The show's page reads, stubbed; availability, refills and the rest
 *  go to the backend, `onCheck` told of each check as it leaves the
 *  page, before the backend has it. Then the first page is mounted
 *  again behind the routes. */
async function routePages(page: Page, { onCheck }: { onCheck?: () => void } = {}) {
	let homeAsked: (() => void) | null = null;
	await page.route('**/api/**', async (r) => {
		const u = new URL(r.request().url());
		const p = u.pathname;
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') return j({ ...defaultSettings, ...SETTINGS });
		if (p === '/api/kitsu/trending-anilist' || p === '/api/kitsu/top-rated') {
			homeAsked?.();
			return j([]);
		}
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === '/api/history') return j([]);
		if (p.startsWith('/api/history/by-kitsu/')) return j(null);
		if (p.startsWith('/api/kitsu/anime/')) return j(show);
		if (p.startsWith('/api/kitsu/episodes/')) {
			return j(u.searchParams.get('page') === '2' ? [] : episodes);
		}
		if (p.startsWith('/api/kitsu/airing/')) {
			return j({ aired: null, next_episode: null, next_airing_at: null, upcoming: [] });
		}
		if (p.startsWith('/api/aniskip/')) return j([]);
		if (p === '/api/availability') onCheck?.();
		return r.continue();
	});
	await remountFirstPage(page, () => new Promise<void>((resolve) => (homeAsked = resolve)));
}

type Answer = Record<string, unknown>;

/** Every answer the backend gave the show page's check, in the order
 *  the responses came: recorded as each arrives, its body read after. */
function checksAnswered(page: Page): Promise<Answer>[] {
	const answers: Promise<Answer>[] = [];
	page.on('response', (resp) => {
		if (new URL(resp.url()).pathname !== '/api/availability') return;
		const answer = resp.text().then((t) => JSON.parse(t) as Answer);
		// A body still unread when the app stops or the page moves on is
		// never read: only an answer a test awaits may fail it.
		answer.catch(() => {});
		answers.push(answer);
	});
	return answers;
}

/** The answers from the `from`th on, read. */
const read = (answers: Promise<Answer>[], from = 0) => Promise.all(answers.slice(from));

/** Navigates inside the app, as a link the viewer follows would. */
async function follow(page: Page, href: string) {
	await page.evaluate((h) => {
		const a = document.createElement('a');
		a.href = h;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, href);
	await expect.poll(() => new URL(page.url()).pathname).toBe(href);
}

const tile = (page: Page, n: number | string) =>
	page.locator(`li[data-ep-num="${n}"] button`).first();

/** Every tile's number, in the page's order. */
const tileNumbers = (page: Page) =>
	page
		.locator('li[data-ep-num]')
		.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.epNum));

/** Kitsu's twelve, in order, and the recap after them. */
const kitsuAndRecap = [...Array.from({ length: 12 }, (_, i) => String(i + 1)), '12.5'];

/** Marks the page's document, so a later look can tell it was never
 *  loaded again. */
const markDocument = (page: Page) =>
	page.evaluate(() => ((window as unknown as { e2eSameDocument?: true }).e2eSameDocument = true));
const sameDocument = (page: Page) =>
	page.evaluate(() => (window as unknown as { e2eSameDocument?: true }).e2eSameDocument === true);

test("the show page holds back the episodes the backend found on no site, once its reading lands", async () => {
	test.setTimeout(120_000);
	const sites = await videoSites({ megaplay: episodesOf(1, 8), hianime: HIANIME_HAS_NOTHING });
	const { app, page } = await launchOnSources(sites);
	try {
		const answers = checksAnswered(page);
		await routePages(page);
		await follow(page, `/anime/${SHOW.kitsu}`);
		await expect(tile(page, 12)).toBeVisible({ timeout: 30_000 });
		for (const n of [9, 12]) {
			await expect(tile(page, n)).toContainText("Can't be played right now", { timeout: 30_000 });
			await expect(tile(page, n)).toContainText('Check again');
		}
		await expect(tile(page, 8)).not.toContainText("Can't be played right now");
		// The page's first answer offered 1–8 and held nothing back while
		// hianime was read behind it; the one it read again, unasked,
		// holds 9–12 back.
		expect(await answers[0]).toMatchObject({ episode_count: 8, withheld: [], pending: true });
		await expect
			.poll(async () => (await read(answers, 1)).map((a) => [a.withheld, a.pending]))
			.toContainEqual([[{ from: 9, to: 12, reason: 'not_hosted_yet' }], false]);
		expect(sites.askedOf('hianime').map((a) => a.url)).toContain('/search?keyword=Stand-in+Show');
		expect(new URL(page.url()).pathname).toBe(`/anime/${SHOW.kitsu}`);
	} finally {
		await stopApp(app);
		sites.close();
	}
});

test("with hianime cut off, the show page offers the recap hianime's memory keeps, asking hianime nothing", async () => {
	test.setTimeout(120_000);
	const sites = await videoSites({ megaplay: episodesOf(1, 12), hianime: HIANIME_UNREACHABLE });
	const { app, page, profile } = await launchOnSources(sites);
	try {
		seedHianimeMemory(path.join(profile, 'cache'), SHOW.kitsu);
		const answers = checksAnswered(page);
		await routePages(page);
		// The first visit asks hianime, whose connection is cut: the
		// reading behind the page's answer ends, and hianime is down.
		const ended = page.waitForEvent('requestfinished', {
			predicate: (q) => new URL(q.url()).pathname === '/api/refills/wait',
			timeout: 30_000
		});
		await follow(page, `/anime/${SHOW.kitsu}`);
		await ended;
		expect(sites.askedOf('hianime').map((a) => a.method)).toContain('CONNECT');
		// The first visit checks once more once the reading has landed,
		// and draws the recap: that answer is in before the page is left,
		// so what follows is the answer to the page opened again.
		await expect(tile(page, '12.5')).toBeVisible({ timeout: 30_000 });
		await expect.poll(() => answers.length).toBeGreaterThan(1);
		await read(answers);
		const tried = sites.askedOf('hianime').length;
		// Opened again.
		await follow(page, '/');
		const before = answers.length;
		await follow(page, `/anime/${SHOW.kitsu}`);
		await expect(tile(page, 12)).toBeVisible({ timeout: 30_000 });
		await expect(tile(page, '12.5')).toBeVisible({ timeout: 30_000 });
		// The recap is the backend's answer to the page opened again.
		await expect
			.poll(async () => (await read(answers, before)).map((a) => [a.extra_episodes, a.pending]))
			.toContainEqual([['12.5'], false]);
		expect(sites.askedOf('hianime')).toHaveLength(tried);
		expect(await tileNumbers(page)).toEqual(kitsuAndRecap);
	} finally {
		await stopApp(app);
		sites.close();
	}
});

test("with hianime cut off, the first visit shows the recap hianime's memory keeps once hianime's read behind the answer fails", async () => {
	test.setTimeout(120_000);
	const sites = await videoSites({ megaplay: episodesOf(1, 12), hianime: HIANIME_UNREACHABLE });
	const { app, page, profile } = await launchOnSources(sites);
	try {
		seedHianimeMemory(path.join(profile, 'cache'), SHOW.kitsu);
		const answers = checksAnswered(page);
		// How often hianime had been asked as each of the page's checks
		// left it, before the backend had it: the last is its check once
		// more, which carries no ticket, so nothing follows it.
		const tried: number[] = [];
		await routePages(page, { onCheck: () => tried.push(sites.askedOf('hianime').length) });
		await markDocument(page);
		// megaplay has every episode, so the page is answered at once and
		// hianime is read behind the answer. Its connection is cut: the
		// reading fails, hianime is down, and the reading's wait ends.
		const ended = page.waitForEvent('requestfinished', {
			predicate: (q) => new URL(q.url()).pathname === '/api/refills/wait',
			timeout: 30_000
		});
		await follow(page, `/anime/${SHOW.kitsu}`);
		await ended;
		expect(sites.askedOf('hianime').map((a) => a.method)).toContain('CONNECT');
		await expect(tile(page, 12)).toBeVisible({ timeout: 30_000 });
		// On the same visit, with nothing reloaded: the page checks once
		// more, unasked, and draws the recap after episode 12.
		await expect(tile(page, '12.5')).toBeVisible({ timeout: 30_000 });
		expect(await answers[0]).toMatchObject({
			episode_count: 12,
			extra_episodes: [],
			pending: true
		});
		await expect
			.poll(async () => (await read(answers, 1)).map((a) => [a.extra_episodes, a.pending]))
			.toContainEqual([['12.5'], false]);
		// The check once more asked hianime nothing: it is down, and what
		// it remembers is offered.
		expect(tried.length).toBeGreaterThan(1);
		expect(sites.askedOf('hianime')).toHaveLength(tried.at(-1)!);
		expect(await tileNumbers(page)).toEqual(kitsuAndRecap);
		expect(new URL(page.url()).pathname).toBe(`/anime/${SHOW.kitsu}`);
		expect(await sameDocument(page)).toBe(true);
	} finally {
		await stopApp(app);
		sites.close();
	}
});

test("with hianime cut off and no other site carrying the show, the first visit's answer waits for hianime and offers the recap its memory keeps", async () => {
	test.setTimeout(120_000);
	const sites = await videoSites({ hianime: HIANIME_UNREACHABLE });
	const { app, page, profile } = await launchOnSources(sites);
	try {
		seedHianimeMemory(path.join(profile, 'cache'), SHOW.kitsu);
		const answers = checksAnswered(page);
		await routePages(page);
		await markDocument(page);
		// megaplay and zokoanime have nothing of the show, so the answer
		// waits for hianime, whose connection is cut: the read fails and
		// hianime is down before the answer goes out.
		await follow(page, `/anime/${SHOW.kitsu}`);
		await expect(tile(page, 12)).toBeVisible({ timeout: 30_000 });
		await expect(tile(page, '12.5')).toBeVisible({ timeout: 30_000 });
		// That first answer already offers the recap, and holds back the
		// twelve hianime cannot be asked for.
		expect(await answers[0]).toMatchObject({
			extra_episodes: ['12.5'],
			withheld: [{ from: 1, to: 12, reason: 'source_unreachable' }],
			pending: false
		});
		expect(sites.askedOf('hianime').map((a) => a.method)).toContain('CONNECT');
		expect(await tileNumbers(page)).toEqual(kitsuAndRecap);
		expect(new URL(page.url()).pathname).toBe(`/anime/${SHOW.kitsu}`);
		expect(await sameDocument(page)).toBe(true);
	} finally {
		await stopApp(app);
		sites.close();
	}
});
