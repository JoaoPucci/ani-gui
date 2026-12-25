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
import { forgetNavigationListeners, startNavigation } from './navigation';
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
// The step each case breaks, armed by the case and consumed once.
const broken = vi.hoisted(() => ({
	begin: null as Error | null,
	wording: null as Error | null,
	followed: null as Error | null,
	playAsks: null as Error | null,
	downloadArgs: null as Error | null,
	refresh: null as Error | null,
	click: null as Error | null,
	gridSettle: null as Error | null
}));
// The page's click count: a press's own step, taken before what the
// press acts on is worked out, so a throw there reaches the press's own
// guard rather than the steps click's.
vi.mock('$lib/navigation/held', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/navigation/held')>();
	return {
		...real,
		pageActions: (hold: Parameters<typeof real.pageActions>[0]) => {
			const actions = real.pageActions(hold);
			return {
				...actions,
				click: () => {
					if (broken.click) throw broken.click;
					return actions.click();
				}
			};
		}
	};
});
vi.mock('$lib/history/url-deeplink', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/history/url-deeplink')>();
	return {
		...real,
		// Where an episode grid read lands, worked out once its pages answered.
		settleEpisodeFetch: (...args: Parameters<typeof real.settleEpisodeFetch>) => {
			const thrown = broken.gridSettle;
			broken.gridSettle = null;
			if (thrown) throw thrown;
			return real.settleEpisodeFetch(...args);
		}
	};
});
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

vi.mock('$lib/play/played-episode', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/play/played-episode')>();
	return {
		...real,
		// The viewer leaves as the play lands, and the next step throws.
		followPlayed: (...args: Parameters<typeof real.followPlayed>) => {
			const thrown = broken.followed;
			broken.followed = null;
			if (thrown) {
				startNavigation();
				throw thrown;
			}
			return real.followPlayed(...args);
		}
	};
});
// What Play asks where it goes with: the press works it out before it
// acts ($lib/detail/play-asks).
vi.mock('$lib/detail/play-asks', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/detail/play-asks')>();
	return {
		...real,
		playAsks: (...args: Parameters<typeof real.playAsks>) => {
			const thrown = broken.playAsks;
			broken.playAsks = null;
			if (thrown) throw thrown;
			return real.playAsks(...args);
		}
	};
});
vi.mock('$lib/download/build-args', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/download/build-args')>();
	return {
		...real,
		buildDownloadArgs: (...args: Parameters<typeof real.buildDownloadArgs>) => {
			const thrown = broken.downloadArgs;
			broken.downloadArgs = null;
			if (thrown) throw thrown;
			return real.buildDownloadArgs(...args);
		}
	};
});

vi.mock('$lib/detail/availability-writeback', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/detail/availability-writeback')>();
	return {
		...real,
		// The refresh a recheck's answer writes back.
		createAvailabilityWriteback: (...args: Parameters<typeof real.createAvailabilityWriteback>) => {
			const writeback = real.createAvailabilityWriteback(...args);
			return {
				...writeback,
				refresh: (...r: Parameters<typeof writeback.refresh>) => {
					const thrown = broken.refresh;
					broken.refresh = null;
					if (thrown) throw thrown;
					return writeback.refresh(...r);
				}
			};
		}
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
	CreateSessionResponse,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import { availabilityAnswer, errorAnswer, sessionAnswer } from '../answers';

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
	broken.followed = null;
	broken.playAsks = null;
	broken.downloadArgs = null;
	broken.refresh = null;
	broken.click = null;
	broken.gridSettle = null;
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

/** `recheck`: what a recheck's answer settles. Unconfirmed settles that
 *  the show is listed and nothing about the episode; short confirms a
 *  count that still hides it. */
function serve(plays: 'fail' | 'open' = 'fail', recheck: 'unconfirmed' | 'short' = 'unconfirmed') {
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
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			probes += 1;
			const { bypass_cache } = (await request.json()) as { bypass_cache?: boolean };
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: CACHED_COUNT,
					extra_episodes: [],
					episode_count_approximate: bypass_cache === true && recheck === 'unconfirmed'
				})
			);
		}),
		// Every play fails, the source down, or opens a session.
		http.post(`${API_BASE}/api/play`, () =>
			plays === 'fail'
				? errorAnswer(503, { kind: 'upstream', status: 503, key: 'error.network.upstream' })
				: HttpResponse.json<CreateSessionResponse>(
						sessionAnswer({
							session_id: 'session-1',
							media_url: `${API_BASE}/s/session-1/master.m3u8`,
							media_kind: 'hls'
						})
					)
		),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 }))
	);
}

/** The console.error calls that carry `thrown`. */
const logsOf = (logged: { mock: { calls: unknown[][] } }, thrown: Error) =>
	logged.mock.calls.filter((call) => call.includes(thrown));

describe('detail route — a throw in an action nobody holds', () => {
	it('says the recheck failed once when writing back its unconfirmed answer throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		serve();
		app = mount(DetailPage, { target });
		await until(() => tile(AIRED) !== null, `the tile for episode ${AIRED}`);
		await until(() => probes > 0, 'the page-load availability lookup');

		const thrown = new Error('the refresh cannot be written');
		broken.refresh = thrown;
		tile(AIRED)!.click();

		await until(() => logsOf(logged, thrown).length > 0, 'the throw logged');
		await until(() => overlay() === null, 'the page to let go of the recheck');
		const told = toastStore.items.filter((t) => t.message === m.detail_ep_recheck_failed());
		expect(told).toHaveLength(1);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});

	it('says only that the recheck failed when writing back a still-short count throws', async () => {
		// The still-short handler writes back before its notice, so a
		// throwing write-back reaches the failure handler with nothing
		// said yet. Telling first there would say both.
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		serve('fail', 'short');
		app = mount(DetailPage, { target });
		await until(() => tile(AIRED) !== null, `the tile for episode ${AIRED}`);
		await until(() => probes > 0, 'the page-load availability lookup');

		const thrown = new Error('the refresh cannot be written');
		broken.refresh = thrown;
		tile(AIRED)!.click();

		await until(() => logsOf(logged, thrown).length > 0, 'the throw logged');
		await until(() => overlay() === null, 'the page to let go of the recheck');
		expect(toastStore.items.map((t) => t.message)).toEqual([m.detail_ep_recheck_failed()]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});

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

	it("lets the page go and shows the play's own failure when its wording's lookup throws", async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		serve();
		app = mount(DetailPage, { target });
		await until(() => tile(PLAYABLE) !== null, `the tile for episode ${PLAYABLE}`);

		const thrown = new Error('the wording cannot be looked up');
		broken.wording = thrown;
		tile(PLAYABLE)!.click();

		await until(() => failure() !== null, 'the play failure overlay');
		expect(overlay()).toBeNull();
		// The play's own error, worded without the other audio's answer:
		// the source is down.
		expect(failure()?.textContent).toContain(m.play_play_failure_source_down());
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});

	it('lets the page go and shows nothing when the viewer left as the play threw', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		serve('open');
		app = mount(DetailPage, { target });
		await until(() => tile(PLAYABLE) !== null, `the tile for episode ${PLAYABLE}`);

		const thrown = new Error('the play could not be followed');
		broken.followed = thrown;
		tile(PLAYABLE)!.click();

		await until(() => logsOf(logged, thrown).length > 0, 'the throw logged');
		await until(() => overlay() === null, 'the page let go');
		expect(failure()).toBeNull();
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});

	for (const [what, button, arm] of [
		['Play', 'btn-glass', () => (broken.playAsks = new Error('the episode cannot be asked for'))],
		[
			'Download',
			'btn-outline',
			() => (broken.downloadArgs = new Error('the download cannot be built'))
		]
	] as const) {
		it(`logs a ${what} press whose step throws once, and nothing escapes`, async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const escaped: unknown[] = [];
			const note = (e: unknown) => escaped.push(e);
			process.on('unhandledRejection', note);
			try {
				serve();
				app = mount(DetailPage, { target });
				const press = () =>
					target.querySelector<HTMLButtonElement>(`.btn.${button}:not([disabled])`);
				await until(() => press() !== null, `the ${what} button`);

				const thrown = arm();
				press()!.click();

				await until(() => logsOf(logged, thrown).length > 0, 'the throw logged');
				await new Promise((r) => setTimeout(r, 50));
				expect(escaped).toEqual([]);
				expect(logsOf(logged, thrown)).toHaveLength(1);
				expect(overlay()).toBeNull();
			} finally {
				process.off('unhandledRejection', note);
			}
		});

		it(`logs a ${what} press that throws before it asks anything once, as the press's own, and does nothing`, async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const escaped: unknown[] = [];
			const note = (e: unknown) => escaped.push(e);
			process.on('unhandledRejection', note);
			try {
				serve();
				app = mount(DetailPage, { target });
				const press = () =>
					target.querySelector<HTMLButtonElement>(`.btn.${button}:not([disabled])`);
				await until(() => press() !== null, `the ${what} button`);

				const thrown = new Error('the click cannot be counted');
				broken.click = thrown;
				press()!.click();

				await until(() => logsOf(logged, thrown).length > 0, 'the throw logged');
				await new Promise((r) => setTimeout(r, 50));
				expect(escaped).toEqual([]);
				const logs = logsOf(logged, thrown);
				expect(logs).toHaveLength(1);
				expect(String(logs[0][0])).toContain(`show page: ${what} could not start`);
				expect(overlay()).toBeNull();
				expect(failure()).toBeNull();
				expect(target.querySelector('[role="dialog"][aria-modal="true"]')).toBeNull();
			} finally {
				process.off('unhandledRejection', note);
			}
		});
	}
});

describe('detail route — a throw in an episode grid read nobody holds', () => {
	it('says the read failed, with its Try again, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const escaped: unknown[] = [];
		const note = (e: unknown) => escaped.push(e);
		process.on('unhandledRejection', note);
		try {
			serve();
			const thrown = new Error('the read cannot land');
			broken.gridSettle = thrown;
			app = mount(DetailPage, { target });

			await until(() => target.querySelector('.ep-grid-retry') !== null, 'the grid failure note');
			await until(() => logsOf(logged, thrown).length > 0, 'the throw logged');
			await new Promise((r) => setTimeout(r, 50));
			expect(escaped).toEqual([]);
			expect(logsOf(logged, thrown)).toHaveLength(1);
		} finally {
			process.off('unhandledRejection', note);
		}
	});
});
