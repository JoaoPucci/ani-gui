// Acceptance: a check again that throws lets the show page go.
//
// Checking an episode again — a dimmed tile, or a hole Play names —
// holds the page under its loading overlay until the check's answer
// lets it go. When a step of the page's own threw before the check
// was out, or while its answer was being settled, nothing let it go:
// the overlay stayed up over a page the viewer could no longer use,
// and Play and the tiles were refused as "busy" until the page was
// left. And a click whose check never went out left its episode
// marked as being checked, so even a page let go of swallowed the
// next click on it.
//
// The page's steps do not throw on their own, so this wraps the
// check's callbacks the page hands in: the context read the click
// asks in, and the refresh an unconfirmed answer hands the failure
// callback. Each case checks the overlay closes, the viewer is told
// once, the throw is logged, and the next click checks again.

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { watchPageFetches } from './page-fetches';
import { m } from '../../src/lib/paraglide/messages';

/** What the wrapped callbacks do: throw on the next context read, or
 *  hand the failure callback a refresh that throws when read. */
const trip = vi.hoisted(() => ({ context: false, refresh: false }));

vi.mock('../../src/lib/detail/cap-gate-probe', async (importOriginal) => {
	const real = await importOriginal<typeof import('../../src/lib/detail/cap-gate-probe')>();
	const poisoned = new Proxy(
		{},
		{
			get() {
				throw new Error('refresh unreadable');
			}
		}
	) as Parameters<Parameters<typeof real.createCapGateProbe>[0]['onFailed']>[1];
	return {
		...real,
		createCapGateProbe: (deps: Parameters<typeof real.createCapGateProbe>[0]) =>
			real.createCapGateProbe({
				...deps,
				currentContext: () => {
					if (trip.context) {
						trip.context = false;
						throw new Error('context unreadable');
					}
					return deps.currentContext();
				},
				// Only a refresh there is: an unconfirmed answer hands the
				// failure callback what its search established.
				onFailed: (episode, refresh) => {
					if (!trip.refresh || refresh === null) return deps.onFailed(episode, refresh);
					trip.refresh = false;
					return deps.onFailed(episode, poisoned);
				}
			})
	};
});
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
import { goto } from '$app/navigation';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { availabilityAnswer } from '../answers';
import { toastStore } from '../../src/lib/toasts/store.svelte';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { ShowOffer } from '../../src/lib/availability/offer';

const KITSU_ID = '42';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;
let error: MockInstance<typeof console.error>;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

/** The window launched with the video sources on. */
function launchWithSources(): void {
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...bridge, flags: { ...bridge?.flags, video_sources: true } };
}

beforeEach(() => {
	trip.context = false;
	trip.refresh = false;
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	localStorage.clear();
	setParams({ id: KITSU_ID });
	vi.mocked(goto).mockClear();
	fetches = watchPageFetches();
	error = vi.spyOn(console, 'error');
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
	error.mockRestore();
	setUrl(page.url.pathname);
});

/** One to four play, five is a hole nobody has, six to ten play. */
function offer(): ShowOffer {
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

/** A backend for a show watched to `watched`, its checks answered by
 *  `answer`, a check again by `checked` when given. */
function useBackend(
	answer: () => ShowOffer | AvailabilityResponse,
	opts: {
		watched?: number;
		aired?: number | null;
		checked?: () => ShowOffer | AvailabilityResponse;
	} = {}
) {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'A Holed Show', 10),
				status: opts.aired == null ? 'finished' : 'current'
			})
		),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const body = (await request.json()) as { bypass_cache?: boolean };
			if (body.bypass_cache === true && opts.checked)
				return HttpResponse.json<ShowOffer | AvailabilityResponse>(opts.checked());
			return HttpResponse.json<ShowOffer | AvailabilityResponse>(answer());
		}),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: opts.aired ?? null,
				next_episode: opts.aired == null ? null : opts.aired + 1,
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
			HttpResponse.json<HistoryRowByKitsu | null>(
				opts.watched === undefined
					? null
					: { id: 'row-1', ep_no: String(opts.watched), title: 'A Holed Show', kitsu_id: KITSU_ID }
			)
		),
		http.get(`${API_BASE}/api/history/:id/number`, () =>
			HttpResponse.json<HistoryNumber | null>(
				opts.watched === undefined ? null : { ep_no: String(opts.watched) }
			)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/tmp'))
	);
}

/** The blocking overlay the page raises for any long action. */
const overlay = () => target.querySelector('[role="status"].backdrop');
const tile = (n: number) =>
	(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;
const playButton = (episode: number) => {
	const label = m.detail_play_button_resume({ episode: String(episode) });
	return Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
		b.textContent?.includes(label)
	);
};
const toasts = () => toastStore.items.map((t) => t.message);
const checksAgain = () =>
	fetches.sent.filter((r) => r.path === '/api/availability' && r.body.bypass_cache === true);
/** console.error calls that carry `message`'s throw. */
const logged = (message: string) =>
	error.mock.calls.filter((call) =>
		call.some((arg: unknown) => arg instanceof Error && arg.message === message)
	);

describe('show page — a check again that throws', () => {
	it('lets the page go when Play names a hole and the check cannot be sent, and Play checks again', async () => {
		launchWithSources();
		useBackend(offer, { watched: 4 });
		app = mount(DetailPage, { target });
		await vi.waitFor(() => expect(playButton(5)).toBeDefined(), { timeout: 5000 });

		trip.context = true;
		playButton(5)!.click();

		await vi.waitFor(() => expect(toasts()).toContain(m.detail_ep_recheck_failed()), {
			timeout: 5000
		});
		await vi.waitFor(() => expect(overlay()).toBeNull(), { timeout: 5000 });
		expect(toasts().filter((t) => t === m.detail_ep_recheck_failed())).toHaveLength(1);
		expect(logged('context unreadable')).toHaveLength(1);
		expect(checksAgain()).toHaveLength(0);

		// Play is not refused as busy, and the hole is not swallowed as
		// a check already out: the next press checks it.
		playButton(5)!.click();
		await vi.waitFor(() => expect(toasts()).toContain(m.detail_ep_held_still({ episode: '5' })), {
			timeout: 5000
		});
		expect(checksAgain()).toHaveLength(1);
		expect(overlay()).toBeNull();
	});

	it('lets the page go when a dimmed tile cannot send its check, and the tile checks again', async () => {
		// The released answer: five aired, the remembered count says four.
		useBackend(
			() =>
				availabilityAnswer({
					available: true,
					episode_count: 4,
					extra_episodes: [],
					episode_count_approximate: false
				}),
			{ aired: 5 }
		);
		app = mount(DetailPage, { target });
		await vi.waitFor(() => expect(tile(5)).not.toBeNull(), { timeout: 5000 });
		await vi.waitFor(
			() => expect(fetches.sent.some((r) => r.path === '/api/availability')).toBe(true),
			{ timeout: 5000 }
		);

		trip.context = true;
		tile(5)!.click();

		await vi.waitFor(() => expect(toasts()).toContain(m.detail_ep_recheck_failed()), {
			timeout: 5000
		});
		await vi.waitFor(() => expect(overlay()).toBeNull(), { timeout: 5000 });
		expect(toasts().filter((t) => t === m.detail_ep_recheck_failed())).toHaveLength(1);
		expect(logged('context unreadable')).toHaveLength(1);
		expect(checksAgain()).toHaveLength(0);

		tile(5)!.click();
		await vi.waitFor(() => expect(checksAgain()).toHaveLength(1), { timeout: 5000 });
		await vi.waitFor(() => expect(overlay()).toBeNull(), { timeout: 5000 });
	});

	it('lets the page go and says so once when settling an unconfirmed check throws', async () => {
		const released = (approximate: boolean) => () =>
			availabilityAnswer({
				available: true,
				episode_count: 4,
				extra_episodes: [],
				episode_count_approximate: approximate
			});
		// The check comes back unconfirmed: it settles nothing about the
		// episode, and hands back what its search established.
		useBackend(released(false), { aired: 5, checked: released(true) });
		app = mount(DetailPage, { target });
		await vi.waitFor(() => expect(tile(5)).not.toBeNull(), { timeout: 5000 });
		await vi.waitFor(
			() => expect(fetches.sent.some((r) => r.path === '/api/availability')).toBe(true),
			{ timeout: 5000 }
		);

		trip.refresh = true;
		tile(5)!.click();

		await vi.waitFor(() => expect(toasts()).toContain(m.detail_ep_recheck_failed()), {
			timeout: 5000
		});
		await vi.waitFor(() => expect(overlay()).toBeNull(), { timeout: 5000 });
		await vi.waitFor(() => expect(logged('refresh unreadable')).toHaveLength(1), {
			timeout: 5000
		});
		expect(toasts().filter((t) => t === m.detail_ep_recheck_failed())).toHaveLength(1);
	});
});
