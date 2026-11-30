// Acceptance: the player at the route's count while extras cannot play.
//
// A show Kitsu counts 12 that hianime lists 14: episodes 13 and 14 play
// only through hianime, and count as extras. While hianime is down the
// player does not offer Next past 12, and once it answers it does
// again.
//
// The stream is an mp4 session, as in play-handoff-kitsu-id.test.ts: an HLS one
// would ask hls.js for a MediaSource happy-dom does not have.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';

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
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { readExtrasReach } from '../../src/lib/availability/extras-reach.svelte';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	ExtrasView,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';
const KITSU_ID = '42';
const TITLE = 'Finished Show';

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
/** How many times the page asked whether extras can play. */
let extrasAsked = 0;
/** How many availability answers the page was sent. */
let availabilityAnswered = 0;

beforeEach(async () => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	await readExtrasReach(async () => ({ unreachable: false }));
	extrasAsked = 0;
	availabilityAnswered = 0;
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	setParams({ id: KITSU_ID });
	setUrl(`/play/${KITSU_ID}`, { episode: '12' });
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

function useShow(unreachable: boolean) {
	server.use(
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
		http.post(`${API_BASE}/api/availability`, () => {
			availabilityAnswered += 1;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 14,
					extra_episodes: [],
					episode_count_approximate: false
				})
			);
		}),

		http.get(`${API_BASE}/api/extras`, () => {
			extrasAsked += 1;
			return HttpResponse.json<ExtrasView>({ unreachable });
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
}

const next = () =>
	target.querySelector(
		`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
	) as HTMLButtonElement | null;

/** Mount the player on episode 12's session. */
async function mountOn12() {
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '12', kind: 'mp4' });
	app = mount(PlayPage, { target });
	await until(() => extrasAsked > 0 && availabilityAnswered > 0, 'the answers');
	await until(() => next() !== null, 'the next-episode button');
	await new Promise((r) => setTimeout(r, 300));
}

describe("the player at the route's count", () => {
	it('offers no Next past it while extras cannot play', async () => {
		useShow(true);
		await mountOn12();
		expect(next()!.disabled).toBe(true);
	});

	it('offers Next past it once extras play', async () => {
		useShow(false);
		await mountOn12();
		await until(() => !next()!.disabled, 'the next-episode button enabled');
	});
});
