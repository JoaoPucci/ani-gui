// Acceptance: a play clicked on the detail page opens no player over a
// navigation the viewer started while it resolved.
//
// The click awaits its session and then calls goto for the player.
// The page stays on screen until a navigation the viewer started —
// a link, Back — lands, and a goto in that window cancels the
// navigation they asked for and puts them in the player instead.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, tick, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import {
	forgetNavigationListeners,
	landAt,
	landOnErrorAt,
	openPlayerAt,
	startNavigation,
	startQueryNavigation
} from './navigation';
import { ownedPlays } from './owned-plays';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
// The click's play is judged by `runOwnedPlay`; recording each outcome
// lets a case wait for the page to have acted on it rather than for a
// fixed time (see ./owned-plays).
vi.mock('$lib/play/owned-play', async (importOriginal) =>
	(await import('./owned-plays')).trackOwnedPlays(await importOriginal())
);
// The trackers a watch is sent to, as the page tells them.
vi.mock('$lib/account/push-watched', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/account/push-watched')>()),
	syncWatchedToTrackers: vi.fn(async () => {})
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (href: string | URL) => openPlayerAt(href)),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import { goto } from '$app/navigation';
import { syncWatchedToTrackers } from '$lib/account/push-watched';
import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';

import type {
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import { availabilityAnswer, sessionAnswer } from '../answers';
const KITSU_ID = '42';
const TITLE = 'Finished Show';
/** An episode no warm asks for, so only the click resolves it. */
const CLICKED = 7;

let target: HTMLElement;
/** The watches recorded: each mark-watched the page sent. */
let marked = 0;
/** The episode each mark-watched named. */
let markedEpisodes: string[] = [];
/** The episode the clicked play's session says it plays, when it names
 *  one other than the one asked for. */
let landedOn: string | undefined;
/** Whether the clicked episode's resolve asked the backend to write no
 *  history. */
let recordLater: boolean | undefined;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	vi.mocked(goto).mockReset();
	vi.mocked(goto).mockImplementation(async (href) => openPlayerAt(href));
	vi.mocked(syncWatchedToTrackers).mockClear();
	marked = 0;
	markedEpisodes = [];
	landedOn = undefined;
	recordLater = undefined;
	ownedPlays.length = 0;
	forgetNavigationListeners();
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
});

/** Gives requests the page might still send time to reach the mock
 *  server, so a case that expects none can say so. */
async function settled() {
	for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 10));
}

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

/** The last play the page ran has been judged and acted on: the page
 *  awaits that outcome and registered its wait before this one, so a
 *  navigation, or letting the page go, has happened by the time this
 *  resumes; the tick flushes what it rendered. */
async function playJudged() {
	await until(() => ownedPlays.length > 0, 'a play to be run');
	await Promise.allSettled([ownedPlays[ownedPlays.length - 1]]);
	await tick();
}

const tile = (n: number) =>
	(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;
const overlay = () => target.querySelector('[role="status"].backdrop');

function kitsuEpisodes(count: number): KitsuEpisode[] {
	return Array.from({ length: count }, (_, i) => ({
		id: `ep-${i + 1}`,
		number: i + 1,
		relative_number: i + 1,
		canonical_title: `Episode ${i + 1}`,
		synopsis: null,
		thumbnail: null,
		length: 24,
		airdate: '2019-01-01',
		season_number: null
	}));
}

/** Serves the show; the clicked episode's play waits for `held`. */
function serve(held: Promise<void>, asked: () => void) {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'finished' })
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
		),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 12,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.post(`${API_BASE}/api/play`, async ({ request }) => {
			const body = (await request.json()) as {
				episode?: string;
				prefetch?: boolean;
				record_later?: boolean;
			};
			if (body.episode === String(CLICKED) && !body.prefetch) {
				recordLater = body.record_later;
				asked();
				await held;
			}
			return HttpResponse.json<CreateSessionResponse>(
				sessionAnswer({
					session_id: `session-${body.episode}`,
					media_url: `${API_BASE}/s/session-${body.episode}/master.m3u8`,
					media_kind: 'hls',
					...(body.episode === String(CLICKED) && landedOn !== undefined
						? { episode: landedOn }
						: {})
				})
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
			marked += 1;
			markedEpisodes.push(((await request.json()) as { episode: string }).episode);
			return new HttpResponse(null, { status: 204 });
		}),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
}

describe('detail route — a play that resolves after a navigation started', () => {
	it('opens no player, and lets the page go', async () => {
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		let asked = false;
		serve(held, () => (asked = true));
		app = mount(DetailPage, { target });
		await until(() => tile(CLICKED) !== null, `the tile for episode ${CLICKED}`);

		tile(CLICKED)!.click();
		await until(() => asked, 'the click to ask for its session');
		startNavigation();
		release();
		await playJudged();

		expect(goto).not.toHaveBeenCalled();
		// The page is still on screen until that navigation lands.
		expect(overlay()).toBeNull();
		// Only a play whose player opened is recorded: the history stays
		// as it was, and no tracker hears of it.
		await settled();
		expect(marked).toBe(0);
		expect(syncWatchedToTrackers).not.toHaveBeenCalled();
	});

	// The episode pager is the page's own navigation, and a link to
	// the URL on screen keeps it as it is: the show stays on screen,
	// and the play the viewer clicked is still theirs.
	for (const [what, query] of [
		['the episode pager', { page: '2' }],
		['a link to the URL on screen', {}]
	] as const) {
		it(`opens the player through ${what}`, async () => {
			let release!: () => void;
			const held = new Promise<void>((r) => (release = r));
			let asked = false;
			serve(held, () => (asked = true));
			app = mount(DetailPage, { target });
			await until(() => tile(CLICKED) !== null, `the tile for episode ${CLICKED}`);

			tile(CLICKED)!.click();
			await until(() => asked, 'the click to ask for its session');
			startQueryNavigation(query);
			release();
			await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		});
	}

	it('opens the player while the viewer stays', async () => {
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		let asked = false;
		serve(held, () => (asked = true));
		app = mount(DetailPage, { target });
		await until(() => tile(CLICKED) !== null, `the tile for episode ${CLICKED}`);

		tile(CLICKED)!.click();
		await until(() => asked, 'the click to ask for its session');
		release();
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
	});
});

// A play is recorded only once its player opened: the resolve writes no
// history (`record_later`), and the page records the watch, and tells
// the trackers, once the navigation to the player landed.
describe('detail route — a play records its watch once the player opened', () => {
	async function clickHeld(): Promise<() => void> {
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		let asked = false;
		serve(held, () => (asked = true));
		app = mount(DetailPage, { target });
		await until(() => tile(CLICKED) !== null, `the tile for episode ${CLICKED}`);
		tile(CLICKED)!.click();
		await until(() => asked, 'the click to ask for its session');
		return release;
	}

	it('asks the backend to write no history as the session resolves', async () => {
		const release = await clickHeld();
		expect(recordLater).toBe(true);
		release();
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
	});

	it('records the watch once the navigation to the player landed', async () => {
		let land!: () => void;
		vi.mocked(goto).mockImplementationOnce(
			(href) =>
				new Promise<void>((r) => {
					land = () => {
						openPlayerAt(href);
						r();
					};
				})
		);
		const release = await clickHeld();
		release();
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		await settled();
		expect(marked).toBe(0);
		expect(syncWatchedToTrackers).not.toHaveBeenCalled();
		land();
		await until(() => marked === 1, 'the watch recorded');
		await until(
			() => vi.mocked(syncWatchedToTrackers).mock.calls.length === 1,
			'the trackers told'
		);
	});

	it('marks the watch under the tag a renumbered play landed on, as the session wrote it', async () => {
		// The backend keeps a play that landed on another tag under that
		// tag, written as the session names it; the mark reads the watch
		// back by it. Read back as a number ("7.5"), it would find no row
		// and the watch would be lost.
		landedOn = '7.50';
		const release = await clickHeld();
		release();
		await until(() => marked === 1, 'the watch recorded');
		expect(markedEpisodes).toEqual(['7.50']);
	});

	it('marks the watch under the episode asked for when the play landed on it', async () => {
		const release = await clickHeld();
		release();
		await until(() => marked === 1, 'the watch recorded');
		expect(markedEpisodes).toEqual([String(CLICKED)]);
	});

	it('records nothing when a later navigation overtook the one to the player', async () => {
		// SvelteKit's goto resolves, too, when a later navigation overtook
		// it: the page is somewhere else, and the player never opened.
		vi.mocked(goto).mockImplementationOnce(async () => landAt('/elsewhere'));
		const release = await clickHeld();
		release();
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		await settled();
		expect(marked).toBe(0);
		expect(syncWatchedToTrackers).not.toHaveBeenCalled();
	});

	it('records nothing when the play page threw as it rendered', async () => {
		// The play page threw as it rendered. SvelteKit (2.59.1) leaves
		// that navigation unsettled; this stub settles it where a router
		// that did would: on the player's URL with no error page, and no
		// player opened.
		vi.mocked(goto).mockImplementationOnce(async (href) => landAt(href));
		const release = await clickHeld();
		release();
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		await settled();
		expect(marked).toBe(0);
		expect(syncWatchedToTrackers).not.toHaveBeenCalled();
	});

	it('records nothing when the player route failed and its error page shows', async () => {
		// SvelteKit renders its error page at the player's URL when the
		// route fails: the navigation lands there, and no player opened.
		vi.mocked(goto).mockImplementationOnce(async (href) => landOnErrorAt(href));
		const release = await clickHeld();
		release();
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		await settled();
		expect(marked).toBe(0);
		expect(syncWatchedToTrackers).not.toHaveBeenCalled();
	});

	it('records nothing when the navigation to the player fails, and lets the page go', async () => {
		vi.mocked(goto).mockRejectedValueOnce(new Error('navigation failed'));
		const release = await clickHeld();
		release();
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		await settled();
		expect(marked).toBe(0);
		expect(syncWatchedToTrackers).not.toHaveBeenCalled();
		await until(() => overlay() === null, 'the page let go');
	});
});
