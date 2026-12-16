// Acceptance: the player's Previous and Next when the backend cannot say
// where they go.
//
// The player draws its steps from the backend's steps route (`POST
// /api/availability/steps`). The route answers on this machine, so it
// fails only while the backend is out of reach; past the short waits it
// is asked again after, the buttons sat disabled reading a bare "Ep",
// and after an episode switch whose question failed they named the
// previous episode's steps and did nothing when pressed. Now they name
// no episode, say they could not check, and a press asks again: it says
// so again while the backend stays out of reach, and steps once it
// answers.
//
// The stream is an mp4 session: an HLS one would ask hls.js for a
// MediaSource happy-dom does not have. The steps reader is the app's
// own, asked again after waits shortened for the test.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, tick, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { playerVideo, playerVideoInSlot } from './player-video';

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
vi.mock('$lib/availability/steps-ask', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/availability/steps-ask')>();
	const { availabilitySteps } = await import('$lib/api');
	return { ...real, askSteps: real.askedAgain(availabilitySteps, [5, 5, 5]) };
});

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
import { availabilityAnswer, errorAnswer } from '../answers';
const KITSU_ID = '57';
const TITLE = 'Stepless Show';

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

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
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

type Posted = Record<string, unknown>;

interface Seen {
	external: Posted[];
	aniskip: string[];
	/** Whether the steps route fails, and how often it was asked; while
	 *  `held` is set, an answer waits for it. */
	steps: { failing: boolean; asked: number; held?: Promise<void> };
}

function useHandlers(extras: string[] = [], autoPlayNext = false): Seen {
	const seen: Seen = { external: [], aniskip: [], steps: { failing: true, asked: 0 } };
	server.use(
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			seen.steps.asked += 1;
			if (seen.steps.held) await seen.steps.held;
			if (seen.steps.failing) return errorAnswer(500);
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.get(`${API_BASE}/api/settings`, () =>
			HttpResponse.json<Config>({ ...appConfig(), auto_play_next: autoPlayNext })
		),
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
					extra_episodes: extras,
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
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, ({ params }) => {
			seen.aniskip.push(String(params.episode));
			return HttpResponse.json<SkipInterval[]>([]);
		}),
		http.post(`${API_BASE}/api/play/external`, async ({ request }) => {
			seen.external.push((await request.json()) as Posted);
			return new HttpResponse(null, { status: 202 });
		})
	);
	return seen;
}

async function mountOnFive() {
	setUrl(`/play/${KITSU_ID}`, { session: 'session-five', episode: '5', kind: 'mp4' });
	app = mount(PlayPage, { target });
	await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
}

const navButton = (label: string) =>
	Array.from(target.querySelectorAll('button.ep-btn')).find(
		(b) => b.getAttribute('aria-label') === label
	) as HTMLButtonElement | undefined;

const said = () => toastStore.items.map((t) => t.message);
/** The streams a step asked for, past the first `before`. */
const stepped = (before: number, episode: string) =>
	FakeEventSource.instances
		.slice(before)
		.some(
			(i) => new RegExp(`[?&]episode=${episode}(&|$)`).test(i.url) && !i.url.includes('prefetch=1')
		);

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

for (const on of [false, true]) {
	describe(`play route — the steps cannot be asked, with the switch ${on ? 'on' : 'off'}`, () => {
		it('names no episode on Previous and Next, and says it could not check', async () => {
			switchState(on, 'labels');
			const seen = useHandlers();
			await mountOnFive();
			await until(() => seen.steps.asked >= 4, 'the question to fail');
			const prev = navButton(m.play_episode_nav_previous_aria_label())!;
			const next = navButton(m.play_episode_nav_next_aria_label())!;
			await until(() => !next.disabled, 'Next to take a press');
			for (const b of [prev, next]) {
				expect(b.disabled).toBe(false);
				expect(b.querySelector('.ep-btn-label')).toBeNull();
				expect(b.getAttribute('title')).toBe(m.detail_ep_recheck_failed());
			}
		});

		it('says so on a press that fails again, and steps once the backend answers', async () => {
			switchState(on, 'press');
			const seen = useHandlers();
			await mountOnFive();
			await until(() => seen.steps.asked >= 4, 'the question to fail');
			const next = () => navButton(m.play_episode_nav_next_aria_label())!;
			await until(() => !next().disabled, 'Next to take a press');
			const before = FakeEventSource.instances.length;
			next().click();
			await until(() => said().includes(m.detail_ep_recheck_failed()), 'the press to say so');
			expect(stepped(before, '6')).toBe(false);
			seen.steps.failing = false;
			next().click();
			await until(() => stepped(before, '6'), 'the next stream, for episode 6');
		});

		it('takes a press on Previous, busy while it asks, and steps once the backend answers', async () => {
			switchState(on, 'previous');
			const seen = useHandlers();
			await mountOnFive();
			await until(() => seen.steps.asked >= 4, 'the question to fail');
			const prev = () => navButton(m.play_episode_nav_previous_aria_label())!;
			await until(() => !prev().disabled, 'Previous to take a press');
			let release!: () => void;
			seen.steps.held = new Promise<void>((r) => (release = r));
			seen.steps.failing = false;
			const before = FakeEventSource.instances.length;
			prev().click();
			await tick();
			expect(prev().getAttribute('aria-busy')).toBe('true');
			release();
			await until(() => stepped(before, '4'), 'the previous stream, for episode 4');
		});

		it('says auto-play could not go on, at the end of an episode whose steps could not be asked', async () => {
			switchState(on, 'autoplay');
			const seen = useHandlers([], true);
			await mountOnFive();
			await until(() => seen.steps.asked >= 4 && playerVideoInSlot(), 'the question to fail');
			const before = FakeEventSource.instances.length;
			playerVideo().dispatchEvent(new Event('ended'));
			await until(() => said().includes(m.detail_ep_recheck_failed()), 'auto-play to say so');
			expect(stepped(before, '6')).toBe(false);
		});
	});
}
