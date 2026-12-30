// Acceptance: a dimmed tile whose check again never answers lets the
// show page go.
//
// A click on an episode that cannot be played right now checks the show
// again under the page's loading overlay. A check the backend took and
// never answered held the page for good. Past the check's bound the page
// is free, says it could not check, and the tile checks again. With the
// video sources off the tile is one the catalogue does not list yet, and
// with them on one that cannot be played right now: both are checked.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';

vi.mock('$lib/availability/check-bound', () => ({ CHECK_BOUND_MS: 900 }));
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
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { toastStore } from '../../src/lib/toasts/store.svelte';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { ShowOffer } from '../../src/lib/availability/offer';
import { availabilityAnswer } from '../answers';
import { factsSeen } from '../../src/lib/availability/steps-facts';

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
	w.aniGui = { ...bridge, flags: { ...bridge?.flags, video_sources: true } };
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	localStorage.clear();
	setParams({ id: KITSU_ID });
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
	setUrl(page.url.pathname);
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
		http.get(`${API_BASE}/api/history/by-kitsu/${KITSU_ID}`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/tmp'))
	);
}

/** The blocking overlay the page raises for any long action. */
const overlay = () => target.querySelector('[role="status"].backdrop');
const tile = (n: number) =>
	(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;
const toasts = () => toastStore.items.map((t) => t.message);

describe('show page — a check again that never answers', () => {
	for (const on of [false, true]) {
		it(`lets the page go past the bound and says so, and the tile checks again, with the switch ${on ? 'on' : 'off'}`, async () => {
			switchState(on, 'recheck-bound');
			useBackend(on);
			app = mount(DetailPage, { target });
			await vi.waitFor(
				() =>
					expect(tile(5)?.textContent).toContain(
						on ? m.detail_ep_held_again() : m.detail_ep_not_listed()
					),
				{ timeout: 5000 }
			);

			tile(5)!.click();
			await vi.waitFor(() => expect(overlay()).not.toBeNull(), { timeout: 3000 });
			await vi.waitFor(() => expect(toasts()).toEqual([m.detail_ep_recheck_failed()]), {
				timeout: 5000
			});
			expect(overlay()).toBeNull();
			// The one check this click sent, ended at the bound.
			expect(again).toBe(1);
			expect(hung.map((s) => s.aborted)).toEqual([true]);

			answers = true;
			tile(5)!.click();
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
