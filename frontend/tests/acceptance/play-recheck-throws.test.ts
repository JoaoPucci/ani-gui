// Acceptance: a check again that throws lets the player go.
//
// The player checks a dimmed episode again the way the show page
// does, through the same recheck, and blocks on its own overlay
// meanwhile. Prev, Next and auto-play reach it too, whenever the next
// episode is past what the source counts. A click whose check could
// not be sent left that overlay up over the player, and the next
// switch was refused as busy.
//
// The page's steps do not throw on their own, so this wraps the
// check's callbacks the page hands in: the context read the click
// asks in, and the refresh an unconfirmed answer hands the failure
// callback.

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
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

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { goto } from '$app/navigation';
import { forgetNavigationListeners } from './navigation';
import { toastStore } from '../../src/lib/toasts/store.svelte';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer, sessionAnswer } from '../answers';

const KITSU_ID = '42';
/** The anime database says 5 have aired. */
const AIRED = 5;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let error: MockInstance<typeof console.error>;

beforeEach(() => {
	trip.context = false;
	trip.refresh = false;
	__resetApiBaseForTests(API_BASE);
	vi.mocked(goto).mockClear();
	forgetNavigationListeners();
	setParams({ id: KITSU_ID });
	setUrl(`/play/${KITSU_ID}`, { episode: '1' });
	error = vi.spyOn(console, 'error');
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	if (app) unmount(app);
	app = null;
	target.remove();
	error.mockRestore();
});

/** The card for episode `n` in the player's five-wide strip. */
const card = (n: number) =>
	(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;
/** The blocking overlay the player raises while it switches. */
const overlay = () => target.querySelector('[role="status"].backdrop');
const toasts = () => toastStore.items.map((t) => t.message);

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

/** A backend for a show whose fifth episode is past the remembered
 *  count; asked directly, the provider has it, unconfirmed when
 *  `unconfirmed`. */
function useBackend(unconfirmed: boolean) {
	const probes: { bypass_cache?: boolean }[] = [];
	const played: { episode?: string; prefetch?: boolean }[] = [];

	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'Ongoing Show', 12),
				status: 'current'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: AIRED,
				next_episode: AIRED + 1,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const body = (await request.json()) as { bypass_cache?: boolean };
			probes.push(body);
			// The remembered count is four; asked directly, the
			// provider has the fifth.
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: body.bypass_cache ? AIRED : AIRED - 1,
					extra_episodes: [],
					episode_count_approximate: body.bypass_cache === true && unconfirmed
				})
			);
		}),
		http.post(`${API_BASE}/api/play`, async ({ request }) => {
			const body = (await request.json()) as { episode?: string; prefetch?: boolean };
			played.push(body);
			return HttpResponse.json<CreateSessionResponse>(
				sessionAnswer({
					session_id: 'session-1',
					media_url: `${API_BASE}/s/session-1/master.m3u8`,
					media_kind: 'hls'
				})
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
	return { probes, played };
}

describe('play route — a check again that throws', () => {
	it('lets the player go and says so when a dimmed card cannot send its check, and the card checks again', async () => {
		const { probes, played } = useBackend(false);

		app = mount(PlayPage, { target });
		await vi.waitFor(() => expect(card(AIRED)).not.toBeNull(), { timeout: 8000 });
		await vi.waitFor(() => expect(probes.length).toBeGreaterThan(0), { timeout: 8000 });
		const bypassing = () => probes.filter((p) => p.bypass_cache === true);

		trip.context = true;
		card(AIRED)!.click();

		await vi.waitFor(() => expect(toasts()).toContain(m.detail_ep_recheck_failed()), {
			timeout: 8000
		});
		await vi.waitFor(() => expect(overlay()).toBeNull(), { timeout: 8000 });
		expect(toasts().filter((t) => t === m.detail_ep_recheck_failed())).toHaveLength(1);
		expect(
			error.mock.calls.filter((call) =>
				call.some((arg) => arg instanceof Error && arg.message === 'context unreadable')
			)
		).toHaveLength(1);
		expect(bypassing()).toHaveLength(0);

		// The switch is not refused as busy, and the card is not
		// swallowed as a check already out: the next press checks it,
		// and the fresh count moves the player.
		card(AIRED)!.click();
		await vi.waitFor(() => expect(bypassing()).toHaveLength(1), { timeout: 8000 });
		await vi.waitFor(
			() => expect(played.some((p) => p.episode === String(AIRED) && !p.prefetch)).toBe(true),
			{ timeout: 8000 }
		);
	});

	it('lets the player go and says so once when settling an unconfirmed check throws', async () => {
		const { probes } = useBackend(true);
		app = mount(PlayPage, { target });
		await vi.waitFor(() => expect(card(AIRED)).not.toBeNull(), { timeout: 8000 });
		await vi.waitFor(() => expect(probes.length).toBeGreaterThan(0), { timeout: 8000 });

		trip.refresh = true;
		card(AIRED)!.click();

		await vi.waitFor(() => expect(toasts()).toContain(m.detail_ep_recheck_failed()), {
			timeout: 8000
		});
		await vi.waitFor(() => expect(overlay()).toBeNull(), { timeout: 8000 });
		expect(toasts().filter((t) => t === m.detail_ep_recheck_failed())).toHaveLength(1);
		expect(
			error.mock.calls.filter((call) =>
				call.some((arg) => arg instanceof Error && arg.message === 'refresh unreadable')
			)
		).toHaveLength(1);
	});
});
