/**
 * Cards' checks with the video sources switched on, answered by the
 * backend itself, on the packaged app: what a search and Home's rows
 * draw from the backend's real verdicts, and how the checks reach the
 * sites.
 *
 * The search and Home's lists are stubbed on the page; every
 * availability request (the check, its batch, the seed and the warm)
 * goes to the backend, which places each show from the catalogue's
 * kept rows (lib/e2e-catalogue.cjs) and asks the sites' stand-ins
 * (video-sites.ts) in the sources' order, at each site's pace for
 * cards. Of the four finished shows a search finds:
 *
 * - A is on megaplay;
 * - B is on no site: megaplay's and zokoanime's cards, and hianime's
 *   empty search;
 * - C is on neither megaplay nor zokoanime, and hianime is down, so
 *   not every site has answered;
 * - D is on zokoanime.
 *
 * So the backend's verdicts are yes, no, not known and yes. The search
 * draws every card at once in Kitsu's order and keeps it there, B
 * marked "No video" and still opening its show page. Home, read after
 * the search taught the backend, leaves B out of its rows, the finished
 * show every site said no to, and keeps A and C. A cold search of shows
 * no site has asks megaplay first, then zokoanime, then hianime, for
 * each, megaplay and zokoanime at most once a second each. Leaving a
 * search aborts the checks it still had open, and the backend drops
 * those still waiting their turn at a site: the next show the site is
 * asked about is the next page's.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import type { Page, Request } from '@playwright/test';
import { expect, test } from '../policy-guard';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { appInfo, defaultSettings, emptyHistory } from '../fixtures/kitsu';
import { cardLinesAnswer, packagedBinary, remountFirstPage, stopApp } from '../launch';
import { SETTINGS, launchOnSources } from '../sources-play';
import { answer } from '../stubs';
import { videoSites, type HianimeAnswer, type Listed, type VideoSites } from '../video-sites';
import { seedCatalogue } from '../../lib/e2e-catalogue.cjs';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** A finished show of twelve episodes: Kitsu `kitsu`, MyAnimeList
 *  `mal`, titled `title`. */
interface Show {
	kitsu: string;
	mal: number;
	title: string;
}

const A: Show = { kitsu: '9101', mal: 6101, title: 'Show A' };
const B: Show = { kitsu: '9102', mal: 6102, title: 'Show B' };
const C: Show = { kitsu: '9103', mal: 6103, title: 'Show C' };
const D: Show = { kitsu: '9104', mal: 6104, title: 'Show D' };

/** Kitsu's entry for `show`, as the search and Home's lists hand it. */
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

/** Every episode of `show` on a site, in sub. */
function everyEpisode(show: Show): Listed[] {
	return Array.from({ length: 12 }, (_, i) => ({
		mal: show.mal,
		episode: i + 1,
		mode: 'sub' as const,
		stream: 'video' as const
	}));
}

/** hianime carrying nothing of the shows titled `lacking`, and down for
 *  every other request. */
function hianimeLacking(...lacking: Show[]): HianimeAnswer {
	return (url) =>
		url.pathname === '/search' && lacking.some((s) => s.title === url.searchParams.get('keyword'))
			? { status: 200, body: '<html><body><p>No animes found.</p></body></html>' }
			: { status: 503 };
}

const json = (body: unknown) => ({
	status: 200,
	contentType: 'application/json',
	body: JSON.stringify(body)
});

/** The pages' requests: the search finds `found[query]`, Home's rows
 *  list `home`, and every availability request goes to the backend.
 *  Then the first page is mounted again behind the routes. */
async function routePages(
	page: Page,
	{
		found,
		home,
		watched = () => null
	}: { found: Record<string, Show[]>; home: Show[]; watched?: () => Show | null }
) {
	let homeAsked: (() => void) | null = null;
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		if (p.startsWith('/api/availability')) return r.continue();
		if (p === '/api/app-info') return answer(r, json(appInfo));
		if (p === '/api/settings') return answer(r, json({ ...defaultSettings, ...SETTINGS }));
		if (p === '/api/history') {
			const show = watched();
			return answer(r, json(show ? [{ id: 'row-1', ep_no: '1', title: show.title }] : emptyHistory));
		}
		if (p === '/api/watched-at') return answer(r, json(watched() ? { 'row-1': 1_700_000_000 } : {}));
		if (p.startsWith('/api/allmanga-kitsu-map/')) return answer(r, json(watched()?.kitsu ?? null));
		if (p.startsWith('/api/history/by-kitsu/')) return answer(r, json(null));
		if (p.startsWith('/api/kitsu/anime/')) {
			const id = p.split('/').pop();
			const show = [...Object.values(found).flat(), ...home].find((s) => s.kitsu === id);
			return answer(r, show ? json(entry(show)) : { status: 404 });
		}
		if (p === '/api/history/card-lines') {
			return answer(r, json(cardLinesAnswer(r.request().postDataJSON())));
		}
		if (p === '/api/kitsu/trending-anilist') {
			homeAsked?.();
			return answer(r, json(home.map(entry)));
		}
		if (p === '/api/kitsu/top-rated') return answer(r, json(home.map(entry)));
		if (p === '/api/home/hero') return r.continue();
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === '/api/kitsu/search/page') {
			const { query } = r.request().postDataJSON() as { query?: string };
			return answer(r, json({ hits: (found[query ?? ''] ?? []).map(entry), next_offset: null }));
		}
		if (p === '/api/kitsu/search') {
			const { query } = r.request().postDataJSON() as { query?: string };
			return answer(r, json((found[query ?? ''] ?? []).map(entry)));
		}
		// The rest, the show page's reads among them, the backend
		// answers; what it would send on beyond this machine the
		// launch's proxy refuses.
		return r.continue();
	});
	await remountFirstPage(page, () => new Promise<void>((resolve) => (homeAsked = resolve)));
}

/** Launches with the sites stood in by `sites` and every show's
 *  catalogue rows kept. */
async function launchWith(sites: VideoSites, shows: Show[]) {
	const launched = await launchOnSources(sites);
	for (const show of shows) {
		seedCatalogue(path.join(launched.profile, 'cache'), {
			kitsu: show.kitsu,
			mal: show.mal,
			anilist: show.mal,
			entry: { canonical_title: show.title, titles: { en: show.title } }
		});
	}
	return launched;
}

async function search(page: Page, query: string) {
	const field = page.getByRole('searchbox');
	await field.fill(query);
	await field.press('Enter');
}

const card = (page: Page, show: Show) => page.locator(`li.card[data-card-id="${show.kitsu}"]`);

/** Every card's id, in the page's order. */
const order = (page: Page) =>
	page.locator('li.card').evaluateAll((cards) => cards.map((el) => (el as HTMLElement).dataset.cardId));

/** Every answer the backend gave a check, by the show it named, in the
 *  order the responses came: recorded as each response arrives, its
 *  body read after. */
function checksAnswered(page: Page): { kitsu: string; body: Promise<Record<string, unknown>> }[] {
	const answered: { kitsu: string; body: Promise<Record<string, unknown>> }[] = [];
	page.on('response', (resp) => {
		if (new URL(resp.url()).pathname !== '/api/availability') return;
		const asked = JSON.parse(resp.request().postData() ?? '{}') as { kitsu_id?: string };
		const body = resp.text().then((t) => JSON.parse(t) as Record<string, unknown>);
		// A body still unread when the app stops or the page moves on is
		// never read: only an answer a test awaits may fail it.
		body.catch(() => {});
		answered.push({ kitsu: asked.kitsu_id ?? '', body });
	});
	return answered;
}

/** Every check the page sends for one of `shows`, in the order sent,
 *  with how it has ended so far: still open, answered, or failed (an
 *  aborted request fails). */
function checksSent(page: Page, shows: Show[]): { kitsu: string; state: 'open' | 'finished' | 'failed' }[] {
	const sent: { kitsu: string; state: 'open' | 'finished' | 'failed' }[] = [];
	const of = new Map<Request, (typeof sent)[number]>();
	page.on('request', (q) => {
		if (new URL(q.url()).pathname !== '/api/availability') return;
		const { kitsu_id: kitsu = '' } = JSON.parse(q.postData() ?? '{}') as { kitsu_id?: string };
		if (!shows.some((show) => show.kitsu === kitsu)) return;
		const check: (typeof sent)[number] = { kitsu, state: 'open' };
		sent.push(check);
		of.set(q, check);
	});
	page.on('requestfinished', (q) => {
		const check = of.get(q);
		if (check) check.state = 'finished';
	});
	page.on('requestfailed', (q) => {
		const check = of.get(q);
		if (check) check.state = 'failed';
	});
	return sent;
}

/** The MyAnimeList entries `site` was asked about, in the order asked. */
function entriesAsked(sites: VideoSites, site: 'megaplay' | 'zokoanime'): number[] {
	return sites
		.askedOf(site)
		.map((a) => /^\/stream\/mal\/(\d+)\//.exec(a.url)?.[1])
		.filter((m): m is string => m !== undefined)
		.map(Number);
}

test("a search draws every card at once and keeps it in place, marking the show the backend found on no site", async () => {
	test.setTimeout(120_000);
	const sites = await videoSites({
		megaplay: everyEpisode(A),
		zokoanime: everyEpisode(D),
		hianime: hianimeLacking(B)
	});
	const { app, page } = await launchWith(sites, [A, B, C, D]);
	try {
		const answered = checksAnswered(page);
		await routePages(page, { found: { four: [A, B, C, D] }, home: [] });
		await search(page, 'four');
		const ids = [A, B, C, D].map((s) => s.kitsu);
		await expect.poll(() => order(page), { timeout: 30_000 }).toEqual(ids);
		await expect(card(page, B)).toContainText('No video', { timeout: 60_000 });
		// Every site answered for B: megaplay and zokoanime with their
		// cards, hianime with its empty search.
		expect(entriesAsked(sites, 'megaplay')).toContain(B.mal);
		expect(entriesAsked(sites, 'zokoanime')).toContain(B.mal);
		expect(sites.askedOf('hianime').map((a) => a.url)).toContain('/search?keyword=Show+B');
		expect(await order(page)).toEqual(ids);
		// The other three cards are read once the backend has answered
		// each: A and D carried, C not known, hianime being down for it.
		const verdict = async (show: Show) => {
			await expect
				.poll(() => answered.some((a) => a.kitsu === show.kitsu), { timeout: 60_000 })
				.toBe(true);
			return answered.find((a) => a.kitsu === show.kitsu)!.body;
		};
		expect(await verdict(A)).toMatchObject({ available: true });
		expect(await verdict(C)).toMatchObject({ available: false, unsettled: 'unanswered' });
		expect(await verdict(D)).toMatchObject({ available: true });
		for (const show of [A, C, D]) await expect(card(page, show)).not.toContainText('No video');
		// A dimmed card still opens its show page.
		await card(page, B).getByRole('link').first().click();
		await expect.poll(() => new URL(page.url()).pathname, { timeout: 30_000 }).toBe(`/anime/${B.kitsu}`);
	} finally {
		await stopApp(app);
		sites.close();
	}
});

test("Home's rows leave out the finished show every site said no to, and keep the rest", async () => {
	test.setTimeout(120_000);
	const sites = await videoSites({ megaplay: everyEpisode(A), hianime: hianimeLacking(B) });
	const { app, page } = await launchWith(sites, [A, B, C]);
	try {
		await routePages(page, { found: { three: [A, B, C] }, home: [A, B, C] });
		// The search's checks teach the backend what each site said.
		await search(page, 'three');
		await expect(card(page, B)).toContainText('No video', { timeout: 60_000 });
		// Home, read again, asks the backend's batch, which answers from
		// what the checks kept.
		const batch = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/availability/batch');
		await page.getByRole('link', { name: /^home$/i }).first().click();
		// Its answer is the backend's own: A carried, B on no site, C not
		// known, as hianime was down for it.
		expect(JSON.parse(await (await batch).text())).toMatchObject({
			cached: { [A.kitsu]: true, [B.kitsu]: false }
		});
		const rows = page.locator('main');
		await expect(rows.getByText(A.title).first()).toBeVisible({ timeout: 30_000 });
		await expect(rows.getByText(C.title).first()).toBeVisible();
		await expect(rows.getByText(B.title)).toHaveCount(0);
	} finally {
		await stopApp(app);
		sites.close();
	}
});

/** Eight shows no site has, for a cold search. */
const cold: Show[] = Array.from({ length: 8 }, (_, i) => ({
	kitsu: String(9201 + i),
	mal: 6201 + i,
	title: `Cold ${i + 1}`
}));

test("a cold search asks megaplay, zokoanime and hianime in turn at each site's pace", async () => {
	test.setTimeout(180_000);
	const sites = await videoSites({ hianime: hianimeLacking(...cold) });
	const { app, page } = await launchWith(sites, cold);
	try {
		await routePages(page, { found: { cold }, home: [] });
		await search(page, 'cold');
		const hianimeAsked = (show: Show) =>
			sites
				.askedOf('hianime')
				.find((a) => new URLSearchParams(a.url.split('?')[1]).get('keyword') === show.title)?.at;
		// Three shows asked of every site: none carries them.
		await expect
			.poll(() => cold.filter((show) => hianimeAsked(show) !== undefined).length, { timeout: 60_000 })
			.toBeGreaterThanOrEqual(3);
		const megaplay = sites.askedOf('megaplay').filter((a) => a.url.startsWith('/stream/mal/'));
		const zokoanime = sites.askedOf('zokoanime').filter((a) => a.url.startsWith('/stream/mal/'));
		// Each site's card requests start at least a second apart. They
		// are seen here as they arrive, each after its transport started,
		// so the floor leaves room for that start to vary; unpaced, they
		// would arrive milliseconds apart.
		for (const asked of [megaplay, zokoanime]) {
			for (let i = 1; i < asked.length; i++) {
				expect(asked[i].at - asked[i - 1].at, asked[i].url).toBeGreaterThanOrEqual(900);
			}
		}
		// Each show hianime was asked about was asked of megaplay before
		// zokoanime, and of zokoanime before hianime.
		const firstAt = (list: { url: string; at: number }[], needle: string) =>
			list.find((a) => a.url.includes(needle))?.at;
		for (const show of cold.filter((s) => hianimeAsked(s) !== undefined)) {
			const m = firstAt(megaplay, `/mal/${show.mal}/`);
			const z = firstAt(zokoanime, `/mal/${show.mal}/`);
			expect(m, show.title).toBeDefined();
			expect(z, show.title).toBeDefined();
			expect(m).toBeLessThan(z!);
			expect(z).toBeLessThan(hianimeAsked(show)!);
		}
	} finally {
		await stopApp(app);
		sites.close();
	}
});

/** How long the backend gives a card's request before cutting it
 *  (CARD_BUDGET, backend/src/sources/by_number/pacer.rs). */
const CARD_BUDGET_MS = 6_000;

test('leaving a search drops the checks it still had waiting at a site\'s pace', async () => {
	test.setTimeout(180_000);
	const again: Show = { kitsu: '9301', mal: 6301, title: 'Again 1' };
	// megaplay and zokoanime hold their answers about the search's
	// shows: the first one megaplay is asked about keeps its turn until
	// the backend cuts it, a card's budget later, and every other check
	// waits behind it. None of the search's can be answered before that
	// first one has been cut at both sites, two budgets on.
	const sites = await videoSites({
		hianime: hianimeLacking(...cold, again),
		holding: (_site, mal) => cold.some((show) => show.mal === mal)
	});
	const { app, page } = await launchWith(sites, [...cold, again]);
	try {
		let leftForHome = false;
		// Home reads its show's entry as the search's are read.
		await routePages(page, {
			found: { cold, again: [again] },
			home: [],
			watched: () => (leftForHome ? again : null)
		});
		const checks = checksSent(page, cold);
		await search(page, 'cold');
		await expect.poll(() => entriesAsked(sites, 'megaplay').length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
		const heldAt = sites.askedOf('megaplay')[0].at;
		await expect
			.poll(() => checks.filter((c) => c.state === 'open').length, { timeout: 30_000 })
			.toBeGreaterThanOrEqual(2);
		// Home's Continue row is now a show the viewer watched, which
		// Home checks in the background, a card's check at megaplay's
		// pace like the search's.
		leftForHome = true;
		await page.getByRole('link', { name: /^home$/i }).first().click();
		await expect.poll(() => new URL(page.url()).pathname).toBe('/');
		// Every check the search sent ends failed, as an aborted request
		// does: none answered.
		await expect
			.poll(() => checks.map((c) => c.state), { timeout: 30_000 })
			.toEqual(checks.map(() => 'failed'));
		expect(
			Date.now() - heldAt,
			'the search was left before its held check could be cut at both sites (two card budgets)'
		).toBeLessThan(2 * CARD_BUDGET_MS);
		const askedOnceLeft = entriesAsked(sites, 'megaplay').filter((m) => m !== again.mal);
		// Then whatever megaplay still holds is answered. Home's show is
		// the next it is asked about: had the backend kept the search's
		// checks waiting their turn, they would have come first.
		sites.release();
		await expect.poll(() => entriesAsked(sites, 'megaplay'), { timeout: 60_000 }).toContain(again.mal);
		expect(new URL(page.url()).pathname).toBe('/');
		expect(entriesAsked(sites, 'megaplay').filter((m) => m !== again.mal)).toEqual(askedOnceLeft);
		expect(checks.map((c) => c.state)).toEqual(checks.map(() => 'failed'));
	} finally {
		await stopApp(app);
		sites.close();
	}
});
