// Acceptance: a jump whose look never ends lets its button go.
//
// A jump past the episodes the page knows of looks for its episode in
// Kitsu's list first, with the box's button held. A read of the list that
// never answered held it for good, on the show page and in the player.
// Past the check's bound the box goes by what the page knows, as after a
// read that failed.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, flushSync, type Component } from 'svelte';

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
	goto: vi.fn(async (to: string) => {
		const url = new URL(to, 'http://app.test');
		setUrl(url.pathname, Object.fromEntries(url.searchParams));
	}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));
vi.mock('$lib/availability/check-bound', () => ({ CHECK_BOUND_MS: 900 }));

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import PlayRoute from './PlayRoute.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { availabilityAnswer } from '../answers';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';

const KITSU_ID = '7403';
const KITSU_PAGE = 20;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	localStorage.clear();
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

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await pause(5);
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const LISTED = 100;
const rows: KitsuEpisode[] = Array.from({ length: LISTED }, (_, i) => ({
	id: `ep-${i + 1}`,
	number: i + 1,
	relative_number: i + 1,
	canonical_title: `Title ${i + 1}`,
	synopsis: null,
	thumbnail: null,
	length: 24,
	airdate: '2019-01-01',
	season_number: null
}));

/** Opens `route` on a show announced as 48 episodes, 100 listed, whose
 *  fourth page of the list never answers. */
async function open(route: Component) {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/:id`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'Listed Show', 12),
				episode_count: 48,
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/:id`, () =>
			HttpResponse.json<AiringStatus>({
				aired: null,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, async ({ request }) => {
			const p = Number(new URL(request.url).searchParams.get('page') ?? '1');
			if (p === 4) await new Promise<never>(() => {});
			return HttpResponse.json<KitsuEpisode[]>(rows.slice((p - 1) * KITSU_PAGE, p * KITSU_PAGE));
		}),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 48,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	app = mount(route, { target });
	await until(() => cards().length > 0, 'the episodes');
	await pause(200);
}

const cards = () =>
	Array.from(target.querySelectorAll('[data-ep-num]')).map((e) =>
		Number(e.getAttribute('data-ep-num'))
	);
const box = () => target.querySelector<HTMLInputElement>('.jump-input')!;
const go = () => box().form!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
function jump(to: string) {
	box().value = to;
	box().dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
	go().click();
	flushSync();
}

describe.each([
	[
		'the show page',
		DetailPage as Component,
		() => setUrl(`/anime/${KITSU_ID}`),
		Array.from({ length: 12 }, (_, i) => i + 1)
	],
	[
		'the player',
		PlayRoute as Component,
		() => setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' }),
		[1, 2, 3, 4, 5]
	]
])('a jump whose look never ends, on %s', (_where, route, go_to, first) => {
	it('lets the button go and refuses the episode by what is known', async () => {
		go_to();
		await open(route);
		jump('70');
		await pause(300);
		expect(go().disabled).toBe(true);
		await until(() => !go().disabled, 'the button let go', 3000);
		expect(cards()).toEqual(first);
		expect(box().value).toBe('70');
		expect(box().validity.rangeOverflow).toBe(true);
		// The box takes the next one.
		jump('30');
		await until(() => cards().includes(30), 'the episode jumped to');
	});
});
