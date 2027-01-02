// Acceptance: a dimmed card whose check again never answers lets the
// player go.
//
// The player wires the check again apart from the show page: it blocks
// on its own switch overlay and hands a cleared count to its own switch
// (play-cap-gated-recheck.test.ts). A check the backend took and never
// answered would hold the player behind that overlay for good. Past the
// check's bound the player is free, says it could not check, plays the
// next episode when asked, and the card checks again on the next click.
// With the video sources off the card is one the catalogue does not
// list yet, and with them on one that cannot be played right now.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { forgetNavigationListeners, openPlayerAt } from './navigation';
import { m } from '../../src/lib/paraglide/messages';

vi.mock('$lib/availability/check-bound', () => ({ CHECK_BOUND_MS: 900 }));
vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (href: string | URL) => openPlayerAt(href)),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { fakeSteps } from '../../src/test/steps-fake';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import type { ShowOffer } from '../../src/lib/availability/offer';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import { availabilityAnswer, sessionAnswer } from '../answers';

const KITSU_ID = '42';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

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

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	localStorage.clear();
	forgetNavigationListeners();
	setParams({ id: KITSU_ID });
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	if (app) unmount(app);
	app = null;
	target.remove();
	localStorage.clear();
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge;
	bridge = null;
});

/** With the sources on: one to four play, five is a hole nobody has,
 *  six to ten play. With them off, the catalogue lists four of the ten
 *  aired, so five to ten are not listed yet. */
function offer(on: boolean): ShowOffer | AvailabilityResponse {
	if (!on) return availabilityAnswer({ available: true, episode_count: 4 });
	return {
		available: true,
		episode_count: 4,
		extra_episodes: [],
		known_upto: 10,
		also_playable: [{ from: 6, to: 10 }],
		withheld: [{ from: 5, to: 5, reason: 'not_hosted_yet' }],
		joined: [],
		pending: false,
		revision: 'r4'
	};
}

function episodes(upto: number): KitsuEpisode[] {
	return Array.from({ length: upto }, (_, i) => i + 1).map((n) => ({
		id: `ep-${n}`,
		number: n,
		relative_number: n,
		canonical_title: `Episode ${n}`,
		season_number: 1,
		length: 24,
		synopsis: null,
		airdate: '2019-01-01',
		thumbnail: null
	}));
}

/** The show's checks again: how many were asked, and whether the next
 *  is answered. */
let again = 0;
let answers = false;
/** The signals of the checks again left unanswered. */
let hung: AbortSignal[] = [];

function useBackend(on: boolean) {
	again = 0;
	answers = false;
	hung = [];
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'A Holed Show', 10),
				status: 'finished'
			})
		),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const body = (await request.json()) as { bypass_cache?: boolean };
			if (body.bypass_cache === true) {
				again += 1;
				if (!answers) {
					hung.push(request.signal);
					await new Promise<never>(() => {});
				}
			}
			return HttpResponse.json<ShowOffer | AvailabilityResponse>(offer(on));
		}),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: null,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, ({ request }) => {
			const p = new URL(request.url).searchParams.get('page') ?? '1';
			return HttpResponse.json<KitsuEpisode[]>(p === '1' ? episodes(10) : []);
		}),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/play`, async ({ request }) => {
			const { episode } = (await request.json()) as { episode?: string };
			return HttpResponse.json<CreateSessionResponse>(
				sessionAnswer({
					session_id: `session-${episode}`,
					media_url: `${API_BASE}/s/session-${episode}/master.m3u8`,
					media_kind: 'hls',
					episode: episode ?? '1'
				})
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/tmp'))
	);
}

/** The blocking overlay the player raises while it switches. */
const overlay = () => target.querySelector('[role="status"].backdrop');
/** The card for episode `n` in the player's strip. */
const card = (n: number) =>
	(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;
const next = () =>
	target.querySelector<HTMLButtonElement>(
		`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
	);
const toasts = () => toastStore.items.map((t) => t.message);
/** The episode the player says it is on. */
const current = () => target.querySelector<HTMLButtonElement>('button.ep-current-btn');

describe('play route — a check again that never answers', () => {
	for (const on of [false, true]) {
		it(`lets the player go past the bound and says so, plays Next, and the card checks again, with the switch ${on ? 'on' : 'off'}`, async () => {
			switchState(on, 'play-recheck-bound');
			useBackend(on);
			app = mount(PlayPage, { target });
			await vi.waitFor(
				() =>
					expect(card(5)?.textContent).toContain(
						on ? m.play_episode_held_short() : m.detail_ep_not_listed()
					),
				{ timeout: 5000 }
			);
			await vi.waitFor(() => expect(next()?.disabled).toBe(false), { timeout: 5000 });

			card(5)!.click();
			await vi.waitFor(() => expect(overlay()).not.toBeNull(), { timeout: 3000 });
			await vi.waitFor(() => expect(toasts()).toEqual([m.detail_ep_recheck_failed()]), {
				timeout: 5000
			});
			// Let go as it said so.
			expect(overlay()).toBeNull();
			// The one check this click sent, ended at the bound.
			expect(again).toBe(1);
			expect(hung.map((s) => s.aborted)).toEqual([true]);

			// The player is its own again: Next plays the next episode.
			expect(next()!.disabled).toBe(false);
			next()!.click();
			await vi.waitFor(
				() =>
					expect(current()?.textContent).toContain(
						m.play_episode_nav_current_label({ episode: '2' })
					),
				{ timeout: 5000 }
			);
			expect(overlay()).toBeNull();

			answers = true;
			// On episode 2 the card is still dimmed, and still offered.
			await vi.waitFor(
				() => {
					expect(card(5)?.textContent).toContain(
						on ? m.play_episode_held_short() : m.detail_ep_not_listed()
					);
					expect(card(5)!.disabled).toBe(false);
				},
				{ timeout: 5000 }
			);
			card(5)!.click();
			const still = on
				? m.detail_ep_held_still({ episode: '5' })
				: m.detail_ep_recheck_still_gated();
			await vi.waitFor(() => expect(toasts()).toEqual([m.detail_ep_recheck_failed(), still]), {
				timeout: 5000
			});
			expect(again).toBe(2);
			expect(overlay()).toBeNull();
		});
	}
});
