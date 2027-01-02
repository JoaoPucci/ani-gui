/**
 * Which video sites the packaged app tries to reach, browsing and then
 * playing, in each state of the video sources' rollout switch.
 *
 * Nothing stands in for the sites here: the backend asks their own
 * hosts, and a test launch's proxy refuses every connection beyond
 * this machine and records it (launch.ts, `outboundAttempts`), so the
 * record, read once the app has stopped, is every host the app tried
 * from its launch until its main process exited, whichever of its
 * parts tried it (the backend's card checks, its play plan, its warm
 * work), and no site is reached. The launch closes its proxy as the
 * main process exits: what the backend tries while it stops after that
 * is refused and not recorded. The pages' own lists are stubbed (Home's rows, the
 * search, the show's entry), and every availability request, the
 * show page's other reads and the play go to the backend, as in
 * video_sources_card_checks.spec.ts.
 *
 * The walk is Home with the show in its rows and on Continue, a
 * search that finds it, its show page, and the Continue card's play.
 * The show is the one sources-play.ts plays, whose MyAnimeList entry
 * the catalogue's kept rows give (lib/e2e-catalogue.cjs).
 *
 * - With the switch on, the hosts tried are the sources' own sites,
 *   which the backend lists (`GET /api/sources`, each source's
 *   descriptor `sites`), and the metadata services: megaplay's and
 *   zokoanime's are tried, as the show is asked for by its
 *   MyAnimeList number.
 * - With it off, neither megaplay's site nor zokoanime's is tried:
 *   the released resolver asks hianime's site alone.
 *
 * A host the app tries that is neither a source's site nor one of the
 * metadata services named below fails both.
 *
 * Electron's spellchecker fetches no dictionary, in either state. On
 * every launch, as the main process first reaches its session, it
 * starts with the system's language and begins loading a dictionary
 * from a Google host, and the app
 * spell-checks nothing: once the walk is over the session has no
 * language to check and the app's profile holds no dictionary. Where
 * Chromium takes the launch's proxy settings (CI's runner), a fetch
 * would also fail the host check above. On a GNOME desktop it takes the
 * desktop's settings instead, and its fetch leaves the machine
 * unrecorded, so the dictionary folder is what sees it there. A
 * dictionary still being fetched when the walk ends is not seen; the
 * language list is. What a play then reaches
 * through a site's answer (the embed hosts a listing names, a stream's
 * delivery network) cannot be seen here, since no site answers; the
 * backend's route tests hold which sources are asked for what
 * (`api/availability_by_number_test.rs`, `api/play_routes_test.rs`).
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from '../policy-guard';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { appInfo, defaultSettings } from '../fixtures/kitsu';
import { cardLinesAnswer, outboundAttempts, packagedBinary, remountFirstPage, stopApp } from '../launch';
import { SETTINGS, SHOW, launchOnSources } from '../sources-play';
import { answer } from '../stubs';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** The sources' sites, as the backend lists them with the switch on:
 *  the test asks the backend for them and requires this list. */
const SITES = ['hianime.fm', 'megaplay.buzz', 'zokoanime.video'];
/** The sites a show is asked for by its MyAnimeList number. */
const BY_NUMBER = ['megaplay.buzz', 'zokoanime.video'];
/** The released resolver's site. */
const RELEASED = ['hianime.fm'];

/** The hosts the app asks for what is not video: the catalogue and its
 *  images, the trackers, and the update check. */
const METADATA = [
	'kitsu.io',
	'media.kitsu.app',
	'graphql.anilist.co',
	'anilist.co',
	'api.myanimelist.net',
	'myanimelist.net',
	'api.github.com',
	'raw.githubusercontent.com'
];

const TITLE = 'Site Hosts Show';

/** The show's Kitsu entry, as the search and Home's lists hand it. */
const ENTRY = {
	id: SHOW.kitsu,
	canonical_title: TITLE,
	english_title: TITLE,
	titles: { en: TITLE },
	slug: 'site-hosts-show',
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

const json = (body: unknown) => ({
	status: 200,
	contentType: 'application/json',
	body: JSON.stringify(body)
});

/** The host of one recorded attempt: `CONNECT host:port`, or
 *  `GET http://host/…`. */
function hostOf(attempt: string): string {
	const connect = /^CONNECT \[?([^\]\s]+?)\]?:\d+$/.exec(attempt);
	if (connect) return connect[1];
	const plain = /^[A-Z]+ (https?:\/\/\S+)$/.exec(attempt);
	if (plain) return new URL(plain[1]).hostname;
	throw new Error(`an attempt the proxy recorded in a form this spec does not read: ${attempt}`);
}

const hostsTried = (app: ElectronApplication) => [...new Set(outboundAttempts(app).map(hostOf))].sort();

/** The pages' requests: Home's rows and the search list the show, the
 *  history has it on Continue, and the rest goes to the backend. Then
 *  the first page is mounted again behind the routes. */
async function routePages(page: Page) {
	let homeAsked: (() => void) | null = null;
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		if (p === '/api/app-info') return answer(r, json(appInfo));
		if (p === '/api/settings') return answer(r, json({ ...defaultSettings, ...SETTINGS }));
		if (p === '/api/history') return answer(r, json([{ id: 'row-1', ep_no: '5', title: TITLE }]));
		if (p === '/api/watched-at') return answer(r, json({ 'row-1': 1_700_000_000 }));
		if (p.startsWith('/api/allmanga-kitsu-map/')) return answer(r, json(SHOW.kitsu));
		if (p.startsWith('/api/history/by-kitsu/')) return answer(r, json(null));
		if (p.startsWith('/api/kitsu/anime/')) {
			return answer(r, p.endsWith(`/${SHOW.kitsu}`) ? json(ENTRY) : { status: 404 });
		}
		if (p === '/api/history/card-lines') {
			return answer(r, json(cardLinesAnswer(r.request().postDataJSON())));
		}
		if (p === '/api/kitsu/trending-anilist') {
			homeAsked?.();
			return answer(r, json([ENTRY]));
		}
		if (p === '/api/kitsu/top-rated') return answer(r, json([ENTRY]));
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === '/api/kitsu/search/page') return answer(r, json({ hits: [ENTRY], next_offset: null }));
		if (p === '/api/kitsu/search') return answer(r, json([ENTRY]));
		if (p === '/api/play/mark-watched') return answer(r, { status: 204 });
		// The rest, the availability checks, the show page's other reads
		// and the play among them, the backend answers; what it would
		// send on beyond this machine the launch's proxy refuses.
		return r.continue();
	});
	await remountFirstPage(page, () => new Promise<void>((resolve) => (homeAsked = resolve)));
}

/** Waits until no availability request the page sent is still open. */
function availabilityQuiet(page: Page): () => Promise<void> {
	const open = new Set<unknown>();
	const isCheck = (url: string) => new URL(url).pathname.startsWith('/api/availability');
	page.on('request', (q) => {
		if (isCheck(q.url())) open.add(q);
	});
	page.on('requestfinished', (q) => void open.delete(q));
	page.on('requestfailed', (q) => void open.delete(q));
	return () =>
		expect
			.poll(() => open.size, { timeout: 60_000, message: 'every availability request answered' })
			.toBe(0);
}

/** Browses Home, a search and the show page, then plays the Continue
 *  card's episode, and waits for the play's answer. */
async function browseThenPlay(page: Page) {
	const quiet = availabilityQuiet(page);
	await routePages(page);
	// Home's rows draw the show by its title; only the search's cards
	// carry their Kitsu id.
	await expect(page.getByText(TITLE).first()).toBeVisible({ timeout: 30_000 });
	await quiet();

	const field = page.getByRole('searchbox');
	await field.fill(TITLE);
	await field.press('Enter');
	await expect(page.locator(`li.card[data-card-id="${SHOW.kitsu}"]`).first()).toBeVisible({ timeout: 30_000 });
	await quiet();

	await page.locator(`li.card[data-card-id="${SHOW.kitsu}"]`).first().getByRole('link').first().click();
	await expect.poll(() => new URL(page.url()).pathname, { timeout: 30_000 }).toBe(`/anime/${SHOW.kitsu}`);
	await quiet();

	await page.getByRole('link', { name: /^home$/i }).first().click();
	// The card itself. While its row is loading the card is not a
	// button, and the region's first button is then the card's delete
	// chip: at opacity 0, yet visible to Playwright. A click resolved
	// to the chip keeps it for its retries, and the chip lets pointer
	// events through to the card's poster, so the click never lands.
	const continueCard = page
		.getByRole('region', { name: /continue watching/i })
		.locator('button.resume-card')
		.first();
	await expect(continueCard).toBeVisible({ timeout: 30_000 });
	// The card's own play, not a warm-up of it (`prefetch`).
	const isPlay = (r: { url(): string }) => {
		const url = new URL(r.url());
		return url.pathname === '/api/play/stream' && !url.searchParams.has('prefetch');
	};
	const over = Promise.race([
		page.waitForEvent('requestfinished', { predicate: isPlay, timeout: 90_000 }),
		page.waitForEvent('requestfailed', { predicate: isPlay, timeout: 90_000 })
	]);
	await continueCard.click();
	await over;
}

/** Electron's spellchecker has fetched nothing: its session has no
 *  language to check, and the app's profile, as the app names it,
 *  holds no dictionary. */
async function noDictionary(app: ElectronApplication) {
	const { languages, userData } = await app.evaluate(({ app: main, session }) => ({
		languages: session.defaultSession.getSpellCheckerLanguages(),
		userData: main.getPath('userData')
	}));
	expect(languages, 'the spellchecker has no language to check').toEqual([]);
	expect(existsSync(userData), `the app's profile is at ${userData}`).toBe(true);
	const folder = path.join(userData, 'Dictionaries');
	const held = existsSync(folder) ? readdirSync(folder) : [];
	expect(held, 'the profile holds no spellchecker dictionary').toEqual([]);
}

/** The sources' sites, as the backend lists them. */
async function sitesListed(page: Page): Promise<string[]> {
	const listed = await page.evaluate(async () => {
		const bridge = window.aniGui;
		const res = await fetch(`${bridge?.apiBase}/api/sources`, {
			headers: { 'x-ani-gui-internal-secret': bridge?.internalSecret ?? '' }
		});
		return (await res.json()) as { sources: { sites: string[] }[] };
	});
	return [...new Set(listed.sources.flatMap((s) => s.sites))].sort();
}

test('with the switch on, the app tries the sources’ own sites and the metadata services, and no other host', async () => {
	test.setTimeout(240_000);
	const { app, page } = await launchOnSources(null, { on: true });
	try {
		expect(await sitesListed(page), 'the sites the backend lists').toEqual(SITES);
		await browseThenPlay(page);
		await noDictionary(app);
	} finally {
		await stopApp(app);
	}
	// Read once the app has stopped: whatever it started after the
	// play's answer, up to its exit, is in the record too.
	const tried = hostsTried(app);
	for (const site of BY_NUMBER) expect(tried, `${site} is asked by number`).toContain(site);
	expect(
		tried.filter((host) => !SITES.includes(host) && !METADATA.includes(host)),
		'a host that is neither a source’s site nor a metadata service'
	).toEqual([]);
});

test('with the switch off, the app tries neither megaplay’s site nor zokoanime’s', async () => {
	test.setTimeout(240_000);
	const { app, page } = await launchOnSources(null, { on: false });
	try {
		await browseThenPlay(page);
		await noDictionary(app);
	} finally {
		await stopApp(app);
	}
	const tried = hostsTried(app);
	for (const site of BY_NUMBER) expect(tried, `${site} is not tried`).not.toContain(site);
	expect(tried, 'the released resolver asks its site').toEqual(expect.arrayContaining(RELEASED));
	expect(
		tried.filter((host) => !RELEASED.includes(host) && !METADATA.includes(host)),
		'a host that is neither the released resolver’s site nor a metadata service'
	).toEqual([]);
});
