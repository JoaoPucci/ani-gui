// Acceptance: the player's Previous and Next name only the answer to the
// question the player asks now.
//
// The player asks the backend's steps route (`POST
// /api/availability/steps`) where the steps either side of the episode
// playing go, with the count it knows as the cap: Kitsu's once the
// show's details are in, the source's once its check answers. The two
// can close a step differently: on episode 10 of a show Kitsu counts 12
// episodes of and the source 10, Next is open to 11 by Kitsu's count and
// closed by the source's. While the question with the source's count is
// out, Next does not offer 11, the answer to a question the player no
// longer asks: it names no episode, and a press waits for the answer to
// the question asked now, as a step taken before any answer does. Once
// that answer lands, Next is closed, and the press goes nowhere.
//
// The stream is an mp4 session: an HLS one would ask hls.js for a
// MediaSource happy-dom does not have.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';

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
// The app's steps reader, asked again after waits shortened for the
// test (the same three waits, a few milliseconds each), so a question
// that fails is given up within a case.
vi.mock('$lib/availability/steps-ask', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/availability/steps-ask')>();
	const { availabilitySteps } = await import('$lib/api');
	return { ...real, askSteps: real.askedAgain(real.bounded(availabilitySteps), [5, 5, 5]) };
});

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { fakeSteps } from '../../src/test/steps-fake';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';

import type {
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer, errorAnswer } from '../answers';
import { toastStore } from '../../src/lib/toasts/store.svelte';

const KITSU_ID = '59';
const TITLE = 'Counted Steps Show';

type EsHandler = (ev: MessageEvent) => void;
class FakeEventSource {
	url: string;
	listeners: Record<string, EsHandler[]> = {};
	constructor(url: string) {
		this.url = url;
	}
	addEventListener(name: string, handler: EsHandler) {
		(this.listeners[name] ??= []).push(handler);
	}
	close() {}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	g.EventSource = FakeEventSource;
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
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

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

/** The player's backend for a show Kitsu counts 12 episodes of and the
 *  source 10. The source's check is held until `releaseCount`, and the
 *  answer to a question about the episode playing asked with the
 *  source's count until `releaseCounted`. */
function serve(options: { firstHeld?: boolean } = {}) {
	const caps: (number | null | undefined)[] = [];
	let releaseFirst!: () => void;
	const firstHeld = new Promise<void>((r) => (releaseFirst = r));
	if (!options.firstHeld) releaseFirst();
	let releaseCount!: () => void;
	const countHeld = new Promise<void>((r) => (releaseCount = r));
	let releaseCounted!: () => void;
	const countedHeld = new Promise<void>((r) => (releaseCounted = r));
	server.use(
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			const playing = body.asks.filter((ask) => ask.playing !== undefined);
			for (const ask of playing) caps.push(ask.cap);
			await firstHeld;
			if (playing.some((ask) => ask.cap === 10)) await countedHeld;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'finished' })
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, async () => {
			await countHeld;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 10,
					extra_episodes: [],
					episode_count_approximate: false
				})
			);
		}),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
	return { caps, releaseCount, releaseCounted, releaseFirst };
}

const next = () =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.ep-btn')).find(
		(b) => b.getAttribute('aria-label') === m.play_episode_nav_next_aria_label()
	) ?? null;
const prev = () =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.ep-btn')).find(
		(b) => b.getAttribute('aria-label') === m.play_episode_nav_previous_aria_label()
	) ?? null;
/** Whether `button` reads as waiting for where it goes: dimmed as a
 *  shut step is, while still taking a press. */
const pending = (button: HTMLButtonElement | null) =>
	button !== null && !button.disabled && button.classList.contains('ep-btn-pending');
const key = (k: string) =>
	document.body.dispatchEvent(
		new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
	);
const offersEleven = () =>
	next()?.querySelector('.ep-btn-label')?.textContent ===
	m.play_episode_nav_next_label({ episode: '11' });

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

/** The video sources' rollout switch in the state `on` names, and a
 *  backend launched in it: no steps answer kept from another case is
 *  taken again. */
function switchState(on: boolean, name: string) {
	factsSeen(`${name}-${on}-before`);
	factsSeen(`${name}-${on}`);
	if (!on) return;
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
}

afterEach(() => {
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
});
// The question asked again once an answer lapsed, held until the case ends.
let releaseLapse: () => void = () => {};
afterEach(() => releaseLapse());

for (const on of [false, true]) {
	describe(`the player's Next when its count moves, with the switch ${on ? 'on' : 'off'}`, () => {
		it('offers no step from the answer to the count before', async () => {
			switchState(on, 'player-count');
			const show = serve();
			setUrl(`/play/${KITSU_ID}`, { session: 'session-ten', episode: '10', kind: 'mp4' });
			app = mount(PlayPage, { target });
			// Kitsu's count: Next is open to 11.
			await until(() => offersEleven() && next()?.disabled === false, 'Next to offer 11');

			show.releaseCount();
			await until(() => show.caps.includes(10), "the question with the source's count");
			// That question is out: Next offers nothing from the one before,
			// and still takes a press, which waits for the answer.
			for (const wait of [20, 100]) {
				await pause(wait);
				expect(offersEleven(), `after ${wait} ms`).toBe(false);
				expect(pending(next()), `after ${wait} ms`).toBe(true);
			}
			next()!.click();
			await pause(20);
			expect(next()?.getAttribute('aria-busy')).toBe('true');
			show.releaseCounted();
			// The source's count closes it: the press goes nowhere.
			await until(() => offersEleven(), "Next to name 11, the source's answer");
			expect(next()?.disabled).toBe(true);
			await until(() => next()?.getAttribute('aria-busy') !== 'true', 'the press to end');
			await pause(50);
			expect(target.querySelector('.ep-current-btn')?.textContent).toContain(
				m.play_episode_nav_current_label({ episode: '10' })
			);
		});

		it('names no step from an answer that lapsed while the same question is asked again', async () => {
			// With the switch on, the answer says when to ask again; while
			// that question is out, Next draws nothing from the lapsed
			// answer, which it may not give again: it names no episode and
			// still takes a press. With the switch off nothing lapses.
			switchState(on, 'player-lapse');
			const show = serve();
			show.releaseCount();
			show.releaseCounted();
			const again = { armed: false, asked: 0 };
			let release!: () => void;
			const held = new Promise<void>((r) => (release = r));
			releaseLapse = release;
			server.use(
				http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
					const body = (await request.json()) as StepsAsks;
					const steps = fakeSteps(body.asks);
					const playing = body.asks.some((ask) => ask.playing !== undefined);
					if (playing && again.armed) {
						again.asked += 1;
						await held;
					}
					return HttpResponse.json<{ steps: Steps[] }>({
						steps: on && playing ? steps.map((x) => ({ ...x, recheck_in: 1 })) : steps
					});
				})
			);
			const offersSix = () =>
				next()?.querySelector('.ep-btn-label')?.textContent ===
				m.play_episode_nav_next_label({ episode: '6' });
			setUrl(`/play/${KITSU_ID}`, { session: 'session-five', episode: '5', kind: 'mp4' });
			app = mount(PlayPage, { target });
			await until(() => offersSix() && next()?.disabled === false, 'Next to offer 6');
			await pause(200);
			again.armed = true;
			if (!on) {
				// Nothing lapses: Next goes on offering 6.
				await pause(1500);
				expect(again.asked).toBe(0);
				expect(offersSix()).toBe(true);
				return;
			}
			// Past the second the answer holds for, it is asked again, held.
			await until(() => again.asked > 0 && !offersSix(), 'the question asked again');
			expect(pending(next())).toBe(true);
			release();
			await until(() => offersSix() && next()?.disabled === false, 'Next to offer 6 again');
		});

		it('draws both arrows waiting, naming nothing, while the first answer is out mid-series, then names both', async () => {
			switchState(on, 'player-mid');
			const show = serve({ firstHeld: true });
			show.releaseCount();
			setUrl(`/play/${KITSU_ID}`, { session: 'session-five', episode: '5', kind: 'mp4' });
			app = mount(PlayPage, { target });
			await until(() => show.caps.length > 0, 'the first question');
			await until(
				() => pending(prev()) && pending(next()),
				'both arrows to wait for where they go'
			);
			expect(prev()?.querySelector('.ep-btn-label')).toBeNull();
			expect(next()?.querySelector('.ep-btn-label')).toBeNull();

			show.releaseFirst();
			show.releaseCounted();
			await until(
				() =>
					next()?.querySelector('.ep-btn-label')?.textContent ===
						m.play_episode_nav_next_label({ episode: '6' }) &&
					prev()?.querySelector('.ep-btn-label')?.textContent ===
						m.play_episode_nav_prev_label({ episode: '4' }),
				'both arrows to name their episodes'
			);
			expect(prev()?.classList.contains('ep-btn-pending')).toBe(false);
			expect(next()?.classList.contains('ep-btn-pending')).toBe(false);
			expect(prev()?.disabled).toBe(false);
			expect(next()?.disabled).toBe(false);
		});

		it("takes Previous's key on episode 1 while the first answer is out, and goes nowhere", async () => {
			switchState(on, 'player-first');
			const show = serve({ firstHeld: true });
			show.releaseCount();
			setUrl(`/play/${KITSU_ID}`, { session: 'session-one', episode: '1', kind: 'mp4' });
			app = mount(PlayPage, { target });
			await until(() => show.caps.length > 0, 'the first question');
			await until(() => pending(prev()), 'Previous to wait for where it goes');
			expect(prev()?.querySelector('.ep-btn-label')).toBeNull();
			key('p');
			await pause(20);
			expect(prev()?.getAttribute('aria-busy')).toBe('true');
			show.releaseFirst();
			show.releaseCounted();
			// Nothing before episode 1: Previous shuts, the press goes
			// nowhere.
			await until(() => prev()?.disabled === true, 'Previous to shut');
			await until(() => prev()?.getAttribute('aria-busy') !== 'true', 'the press to end');
			expect(prev()?.classList.contains('ep-btn-pending')).toBe(false);
			await pause(50);
			expect(target.querySelector('.ep-current-btn')?.textContent).toContain(
				m.play_episode_nav_current_label({ episode: '1' })
			);
		});
	});
}

for (const on of [false, true]) {
	describe(`a movie's player, with the switch ${on ? 'on' : 'off'}`, () => {
		it('takes no step key, as it draws no steps, once its question failed', async () => {
			switchState(on, 'player-movie');
			const show = serve();
			show.releaseCount();
			let asked = 0;
			server.use(
				http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
					HttpResponse.json<KitsuAnimeRef>({
						...kitsuRef(KITSU_ID, TITLE, 1),
						subtype: 'movie',
						status: 'finished'
					})
				),
				http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
					HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(1))
				),
				http.post(`${API_BASE}/api/availability/steps`, () => {
					asked += 1;
					return errorAnswer(500);
				})
			);
			setUrl(`/play/${KITSU_ID}`, { session: 'session-movie', episode: '1', kind: 'mp4' });
			app = mount(PlayPage, { target });
			// Its question asked and given up, past its waits.
			await until(() => asked >= 4, "the movie's question to fail");
			await pause(50);
			const before = toastStore.items.length;
			key('n');
			key('p');
			await pause(200);
			expect(
				toastStore.items.slice(before).map((t) => t.message),
				'no toast about a step a movie does not have'
			).toEqual([]);
		});
	});
}
