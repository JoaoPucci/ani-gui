// Acceptance: a throw inside a show page action the page started
// without holding its promise lets the page go.
//
// A tile's recheck and a play both raise the page's loading overlay
// first and count on their own outcome to take it down. A throw that
// skipped that outcome left the overlay up for good, over a page that
// could no longer be used, and the throw went nowhere anyone could
// read. Each case breaks one step the action depends on and asks that
// the overlay goes, the action's own failure message shows, and the
// throw is logged once.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { forgetNavigationListeners } from './navigation';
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
// The step each case breaks, armed by the case: the start of a recheck's
// lookup, and the wording of a play's failure.
const broken = vi.hoisted(() => ({ begin: null as Error | null, wording: null as Error | null }));
vi.mock('$lib/availability/probe-scope', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/availability/probe-scope')>();
	return {
		...real,
		probeScope: {
			...real.probeScope,
			begin: () => {
				const thrown = broken.begin;
				broken.begin = null;
				if (thrown) throw thrown;
				return real.probeScope.begin();
			}
		}
	};
});
vi.mock('$lib/play/other-audio', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/play/other-audio')>();
	return {
		...real,
		describePlayFailureFromCache: (
			...args: Parameters<typeof real.describePlayFailureFromCache>
		) =>
			broken.wording ? Promise.reject(broken.wording) : real.describePlayFailureFromCache(...args)
	};
});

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
import { availabilityAnswer, errorAnswer } from '../answers';

const KITSU_ID = '42';
const TITLE = 'Ongoing Show';
/** The anime database says 5 have aired. */
const AIRED = 5;
/** The provider's cached answer says it has 4 — so 5 is dimmed. */
const CACHED_COUNT = 4;
/** A tile the provider carries, which no warm asks for. */
const PLAYABLE = 3;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let probes = 0;

beforeEach(() => {
	window.localStorage.clear();
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	broken.begin = null;
	broken.wording = null;
	probes = 0;
	forgetNavigationListeners();
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	vi.restoreAllMocks();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

/** The blocking overlay the page raises for any long action. */
const overlay = () => target.querySelector('[role="status"].backdrop');
/** The play failure overlay. */
const failure = () => target.querySelector('[role="alertdialog"]');
const tile = (n: number) =>
	(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;

function serve() {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'current' })
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: AIRED,
				next_episode: AIRED + 1,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.post(`${API_BASE}/api/availability`, () => {
			probes += 1;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: CACHED_COUNT,
					extra_episodes: [],
					episode_count_approximate: false
				})
			);
		}),
		// Every play fails: the source is down.
		http.post(`${API_BASE}/api/play`, () =>
			errorAnswer(503, { kind: 'upstream', status: 503, key: 'error.network.upstream' })
		)
	);
}

/** The console.error calls that carry `thrown`. */
const logsOf = (logged: { mock: { calls: unknown[][] } }, thrown: Error) =>
	logged.mock.calls.filter((call) => call.includes(thrown));

describe('detail route — a throw in an action nobody holds', () => {
	it('lets the page go and says the recheck failed when its lookup cannot start', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		serve();
		app = mount(DetailPage, { target });
		await until(() => tile(AIRED) !== null, `the tile for episode ${AIRED}`);
		await until(() => probes > 0, 'the page-load availability lookup');

		const thrown = new Error('the lookup cannot start');
		broken.begin = thrown;
		tile(AIRED)!.click();

		await until(() => overlay() === null, 'the page to let go of the recheck');
		await until(
			() => toastStore.items.some((t) => t.message === m.detail_ep_recheck_failed()),
			'the recheck-failed notice'
		);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});

	it('lets the page go and shows the failure when wording a failed play throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		serve();
		app = mount(DetailPage, { target });
		await until(() => tile(PLAYABLE) !== null, `the tile for episode ${PLAYABLE}`);

		const thrown = new Error('the wording cannot be looked up');
		broken.wording = thrown;
		tile(PLAYABLE)!.click();

		await until(() => failure() !== null, 'the play failure overlay');
		expect(overlay()).toBeNull();
		expect(failure()?.textContent).toContain(m.play_play_failure_generic());
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});
});
