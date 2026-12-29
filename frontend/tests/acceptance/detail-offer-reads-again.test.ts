// Acceptance: with the video sources switched on, a show's page is
// answered what can be played now while a slower source is still
// being read, and shows the fuller answer once that reading lands,
// without the viewer leaving and coming back. A page closed before
// then reads nothing more and lets the reading's ticket go.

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

import type {
	AiringStatus,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { ShowOffer } from '../../src/lib/availability/offer';
import type { RefillEnded } from '../../src/lib/refill/refill-waiter';

const KITSU_ID = '42';
const TICKET = 9;

type GlobalLike = { EventSource?: unknown };
const g = globalThis as unknown as GlobalLike;
class SilentEventSource {
	addEventListener() {}
	close() {}
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	g.EventSource = SilentEventSource;
	localStorage.clear();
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
	localStorage.clear();
});

/** What the sources offer of the show: `count` episodes play. */
function offer(count: number, pending: boolean): ShowOffer {
	return {
		available: true,
		episode_count: count,
		extra_episodes: [],
		known_upto: 12,
		also_playable: [],
		withheld: count < 12 ? [{ from: count + 1, to: 12, reason: 'not_hosted_yet' }] : [],
		pending,
		revision: `r${count}`
	};
}

/** A backend with the video sources on: the first check answers
 *  `ahead` (by default eight episodes) ahead of a reading still out,
 *  carrying its ticket; every later one answers `after` (by default
 *  the twelve the reading found). The wait answers once `land`
 *  resolves. */
function useSlowSource(
	land: Promise<void>,
	ahead: ShowOffer = offer(8, true),
	after: ShowOffer = offer(12, false)
) {
	const seen = { checks: [] as Record<string, unknown>[], released: [] as number[][] };
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'Ongoing Show', 12),
				status: 'finished'
			})
		),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			seen.checks.push((await request.json()) as Record<string, unknown>);
			const first = seen.checks.length === 1;
			return HttpResponse.json<ShowOffer>(
				first ? ahead : after,
				first ? { headers: { 'x-ani-gui-refill': String(TICKET) } } : undefined
			);
		}),
		http.post(`${API_BASE}/api/refills/wait`, async () => {
			await land;
			return HttpResponse.json<RefillEnded[]>([{ ticket: TICKET, landed: true }]);
		}),
		http.post(`${API_BASE}/api/refills/release`, async ({ request }) => {
			const body = (await request.json()) as { tickets: number[] };
			seen.released.push(body.tickets);
			return new HttpResponse(null, { status: 204 });
		}),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: 12,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, ({ request }) => {
			const p = new URL(request.url).searchParams.get('page') ?? '1';
			return HttpResponse.json<KitsuEpisode[]>(p === '1' ? episodes() : []);
		}),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/${KITSU_ID}`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/tmp'))
	);
	return seen;
}

function episodes(): KitsuEpisode[] {
	return Array.from({ length: 12 }, (_, i) => i + 1).map((n) => ({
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
const tileNumbers = () =>
	Array.from(target.querySelectorAll('li[data-ep-num]')).map((li) =>
		Number(li.getAttribute('data-ep-num'))
	);
/** Whether the page holds episode `n` back as not listed yet. */
const heldBack = (n: number) => tile(n)?.getAttribute('title') === m.detail_ep_recheck_idle();

describe('a show answered ahead of a source still being read', () => {
	it('shows what plays now, then the rest once the reading lands', async () => {
		let land!: () => void;
		const seen = useSlowSource(new Promise<void>((r) => (land = r)));
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(heldBack(9)).toBe(true), { timeout: 5000 });
		expect(heldBack(12)).toBe(true);
		expect(heldBack(8)).toBe(false);
		expect(seen.checks).toHaveLength(1);
		const first = tile(1);

		land();
		await vi.waitFor(() => expect(heldBack(9)).toBe(false), { timeout: 5000 });
		expect(heldBack(12)).toBe(false);
		// One more check, and it did not ask past what was kept.
		expect(seen.checks).toHaveLength(2);
		expect(seen.checks[1].bypass_cache).toBeUndefined();
		expect(seen.checks[1].kitsu_id).toBe(KITSU_ID);
		// The tiles that were there are the ones still there.
		expect(tile(1)).toBe(first);
		expect(seen.released).toEqual([]);
	});

	// The slow source cut off: its reading fails and puts it down, which
	// lands the reading's ticket, and the check once more is answered
	// with the recap the source remembers. The page lists it without
	// being left.
	it('lists a recap the check once more offers after the twelve', async () => {
		let land!: () => void;
		const recap: ShowOffer = { ...offer(12, false), extra_episodes: ['12.5'], revision: 'r12.5' };
		const seen = useSlowSource(new Promise<void>((r) => (land = r)), offer(12, true), recap);
		app = mount(DetailPage, { target });

		await vi.waitFor(() => expect(tile(12)).not.toBeNull(), { timeout: 5000 });
		expect(tile(12.5)).toBeNull();
		expect(seen.checks).toHaveLength(1);

		land();
		await vi.waitFor(() => expect(tile(12.5)).not.toBeNull(), { timeout: 5000 });
		expect(tileNumbers()).toEqual([...Array.from({ length: 12 }, (_, i) => i + 1), 12.5]);
		expect(seen.checks).toHaveLength(2);
		expect(seen.checks[1].bypass_cache).toBeUndefined();
		expect(seen.released).toEqual([]);
	});

	it('reads nothing more for a page closed before the reading lands, and lets it go', async () => {
		let land!: () => void;
		const seen = useSlowSource(new Promise<void>((r) => (land = r)));
		app = mount(DetailPage, { target });
		await vi.waitFor(() => expect(heldBack(9)).toBe(true), { timeout: 5000 });
		unmount(app);
		app = null;
		await vi.waitFor(() => expect(seen.released).toEqual([[TICKET]]));

		land();
		const waits = () => fetches.sent.filter((f) => f.path === '/api/refills/wait');
		await vi.waitFor(() => {
			expect(waits().length).toBeGreaterThan(0);
			for (const w of waits())
				expect(fetches.read.includes(w) || fetches.failed.includes(w)).toBe(true);
		});
		await afterRead();
		expect(seen.checks).toHaveLength(1);
	});
});
