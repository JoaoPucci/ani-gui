// Acceptance: a Play click that waits for where it goes acts on nothing
// once the viewer has moved on.
//
// Play asks the backend which episode it goes to (`POST
// /api/availability/steps`). When that answer is not in yet, the click
// waits for it. The viewer can move on meanwhile, or the page can go:
// the click must then start no play, mark no episode started and
// navigate nowhere.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, tick, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { forgetNavigationListeners, startNavigation } from './navigation';
import { fakeSteps } from '../../src/test/steps-fake';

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

import { goto } from '$app/navigation';
import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { readPosition } from '../../src/lib/play/watch-position';
import { m } from '../../src/lib/paraglide/messages';

import type {
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import { StepsBook } from '../../src/lib/availability/steps-book.svelte';
import { askSteps } from '../../src/lib/availability/steps-ask';
import { availabilityAnswer, sessionAnswer } from '../answers';

const KITSU_ID = '43';
const TITLE = 'Waiting Show';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	vi.mocked(goto).mockClear();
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

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const playButton = () =>
	Array.from(target.querySelectorAll('button')).find((b) =>
		(b.textContent ?? '').includes(m.detail_play_button_episode_one())
	) ?? null;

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

/** Serves a show of `count` episodes whose steps answers wait for the
 *  case to release them; records the plays the page starts (not its
 *  warms). The count is the case's own, so no answer kept from another
 *  case answers its page at once. */
function serve(count: number) {
	const plays: string[] = [];
	let release!: () => void;
	const held = new Promise<void>((r) => (release = r));
	let asked = 0;
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, count), status: 'finished' })
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(count))
		),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: count,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			asked += 1;
			await held;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.post(`${API_BASE}/api/play`, async ({ request }) => {
			const body = (await request.json()) as { episode?: string; prefetch?: boolean };
			if (!body.prefetch) plays.push(body.episode ?? '');
			return HttpResponse.json<CreateSessionResponse>(
				sessionAnswer({
					session_id: `session-${body.episode}`,
					media_url: `${API_BASE}/s/session-${body.episode}/master.m3u8`,
					media_kind: 'hls'
				})
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	return { plays, release, asked: () => asked };
}

/** Whether episode 1 was marked started (watch-position `markStarted`). */
const started = () => readPosition(KITSU_ID, 1) !== null;

describe('detail route — a Play click waiting for where it goes', () => {
	it('starts nothing once a navigation away started during the wait', async () => {
		const show = serve(21);
		app = mount(DetailPage, { target });
		await until(() => playButton() !== null && show.asked() > 0, 'the Play button');
		playButton()!.click();
		startNavigation();
		show.release();
		await new Promise((r) => setTimeout(r, 100));
		await tick();
		expect(show.plays).toEqual([]);
		expect(started()).toBe(false);
		expect(goto).not.toHaveBeenCalled();
	});

	it('starts nothing once the page went during the wait', async () => {
		const show = serve(22);
		app = mount(DetailPage, { target });
		await until(() => playButton() !== null && show.asked() > 0, 'the Play button');
		playButton()!.click();
		unmount(app);
		app = null;
		show.release();
		await new Promise((r) => setTimeout(r, 100));
		expect(show.plays).toEqual([]);
		expect(started()).toBe(false);
		expect(goto).not.toHaveBeenCalled();
	});

	it('opens no download dialog once a navigation away started during the wait', async () => {
		const show = serve(24);
		app = mount(DetailPage, { target });
		const download = () =>
			Array.from(target.querySelectorAll('button')).find((b) =>
				(b.textContent ?? '').includes(m.detail_download_button())
			) ?? null;
		await until(() => download() !== null && show.asked() > 0, 'the Download button');
		download()!.click();
		startNavigation();
		show.release();
		await new Promise((r) => setTimeout(r, 100));
		await tick();
		expect(target.querySelector('[role="dialog"]')).toBeNull();
	});

	it('starts nothing once the viewer started another play during the wait', async () => {
		// Play waits; the viewer picks episode 3 from the list meanwhile,
		// which plays at once. Play's answer landing after is the viewer's
		// earlier click, passed over by the later one.
		const show = serve(27);
		app = mount(DetailPage, { target });
		const tile = (n: number) =>
			target.querySelector<HTMLButtonElement>(`[data-ep-num="${n}"] button.ep-tile`);
		await until(
			() => playButton() !== null && tile(3) !== null && show.asked() > 0,
			'the Play button and the episode list'
		);
		playButton()!.click();
		tile(3)!.click();
		await until(() => show.plays.length > 0, "the picked episode's play");
		show.release();
		await new Promise((r) => setTimeout(r, 100));
		await tick();
		expect(show.plays).toEqual(['3']);
		expect(started()).toBe(false);
		expect(vi.mocked(goto).mock.calls.length).toBeLessThanOrEqual(1);
	});

	it('plays once the answer lands while the viewer stays', async () => {
		const show = serve(23);
		app = mount(DetailPage, { target });
		await until(() => playButton() !== null && show.asked() > 0, 'the Play button');
		playButton()!.click();
		show.release();
		await until(() => show.plays.length > 0, 'the play');
		expect(show.plays).toEqual(['1']);
		expect(started()).toBe(true);
	});

	it('has where the player goes from the episode it opens on answered as it opens', async () => {
		// The player draws its Previous and Next buttons from that answer:
		// a player asking its first question then is answered at once, as
		// it always drew them at once. History at 12 watched through:
		// Play continues at 13, which no other case here plays, so no
		// answer kept from another case is the one found.
		const show = serve(25);
		server.use(
			http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
				HttpResponse.json<HistoryRowByKitsu | null>({ id: 'show-25', ep_no: '12', title: TITLE })
			),
			http.get(`${API_BASE}/api/history/show-25/number`, () =>
				HttpResponse.json<HistoryNumber | null>({ ep_no: '12' })
			)
		);
		app = mount(DetailPage, { target });
		const continueButton = () =>
			Array.from(target.querySelectorAll('button')).find((b) =>
				(b.textContent ?? '').includes(m.detail_play_button_continue())
			) ?? null;
		await until(() => show.asked() > 0, 'the question where Play goes');
		show.release();
		await until(() => continueButton() !== null, 'the Continue button');
		continueButton()!.click();
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		// `drawAnswered` reads what is kept, asking nothing.
		await until(
			() =>
				new StepsBook(askSteps).drawAnswered('player', {
					cap: null,
					extras: [],
					playing: 13,
					kitsu_id: KITSU_ID,
					mode: 'sub'
				}) !== undefined,
			'the answer for the player to be in'
		);
	});
});

describe('detail route — the questions about where Play goes', () => {
	it('are asked no more once the page went', async () => {
		serve(26);
		let asked = 0;
		let firstAt: number | undefined;
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, () => {
				asked += 1;
				firstAt ??= Date.now();
				return new HttpResponse(null, { status: 503 });
			})
		);
		app = mount(DetailPage, { target });
		await until(() => asked > 0, 'the first question');
		unmount(app);
		app = null;
		const atLeave = asked;
		// Left while the second wait (1.25 s after the first failure) is
		// still running, so a question asked after it would be seen.
		expect(Date.now() - firstAt!).toBeLessThan(1250);
		// Past the first two waits before a question is asked again.
		await new Promise((r) => setTimeout(r, 1400));
		expect(asked).toBe(atLeave);
	});
});
