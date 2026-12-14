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
		canonical_title: `Kitsu title ${n}`,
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
function serve(
	answer: (kitsuPage: number) => 'ok' | 'fail',
	show: { announced: boolean; availability: 'ok' | 'fail' } = {
		announced: true,
		availability: 'ok'
	}
) {
	const asked = new Map<number, number>();
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, EPISODE_COUNT),
				episode_count: show.announced ? EPISODE_COUNT : null
			})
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
			show.availability === 'fail'
				? errorAnswer(503)
				: HttpResponse.json<AvailabilityResponse>(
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
		expect(tile(13)?.textContent).toContain('Kitsu title 13');
		expect(tryAgain()).toBeNull();
	});

	it('says each failed attempt through a polite status region, the same failure again included', async () => {
		// The note on screen reads the same after a Try again that fails
		// again, so it tells a screen reader nothing. The status region
		// empties while the retry is out and says the failure again when
		// it settles.
		setUrl(`/anime/${KITSU_ID}`, { page: '2' });
		serve(() => 'fail');

		app = mount(DetailPage, { target });
		await until(() => tryAgain() !== null, 'the Try again button');
		const region = target.querySelector<HTMLElement>('.body-col-episodes [role="status"]');
		expect(region).not.toBeNull();
		expect(region!.getAttribute('aria-live')).toBe('polite');
		await until(
			() => region!.textContent?.trim() === m.detail_episodes_error_message(),
			'the region to say the first failure'
		);

		// Every time the region comes to say the failure is one
		// announcement.
		const message = m.detail_episodes_error_message();
		let last = region!.textContent?.trim() ?? '';
		let announced = 0;
		const watch = new MutationObserver(() => {
			const now = region!.textContent?.trim() ?? '';
			if (now === message && last !== message) announced += 1;
			last = now;
		});
		watch.observe(region!, { childList: true, characterData: true, subtree: true });

		for (const attempt of [1, 2]) {
			tryAgain()!.click();
			await until(() => announced === attempt, `the failure said again (attempt ${attempt})`);
			await until(
				() => tryAgain()?.getAttribute('aria-disabled') !== 'true',
				'the retry to settle'
			);
		}
		watch.disconnect();
		expect(announced).toBe(2);
	});

	it('hands the focus its Try again held to the episodes heading as the episodes land', async () => {
		setUrl(`/anime/${KITSU_ID}`, { page: '2' });
		let kitsuUp = false;
		serve(() => (kitsuUp ? 'ok' : 'fail'));

		app = mount(DetailPage, { target });
		await until(() => tryAgain() !== null, 'the Try again button');

		kitsuUp = true;
		const button = tryAgain()!;
		button.focus();
		expect(document.activeElement).toBe(button);
		button.click();
		await until(() => note() === null, 'the note to leave');
		expect(document.activeElement).toBe(target.querySelector('h2.ep-section-heading'));
	});

	it('numbers its placeholder tiles from the page it is on when no count is known', async () => {
		// No announced count and no answer from the provider: the grid
		// has nothing to pad the page with and falls back to numbered
		// tiles. Those are the page's own, not the first page's.
		setUrl(`/anime/${KITSU_ID}`, { page: '2' });
		serve(() => 'fail', { announced: false, availability: 'fail' });

		app = mount(DetailPage, { target });
		await until(() => note() !== null, 'the episodes note');
		await until(() => tile(13) !== null, 'the page-2 placeholder tiles');
		expect(tile(1)).toBeNull();
		expect(tile(24)).not.toBeNull();
		expect(tile(25)).toBeNull();
	});
});

describe('detail route — a page Kitsu answers in part', () => {
	it('shows the episodes Kitsu did answer, under the note', async () => {
		// UI page 2 holds episodes 13 to 24, read from Kitsu's pages 1
		// (episodes 1 to 20) and 2 (21 to 30). Page 2 fails: 13 to 20
		// are Kitsu's, 21 to 24 placeholders.
		setUrl(`/anime/${KITSU_ID}`, { page: '2' });
		serve((p) => (p === 2 ? 'fail' : 'ok'));

		app = mount(DetailPage, { target });
		await until(() => note() !== null, 'the episodes note');
		expect(tile(13)?.textContent).toContain('Kitsu title 13');
		expect(tile(20)?.textContent).toContain('Kitsu title 20');
		expect(tile(21)).not.toBeNull();
		expect(tile(21)?.textContent).not.toContain('Kitsu title 21');
	});
});

describe('detail route — a page past the end', () => {
	it('stops saying its episodes are loading once Kitsu answered with none', async () => {
		// A bookmarked or hand-edited ?page= past the show's end: Kitsu
		// answers with no episodes and there is nothing to pad. The
		// range label used to read "loading" for as long as the page
		// stayed open.
		setUrl(`/anime/${KITSU_ID}`, { page: '9' });
		const kitsu = serve(() => 'ok');

		app = mount(DetailPage, { target });
		await until(() => kitsu.asked(5) > 0, "the page's read");
		await settle(200);
		const range = target.querySelector('.ep-range')?.textContent?.trim();
		expect(range).not.toBe(m.detail_episodes_range_loading());
		expect(range).toBe(m.detail_episodes_range_unavailable());
	});
});

describe('detail route — opening a show', () => {
	it("asks Kitsu for the grid's episode page once", async () => {
		// The page-driving effect starts the first fetch and re-runs on
		// that fetch's own loading flag; asked again then, it sent every
		// show's first episode page twice, and the second answer could
		// land after a Try again had already put the grid right.
		setUrl(`/anime/${KITSU_ID}`);
		const kitsu = serve(() => 'ok');

		app = mount(DetailPage, { target });
		await until(() => tile(1) !== null, 'the first page');
		await settle(300);
		expect(kitsu.asked(1)).toBe(1);
	});
});
