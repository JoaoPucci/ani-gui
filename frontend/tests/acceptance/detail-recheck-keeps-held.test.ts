// Acceptance: with the video sources switched on, episodes that exist
// and cannot be played now stay in a show's grid, dimmed, and a check
// again that one source answers while another's site fails keeps them
// there. The show here has no episode count from the catalogue, and
// its catalogue lists only the episodes that play, so nothing but the
// answer keeps the others drawn. With the switch off the page reads
// the released answer as it always has.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { afterRead, watchPageFetches } from './page-fetches';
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

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { availabilityAnswer } from '../answers';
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

const KITSU_ID = '42';
/** The episodes that play, and the only ones the catalogue lists. */
const PLAYS = 8;
/** As far as the source that did not answer was known to go. */
const KEPT = 12;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	localStorage.clear();
	setParams({ id: KITSU_ID });
	fetches = watchPageFetches();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	if (app) unmount(app);
	app = null;
	target.remove();
	localStorage.clear();
});

/** What the sources offer: eight play, and nine to twelve, which only
 *  a source that cannot be asked or did not answer holds, cannot be
 *  played now. */
function offer(): ShowOffer {
	return {
		available: true,
		episode_count: PLAYS,
		extra_episodes: [],
		known_upto: KEPT,
		also_playable: [],
		withheld: [{ from: PLAYS + 1, to: KEPT, reason: 'source_unreachable' }],
		resume: { episode: 1 },
		download: { from: 1, to: PLAYS },
		other_audio: { show: null, episode: null },
		pending: false,
		revision: 'r8'
	};
}

/** A backend that answers every check with `answer`, recording each
 *  check's question. */
function useBackend(answer: () => ShowOffer | AvailabilityResponse, listed = PLAYS) {
	const checks: { bypass_cache?: boolean }[] = [];
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				// The catalogue gives the show no count.
				...kitsuRef(KITSU_ID, 'A Long Show', 0),
				episode_count: null,
				status: 'current'
			})
		),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			checks.push((await request.json()) as { bypass_cache?: boolean });
			return HttpResponse.json<ShowOffer | AvailabilityResponse>(answer());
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
			return HttpResponse.json<KitsuEpisode[]>(p === '1' ? episodes(listed) : []);
		}),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/${KITSU_ID}`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/tmp'))
	);
	return checks;
}

/** The catalogue's first `listed` episodes. */
function episodes(listed: number): KitsuEpisode[] {
	return Array.from({ length: listed }, (_, i) => i + 1).map((n) => ({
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

const tile = (n: number) =>
	(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;
/** Whether the page draws episode `n` held back, with its check again. */
const heldBack = (n: number) => tile(n)?.getAttribute('title') === m.detail_ep_recheck_idle();
const range = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('episodes that cannot be played now, on a show with no count', () => {
	it('stay drawn, dimmed, and a check again one source fails to answer keeps them', async () => {
		const checks = useBackend(offer);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(heldBack(KEPT)).toBe(true), { timeout: 5000 });
		for (const n of range(PLAYS + 1, KEPT)) expect(heldBack(n), `episode ${n}`).toBe(true);
		expect(heldBack(PLAYS)).toBe(false);
		expect(tile(PLAYS)).not.toBeNull();
		// Nothing is drawn past what is known to exist.
		expect(tile(KEPT + 1)).toBeNull();

		// The viewer checks again. One source answers its eight, and the
		// other's site does not answer: the backend still withholds what
		// it kept.
		tile(PLAYS + 2)!.click();
		await vi.waitFor(() => expect(checks.filter((c) => c.bypass_cache === true)).toHaveLength(1), {
			timeout: 5000
		});
		await fetches.settled('the check again to be read');
		await afterRead();
		for (const n of range(PLAYS + 1, KEPT)) expect(heldBack(n), `episode ${n}`).toBe(true);
		expect(tile(KEPT + 1)).toBeNull();
		// The page says it could not check the episode, not that the
		// episode is still not there: the source that had it did not
		// answer.
		const said = toastStore.items.map((t) => t.message);
		expect(said).toContain(m.detail_ep_recheck_failed());
		expect(said).not.toContain(m.detail_ep_recheck_still_gated());
	});

	it('with the switch off, are drawn as the released answer has them', async () => {
		// The released answer says nothing of episodes held back: the
		// page draws what it always drew, up to the playable count.
		useBackend(
			() =>
				availabilityAnswer({
					available: true,
					episode_count: PLAYS,
					extra_episodes: [],
					episode_count_approximate: false
				}),
			// The catalogue lists two episodes past those that play: they
			// are drawn held back once the answer is read, and nothing
			// past them is.
			PLAYS + 2
		);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(heldBack(PLAYS + 2)).toBe(true), { timeout: 5000 });
		expect(heldBack(PLAYS + 1)).toBe(true);
		expect(heldBack(PLAYS)).toBe(false);
		for (const n of range(PLAYS + 3, KEPT)) expect(tile(n), `episode ${n}`).toBeNull();
	});
});
