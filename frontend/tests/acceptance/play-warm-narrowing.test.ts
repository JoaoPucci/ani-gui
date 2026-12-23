// Acceptance: the play page's background warm narrows with resolution
// caching off (the default) and keeps its wide fan-out when the user
// opts in.
//
// Each warm opens its own resolve stream, so the FakeEventSource
// instance count is the observable: the page's own resolve plus
// however many warms the plan issued. Warm streams are never
// completed here — the prefetch concurrency cap (2) then holds the
// wide queue at two in flight, which is all the wide case needs to
// prove the fan-out survived the opt-in.
//
// The stream is an mp4 session — happy-dom has no MediaSource.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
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

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';
import { fakeSteps } from '../../src/test/steps-fake';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
const KITSU_ID = '42';
const TITLE = 'Ongoing Show';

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
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

afterEach(() => {
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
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
	throw new Error(
		`timed out waiting for ${what}\n--- streams ---\n${FakeEventSource.instances.map((i) => i.url).join('\n')}`
	);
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

function useShowHandlers(config: Config) {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(config)),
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
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
}

async function mountWithSession() {
	// The session rides the URL (the navigation that puts it there is
	// stubbed in this tier), so every resolve stream the page opens
	// afterwards is a background warm — the thing under test.
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
	app = mount(PlayPage, { target });
}

describe('play route — background warm width follows the caching setting', () => {
	it('warms only the next episode with resolution caching off', async () => {
		useShowHandlers(appConfig());
		await mountWithSession();

		// Exactly one warm, for the next episode.
		await until(() => FakeEventSource.instances.length >= 1, 'the narrow warm to fire');
		await new Promise((r) => setTimeout(r, 250));
		expect(FakeEventSource.instances.length).toBe(1);
		expect(FakeEventSource.instances[0].url).toContain('episode=2');
		expect(FakeEventSource.instances[0].url).toContain('prefetch=1');
	});

	it('warms nothing narrow when Next is stopped at an episode nobody has', async () => {
		// With the video sources on, the backend shuts the step on at an
		// episode no source has: Next and auto-play stop there, so no play
		// goes on to it, and warming it walks the sources for nothing.
		// A backend launched afresh, with the switch on: no steps answer
		// an earlier case kept is taken again.
		factsSeen('narrow-hole-before');
		factsSeen('narrow-hole');
		const w = window as unknown as FlagsBridge;
		bridge = w.aniGui;
		w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
		useShowHandlers(appConfig());
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				return HttpResponse.json<{ steps: Steps[] }>({
					steps: fakeSteps(body.asks).map((x) =>
						x.around
							? { ...x, around: { ...x.around, next: { ...x.around.next, open: false } } }
							: x
					)
				});
			})
		);
		await mountWithSession();

		const next = () =>
			target.querySelector<HTMLButtonElement>(
				`button.ep-btn[aria-label="${m.play_episode_nav_next_aria_label()}"]`
			);
		await until(() => next()?.disabled === true, 'Next to shut');
		await new Promise((r) => setTimeout(r, 250));
		expect(FakeEventSource.instances.map((i) => i.url)).toEqual([]);
	});

	it('keeps the wide strip fan-out when the user opted into caching', async () => {
		useShowHandlers({ ...appConfig(), cache_resolutions: true });
		await mountWithSession();

		// The strip's visible episodes queue behind the concurrency
		// cap; more than one warm stream proves the fan-out survived.
		await until(() => FakeEventSource.instances.length >= 2, 'the wide warms to fire');
	});
});
