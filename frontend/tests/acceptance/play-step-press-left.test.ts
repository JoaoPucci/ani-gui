// Acceptance: a press on Next before the arrows have filled in, by a
// viewer who leaves while it waits.
//
// Until the player's first steps answer is in, Next names no episode
// and a press on it waits for the answer. A viewer who follows a link
// while it waits has given up on that press: once the answer lands
// nothing is played and nothing is said. A viewer who leaves the player
// takes the question with it, as the page's going cancels it: the press
// is left with no answer, and says nothing of it. Both in either state
// of the video sources switch.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { forgetNavigationListeners, startNavigation } from './navigation';
import { watchPageFetches } from './page-fetches';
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

import { goto } from '$app/navigation';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { fakeSteps } from '../../src/test/steps-fake';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';

const KITSU_ID = '67';
const TITLE = 'Left Midway';

class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	addEventListener() {}
	close() {}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	vi.mocked(goto).mockClear();
	forgetNavigationListeners();
	setParams({ id: KITSU_ID });
	fetches = watchPageFetches();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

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

/** The player's backend for a finished show of twelve; every steps
 *  answer held until the returned release. */
function serve(): { release: () => void; asked: () => number } {
	let release!: () => void;
	const held = new Promise<void>((r) => (release = r));
	let asked = 0;
	server.use(
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			asked += 1;
			await held;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'finished' })
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: 12,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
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
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
	return { release, asked: () => asked };
}

const next = () =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.ep-btn')).find(
		(b) => b.getAttribute('aria-label') === m.play_episode_nav_next_aria_label()
	) ?? null;
/** Whether Next waits for where it goes: dimmed, naming nothing, and
 *  still taking a press. */
const nextWaits = () => {
	const b = next();
	return (
		b !== null &&
		!b.disabled &&
		b.classList.contains('ep-btn-pending') &&
		b.querySelector('.ep-btn-label') === null
	);
};
/** The plays asked for the episode after the one playing, warms aside. */
const playsOfSix = () =>
	FakeEventSource.instances.filter(
		(i) => /[?&]episode=6(&|$)/.test(i.url) && !i.url.includes('prefetch=1')
	);
const isSteps = (f: { method: string; path: string }) =>
	f.method === 'POST' && f.path === '/api/availability/steps';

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

/** The player on episode 5, its steps held, Next pressed while it waits. */
async function pressWhileWaiting(on: boolean, name: string) {
	switchState(on, name);
	const steps = serve();
	setUrl(`/play/${KITSU_ID}`, { session: 'session-five', episode: '5', kind: 'mp4' });
	app = mount(PlayPage, { target });
	await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
	await until(() => steps.asked() > 0 && nextWaits(), 'Next to wait for where it goes');
	next()!.click();
	await until(() => next()?.getAttribute('aria-busy') === 'true', 'the press to wait');
	return steps;
}

for (const on of [false, true]) {
	describe(`the player's Next pressed before the steps are in, with the switch ${on ? 'on' : 'off'}`, () => {
		it('plays nothing and says nothing once the answer lands, for a viewer who followed a link', async () => {
			const steps = await pressWhileWaiting(on, 'press-left-link');
			startNavigation();
			steps.release();
			await fetches.settled('the steps to land', { except: (f) => !isSteps(f) });
			// What the answer set going has run its course.
			await fetches.settled('what the answer set going');
			expect(playsOfSix()).toEqual([]);
			expect(toastStore.items).toEqual([]);
		});

		it('says nothing of the question its going cancelled, for a viewer who left the player', async () => {
			const steps = await pressWhileWaiting(on, 'press-left-page');
			unmount(app!);
			app = null;
			// The page's going cancelled the question the press waits on.
			await until(() => fetches.failed.some(isSteps), 'the steps question cancelled');
			steps.release();
			await fetches.settled('what the cancelled question set going');
			// A press that had not given up would say it could not check.
			expect(toastStore.items).toEqual([]);
			expect(playsOfSix()).toEqual([]);
		});

		it('plays the episode the answer names for a viewer who stayed', async () => {
			// The same press, kept: the case above is not passing for want of a play.
			const steps = await pressWhileWaiting(on, 'press-stayed');
			steps.release();
			await until(() => playsOfSix().length > 0, 'the next episode asked for');
			expect(toastStore.items).toEqual([]);
		});
	});
}
