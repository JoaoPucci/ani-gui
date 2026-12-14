// Acceptance: an episode page that fails to load is not asked for again
// until the viewer asks.
//
// The show page drives its episode grid off the URL's `?page=`. When
// Kitsu fails that page, the grid settles on it showing what it can
// without Kitsu — the playable episodes as placeholder tiles, under
// the note that says so — and stays there. It does not ask again on
// its own: a failure that keeps failing (Kitsu down, rate-limited)
// would otherwise be asked for as fast as it can answer, for as long
// as the page is open. Asking again is the viewer's: the Try again
// beside the note.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { delay, http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async () => {}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';

import type { AvailabilityResponse, Config, KitsuAnimeRef, KitsuEpisode } from '../../src/lib/api';
import { availabilityAnswer, errorAnswer } from '../answers';

const KITSU_ID = '41371';
const TITLE = 'Failing Episodes Show';
const EPISODE_COUNT = 30;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	setUrl('/search');
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

function episode(n: number): KitsuEpisode {
	return {
		id: `ep-${n}`,
		number: n,
		relative_number: n,
		season_number: 1,
		canonical_title: `Episode ${n}`,
		synopsis: null,
		airdate: '2020-01-01',
		length: 24,
		thumbnail: null
	} as KitsuEpisode;
}

/** Kitsu's episode list, 20 a page, of a show with EPISODE_COUNT. */
function kitsuPage(p: number): KitsuEpisode[] {
	const out: KitsuEpisode[] = [];
	for (let n = (p - 1) * 20 + 1; n <= Math.min(p * 20, EPISODE_COUNT); n++) out.push(episode(n));
	return out;
}

/**
 * The show's reads, with Kitsu's episode pages answered by `answer`,
 * and every episode-page request counted by its Kitsu page.
 */
function serve(answer: (kitsuPage: number) => 'ok' | 'fail') {
	const asked = new Map<number, number>();
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>(kitsuRef(KITSU_ID, TITLE, EPISODE_COUNT))
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, async ({ request }) => {
			const p = Number(new URL(request.url).searchParams.get('page') ?? '1');
			asked.set(p, (asked.get(p) ?? 0) + 1);
			if (answer(p) === 'fail') {
				// A failure takes a moment, as a real one does. Answered at
				// once, a page that asks again on every failure would never
				// let a timer run, this scenario's own included.
				await delay(20);
				return errorAnswer(503);
			}
			return HttpResponse.json<KitsuEpisode[]>(kitsuPage(p));
		}),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: EPISODE_COUNT,
					extra_episodes: []
				})
			)
		)
	);
	return { asked: (p: number) => asked.get(p) ?? 0 };
}

const note = () => target.querySelector('.ep-grid-foot-warn');
const tile = (n: number) => target.querySelector(`li[data-ep-num="${n}"]`);
const tryAgain = () =>
	Array.from(target.querySelectorAll('button')).find(
		(b) => b.textContent?.trim() === m.detail_episodes_retry()
	) ?? null;

describe('detail route — an episode page that fails to load', () => {
	it('opened on that page, settles on its note and is not asked for again', async () => {
		setUrl(`/anime/${KITSU_ID}`, { page: '2' });
		const kitsu = serve(() => 'fail');

		app = mount(DetailPage, { target });
		await until(() => note() !== null, 'the episodes note');
		const settled = kitsu.asked(2);

		await settle(600);
		expect(kitsu.asked(2)).toBe(settled);
		// The grid shows the page the URL names, from what the page
		// knows without Kitsu: episode 13 opens page 2.
		expect(tile(13)).not.toBeNull();
		expect(tile(1)).toBeNull();
	});

	it('reached from the page before, settles on its note and is not asked for again', async () => {
		setUrl(`/anime/${KITSU_ID}`);
		const kitsu = serve((p) => (p === 2 ? 'fail' : 'ok'));

		app = mount(DetailPage, { target });
		await until(() => tile(1) !== null, 'the first page');
		// Adjacent pages are warmed after a page lands; let that settle.
		await settle(200);

		setUrl(`/anime/${KITSU_ID}`, { page: '2' });
		await until(() => note() !== null, 'the episodes note');
		const settled = kitsu.asked(2);

		await settle(600);
		expect(kitsu.asked(2)).toBe(settled);
		expect(tile(13)).not.toBeNull();
		expect(tile(1)).toBeNull();
	});

	it('is asked for again when the viewer asks, and lands', async () => {
		setUrl(`/anime/${KITSU_ID}`, { page: '2' });
		let kitsuUp = false;
		const kitsu = serve(() => (kitsuUp ? 'ok' : 'fail'));

		app = mount(DetailPage, { target });
		await until(() => tryAgain() !== null, 'the Try again button');
		const before = kitsu.asked(2);

		kitsuUp = true;
		tryAgain()!.click();
		await until(() => note() === null, 'the note to leave');
		expect(kitsu.asked(2)).toBeGreaterThan(before);
		expect(tile(13)?.textContent).toContain('Episode 13');
		expect(tryAgain()).toBeNull();
	});
});
