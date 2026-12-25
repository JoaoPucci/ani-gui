// Acceptance: a warm that failed is not fired again while nothing it
// stands on changed.
//
// The show page warms the episode its Play button names, and the play
// page the episodes it may go on to. A warm is a walk of the video
// sources, and each page's warm effect runs again on every redraw of
// what it reads. Two redraws change nothing a warm was asked for, and
// walk no warm that failed again:
//
// - On the play page, with the video sources on, Next stopped at an
//   episode nobody has says when to ask again (the backend's
//   `stopped_at_hole`, every minute), and the page asks the same
//   question again then and draws the same answer, as long as it stays
//   open.
// - On the show page, a page of episodes landing (the next page,
//   fetched ahead) rebuilds the grid it warms from.
//
// A change the backend says in what the sources keep is a real one,
// and a warm that failed is walked again for it, once.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { forgetNavigationListeners } from './navigation';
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
vi.mock('$lib/account/push-watched', () => ({
	syncWatchedToTrackers: vi.fn(async () => {})
}));

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { factsSeen } from '../../src/lib/availability/steps-facts';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import type { Steps, StepsAsk, StepsAsks } from '../../src/lib/availability/steps';
import { availabilityAnswer, errorAnswer } from '../answers';

const KITSU_ID = '91';
const TITLE = 'Warmed Once Show';
/** How long the play page's answer holds for, in seconds: short, so a
 *  case sees it lapse several times (the backend's is a minute). */
const RECHECK_IN = 0.2;

type EsHandler = (ev: MessageEvent) => void;
class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	listeners: Record<string, EsHandler[]> = {};
	closed = false;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	addEventListener(name: string, handler: EsHandler) {
		(this.listeners[name] ??= []).push(handler);
	}
	close() {
		this.closed = true;
	}
	dispatch(name: string, data?: string) {
		const ev = { data: data ?? '', type: name } as unknown as MessageEvent;
		for (const h of this.listeners[name] ?? []) h(ev);
	}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
// A page of episodes held, released as the case ends.
let releasePage: () => void = () => {};

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	forgetNavigationListeners();
	FakeEventSource.instances.length = 0;
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	releasePage();
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
});

/** The video sources' switch in the state `on` names, and a backend
 *  launched in it: no steps answer kept from another case is taken
 *  again. */
function switchState(on: boolean, name: string) {
	factsSeen(`${name}-${on}-before`);
	factsSeen(`${name}-${on}`);
	if (!on) return;
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
}

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}`);
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function kitsuEpisodes(from: number, to: number): KitsuEpisode[] {
	return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => ({
		id: `ep-${from + i}`,
		number: from + i,
		relative_number: from + i,
		canonical_title: `Episode ${from + i}`,
		synopsis: null,
		thumbnail: null,
		length: 24,
		airdate: '2019-01-01',
		season_number: null
	}));
}

/** The backend both pages read for a finished show of `count`
 *  episodes, watched to 10. Kitsu's pages hold 20 episodes; every page
 *  past the first is held until `releasePage`. The steps answers are
 *  `steps`'s; the questions `own` names are counted. */
function serveShow(options: {
	count: number;
	config?: Config;
	own?: (ask: StepsAsk) => boolean;
	steps?: (ask: StepsAsk) => Steps;
}) {
	const asked = { count: 0 };
	let release!: () => void;
	const held = new Promise<void>((r) => (release = r));
	releasePage = release;
	const pages: number[] = [];
	server.use(
		http.get(`${API_BASE}/api/settings`, () =>
			HttpResponse.json<Config>(options.config ?? appConfig())
		),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, options.count),
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: options.count,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, async ({ request }) => {
			const n = Number(new URL(request.url).searchParams.get('page') ?? '1');
			pages.push(n);
			if (n > 1) await held;
			return HttpResponse.json<KitsuEpisode[]>(
				kitsuEpisodes((n - 1) * 20 + 1, Math.min(n * 20, options.count))
			);
		}),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>({ id: 'row-warm', ep_no: '10', title: TITLE })
		),
		http.get(`${API_BASE}/api/history/row-warm/number`, () =>
			HttpResponse.json<HistoryNumber | null>({ ep_no: '10' })
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: options.count,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			if (options.own && body.asks.some(options.own)) asked.count += 1;
			return HttpResponse.json<{ steps: Steps[] }>({
				steps: options.steps ? body.asks.map(options.steps) : fakeSteps(body.asks)
			});
		}),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
	return { asked, pages, release };
}

describe('the show page — a warm that failed', () => {
	/** Every warm the page sends fails, as a walk that found nothing
	 *  playable does; the episodes warmed are recorded in order. */
	function failWarms() {
		const warmed: string[] = [];
		server.use(
			http.post(`${API_BASE}/api/play`, async ({ request }) => {
				const body = (await request.json()) as { episode?: string; prefetch?: boolean };
				if (body.prefetch) warmed.push(body.episode ?? '');
				return errorAnswer(502, { kind: 'upstream', key: 'error.upstream' });
			})
		);
		return warmed;
	}

	for (const on of [false, true]) {
		it(`is not walked again when the next page of episodes lands, with the switch ${on ? 'on' : 'off'}`, async () => {
			switchState(on, 'warm-once-show');
			const show = serveShow({ count: 40 });
			const warmed = failWarms();
			app = mount(DetailPage, { target });
			// Watched to 10: Play names 11, and the page warms it. It fails.
			await until(() => warmed.includes('11'), 'the warm of episode 11');
			await until(() => show.pages.includes(2), 'the next page fetched ahead');
			await pause(100);
			// The next page lands, and the grid is drawn again from it.
			show.release();
			await pause(300);
			expect(warmed.filter((ep) => ep === '11')).toHaveLength(1);
		});
	}

	it('is walked again once the backend says what the sources keep changed', async () => {
		switchState(true, 'warm-once-show-moved');
		const show = serveShow({ count: 40 });
		const warmed = failWarms();
		app = mount(DetailPage, { target });
		await until(() => warmed.includes('11'), 'the warm of episode 11');
		await until(() => show.pages.includes(2), 'the next page fetched ahead');
		// A response says the sources keep something new, and the grid is
		// drawn again.
		factsSeen('warm-once-show-moved-after');
		show.release();
		await until(() => warmed.filter((ep) => ep === '11').length === 2, 'the warm asked again');
		await pause(300);
		expect(warmed.filter((ep) => ep === '11')).toHaveLength(2);
	});
});

describe('the play page — a warm that failed', () => {
	/** Whether `ask` is the player's own question about its steps. */
	const playerAsk = (ask: StepsAsk) => ask.playing !== undefined;
	/** The backend's answer with Next stopped at episode 6, which nobody
	 *  has: the step on is shut, and the answer holds a short while. */
	const stoppedAtHole = (ask: StepsAsk): Steps => {
		const steps = fakeSteps([ask])[0];
		if (!steps.around) return steps;
		return {
			...steps,
			around: { ...steps.around, next: { ...steps.around.next, open: false } },
			recheck_in: RECHECK_IN
		};
	};
	const warms = () =>
		FakeEventSource.instances.filter((es) => new URL(es.url).searchParams.get('prefetch') === '1');
	/** Fail every open warm, as a walk that found nothing playable does. */
	const failOpen = () => {
		for (const es of warms()) {
			if (!es.closed)
				es.dispatch('error', JSON.stringify({ kind: 'upstream', key: 'error.upstream' }));
		}
	};
	/** Fail every warm as it opens until none has opened for a while,
	 *  or two seconds pass: each episode the page warms has then failed
	 *  once. How many were sent. */
	async function failUntilQuiet() {
		const deadline = Date.now() + 2000;
		let seen = -1;
		while (warms().length !== seen && Date.now() < deadline) {
			seen = warms().length;
			failOpen();
			await pause(100);
		}
		return warms().length;
	}
	/** Fail every warm that opens until `done` holds. */
	async function failUntil(done: () => boolean, what: string) {
		const deadline = Date.now() + 8000;
		while (!done()) {
			if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
			failOpen();
			await pause(20);
		}
		failOpen();
	}

	beforeEach(() => {
		g.EventSource = FakeEventSource;
	});

	it('is not walked again while Next stopped at a hole lapses and is drawn again unchanged', async () => {
		switchState(true, 'warm-once-player');
		// With resolution caching on, the page warms the strip's episodes.
		const show = serveShow({
			count: 12,
			config: { ...appConfig(), cache_resolutions: true },
			own: playerAsk,
			steps: stoppedAtHole
		});
		setUrl(`/play/${KITSU_ID}`, { session: 'session-five', episode: '5', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => warms().length > 0, 'the first warm');
		const sent = await failUntilQuiet();
		// The answer lapses and is asked again, and drawn again, several
		// times over while the page stays open.
		const before = show.asked.count;
		await failUntil(() => show.asked.count >= before + 3, 'the question asked again three times');
		await pause(100);
		expect(warms()).toHaveLength(sent);
	});

	it('is walked again once the backend says what the sources keep changed', async () => {
		switchState(true, 'warm-once-player-moved');
		const show = serveShow({
			count: 12,
			config: { ...appConfig(), cache_resolutions: true },
			own: playerAsk,
			steps: stoppedAtHole
		});
		setUrl(`/play/${KITSU_ID}`, { session: 'session-five', episode: '5', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => warms().length > 0, 'the first warm');
		const sent = await failUntilQuiet();
		const first = show.asked.count;
		await failUntil(() => show.asked.count >= first + 2, 'the question asked again twice');
		expect(warms()).toHaveLength(sent);
		factsSeen('warm-once-player-moved-after');
		// Each episode is walked once more, and no more after that.
		await until(() => warms().length > sent, 'the warms asked again');
		const again = await failUntilQuiet();
		expect(again).toBe(2 * sent);
		const before = show.asked.count;
		await failUntil(() => show.asked.count >= before + 2, 'the question asked again twice more');
		await pause(100);
		expect(warms()).toHaveLength(again);
	});

	it('is walked again when the viewer comes back to the episode it was warmed from', async () => {
		// Moving away and back is the viewer changing the episode: a
		// visit of its own, which asks the warm again.
		switchState(false, 'warm-once-player-back');
		serveShow({ count: 12 });
		const ofEpisode = (episode: string) =>
			warms().filter((es) => new URL(es.url).searchParams.get('episode') === episode);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-five', episode: '5', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => ofEpisode('6').length === 1, 'the warm of episode 6');
		failOpen();
		setUrl(`/play/${KITSU_ID}`, { session: 'session-three', episode: '3', kind: 'mp4' });
		await until(() => ofEpisode('4').length === 1, 'the warm of episode 4');
		failOpen();
		setUrl(`/play/${KITSU_ID}`, { session: 'session-five-again', episode: '5', kind: 'mp4' });
		await until(() => ofEpisode('6').length === 2, 'the warm of episode 6 asked again');
	});

	it('warms no tile of the episode Next is shut at, with resolution caching on', async () => {
		switchState(true, 'warm-once-player-shut-tile');
		serveShow({
			count: 12,
			config: { ...appConfig(), cache_resolutions: true },
			steps: stoppedAtHole
		});
		// Episode 7's strip page shows 6 to 10; Next is shut at 8.
		setUrl(`/play/${KITSU_ID}`, { session: 'session-seven', episode: '7', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => warms().length > 0, 'the first warm');
		await failUntilQuiet();
		const episodes = warms().map((es) => new URL(es.url).searchParams.get('episode'));
		expect(episodes).not.toContain('8');
		expect(episodes.length).toBeGreaterThan(0);
	});
});
