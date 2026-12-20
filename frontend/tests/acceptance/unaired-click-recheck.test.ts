// Acceptance: clicking an episode the page calls unaired checks
// whether that is still true.
//
// The schedule and the episode list are both cached, so a page can
// call an episode unaired well after it came out. The click is the
// user asking; it has to reach past both caches, and when the fresh
// answer says the episode is out, carry on as any aired episode would:
// play it, or ask the provider when its catalogued count falls short.
// When the fresh answer agrees, the user hears so, and a second click
// within a few minutes does not ask again.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { afterRead, watchPageFetches } from './page-fetches';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
// Both routes run an unaired click through `runUnairedClick`, whose
// promise settles once the click has acted on its check's answer, and
// resolves to what it did. Recording each lets a case wait for that
// and read it, rather than wait a fixed time.
const unairedClicks = vi.hoisted(() => [] as Promise<string>[]);
vi.mock('$lib/detail/unaired-click', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/detail/unaired-click')>();
	const runUnairedClick: typeof real.runUnairedClick = (deps) => {
		const click = real.runUnairedClick(deps);
		unairedClicks.push(click);
		return click;
	};
	return { ...real, runUnairedClick };
});
// A case can break the schedule check, once, to see the click let the
// page go when a step it waits on throws.
const brokenCheck = vi.hoisted(() => ({ thrown: null as Error | null }));
vi.mock('$lib/detail/unaired-recheck', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/detail/unaired-recheck')>();
	const check: typeof real.unairedRecheck.check = (subject, deps) => {
		const thrown = brokenCheck.thrown;
		brokenCheck.thrown = null;
		return thrown ? Promise.reject(thrown) : real.unairedRecheck.check(subject, deps);
	};
	return { ...real, unairedRecheck: { check } };
});
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async () => {}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { m } from '../../src/lib/paraglide/messages';
import { goto } from '$app/navigation';
import { forgetNavigationListeners, startNavigation } from './navigation';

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
function episode(n: number, airdate: string | null): KitsuEpisode {
	return {
		id: `ep-${n}`,
		canonical_title: `Episode ${n}`,
		season_number: 1,
		number: n,
		relative_number: null,
		length: 24,
		synopsis: null,
		airdate,
		thumbnail: null
	};
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let refreshes: string[];
let played: { episode?: string; prefetch?: boolean }[];

/**
 * A weekly show as the caches remember it — two episodes out, the
 * third due — and as the services answer when asked past the cache:
 * the third has aired. `airsOnRefresh: false` keeps the fresh answer
 * the same as the cached one.
 */
function serve(
	kitsuId: string,
	opts: { airsOnRefresh: boolean; aired?: number; hold?: Promise<void> }
) {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${kitsuId}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(kitsuId, 'Weekly Show', 12),
				status: 'current'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/${kitsuId}`, async ({ request }) => {
			const fresh = new URL(request.url).searchParams.get('refresh') === 'true';
			if (fresh) refreshes.push('airing');
			if (fresh && opts.hold) await opts.hold;
			const cached = opts.aired ?? 2;
			const aired = fresh && opts.airsOnRefresh ? 3 : cached;
			return HttpResponse.json<AiringStatus>({
				aired,
				next_episode: aired + 1,
				next_airing_at: null,
				upcoming: []
			});
		}),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, async ({ request, params }) => {
			// Several shows can be served at once; each answers for its own.
			if (params.id !== kitsuId) return;
			const fresh = new URL(request.url).searchParams.get('refresh') === 'true';
			if (fresh) refreshes.push('episodes');
			if (fresh && opts.hold) await opts.hold;
			const third = fresh && opts.airsOnRefresh ? '2026-01-15' : null;
			const second = (opts.aired ?? 2) >= 2 ? '2026-01-08' : null;
			return HttpResponse.json<KitsuEpisode[]>([
				episode(1, '2026-01-01'),
				episode(2, second),
				episode(3, third)
			]);
		}),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 3,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.post(`${API_BASE}/api/play`, async ({ request }) => {
			played.push((await request.json()) as { episode?: string; prefetch?: boolean });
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
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	vi.mocked(goto).mockClear();
	unairedClicks.length = 0;
	brokenCheck.thrown = null;
	forgetNavigationListeners();
	target = document.createElement('div');
	document.body.appendChild(target);
	refreshes = [];
	played = [];
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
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

/** What the last unaired click did, once it has done it. Whatever it
 *  set off — a play, a switch — has asked what it asks by the time the
 *  page's requests have settled. */
async function unairedClickOver(pageFetches: { settled(what: string): Promise<void> }) {
	await until(() => unairedClicks.length > 0, 'an unaired click');
	const plan = await unairedClicks[unairedClicks.length - 1];
	await afterRead();
	await pageFetches.settled('what the click set off');
	return plan;
}

const tile = (n: number) =>
	(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;
const playedEpisode = (n: number) => played.some((p) => p.episode === String(n) && !p.prefetch);

describe('detail route — clicking an episode the page calls unaired', () => {
	it('reaches past both caches and plays the episode once it has aired', async () => {
		// Each scenario its own show: the click's rate limit is per show
		// and lasts the app session.
		setParams({ id: '7001' });
		serve('7001', { airsOnRefresh: true });
		app = mount(DetailPage, { target });
		await until(() => tile(3)?.classList.contains('ep-tile-unaired') === true, 'tile 3 unaired');

		tile(3)!.click();

		await until(() => refreshes.includes('airing'), 'the schedule refreshed past its cache');
		await until(() => refreshes.includes('episodes'), 'the episode page refreshed');
		await until(() => tile(3)?.classList.contains('ep-tile-unaired') === false, 'tile 3 aired');
		await until(() => playedEpisode(3), 'episode 3 to play');
	});

	it('says it still has not aired, and does not ask again straight away', async () => {
		setParams({ id: '7002' });
		serve('7002', { airsOnRefresh: false });
		app = mount(DetailPage, { target });
		await until(() => tile(3)?.classList.contains('ep-tile-unaired') === true, 'tile 3 unaired');

		tile(3)!.click();
		await until(() => refreshes.length === 2, 'one refresh of each');
		await until(
			() => toastStore.items.some((t) => t.message === m.detail_ep_unaired_still()),
			'the still-unaired message'
		);
		await until(() => tile(3)?.getAttribute('aria-disabled') === 'false', 'the page released');

		// The second click is answered from the first one's verdict:
		// the user hears it again, which is the click having run to its
		// end, and the refresh it would otherwise send is counted as the
		// page sends it.
		const { sent } = watchPageFetches();
		const told = () =>
			toastStore.items.filter((t) => t.message === m.detail_ep_unaired_still()).length;
		const toldBefore = told();
		tile(3)!.click();
		await until(() => told() > toldBefore, 'the still-unaired message again');
		await afterRead();
		expect(sent.filter((r) => r.query.get('refresh') === 'true')).toEqual([]);
		expect(sent.filter((r) => r.path === '/api/play' && !r.body.prefetch)).toEqual([]);
		expect(refreshes).toHaveLength(2);
		expect(playedEpisode(3)).toBe(false);
	});
});

describe('leaving the show while the check is out', () => {
	it('writes nothing about the show left behind into the one now on screen', async () => {
		// The route component is reused across shows. A check for show A
		// that lands after the user moved to show B must not paint A's
		// schedule and episode list into B's tiles — B's episodes two and
		// three are still to come.
		let release!: () => void;
		const hold = new Promise<void>((r) => (release = r));
		setParams({ id: '7004' });
		serve('7004', { airsOnRefresh: true, hold });
		serve('7005', { airsOnRefresh: false, aired: 1 });
		const pageFetches = watchPageFetches();
		app = mount(DetailPage, { target });
		await until(() => tile(3)?.classList.contains('ep-tile-unaired') === true, 'tile 3 unaired');

		tile(3)!.click();
		await until(() => refreshes.length === 2, 'the check to go out');

		setParams({ id: '7005' });
		await until(
			() => tile(2)?.classList.contains('ep-tile-unaired') === true,
			"show B's own strip, episode 2 still to come"
		);

		release();
		await until(
			() => target.querySelector('[role="status"].backdrop') === null,
			'the page let go once the check for the show left behind settled'
		);
		// The check's answer is about the show left behind: the click
		// does nothing with it, and nothing it would have set off is
		// asked for.
		expect(await unairedClickOver(pageFetches)).toBe('none');
		expect(pageFetches.sent.filter((r) => r.path === '/api/play' && !r.body.prefetch)).toEqual([]);
		expect(tile(2)?.classList.contains('ep-tile-unaired')).toBe(true);
		expect(tile(3)?.classList.contains('ep-tile-unaired')).toBe(true);
		expect(playedEpisode(3)).toBe(false);
	});
});

describe('play route — clicking an episode the strip calls unaired', () => {
	it('reaches past both caches and switches to the episode once it has aired', async () => {
		setParams({ id: '7003' });
		setUrl('/play/7003', { episode: '1' });
		serve('7003', { airsOnRefresh: true });
		app = mount(PlayPage, { target });
		await until(() => tile(3)?.classList.contains('ep-card-unaired') === true, 'card 3 unaired');

		tile(3)!.click();

		await until(() => refreshes.includes('airing'), 'the schedule refreshed past its cache');
		await until(() => refreshes.includes('episodes'), 'the episode page refreshed');
		await until(() => playedEpisode(3), 'the player to switch to episode 3');
	});
});

// The page stays on screen until a navigation the viewer started
// lands. A check answering in that window that went on to play would
// cancel the navigation they asked for.
describe('a navigation the viewer starts while the check is out', () => {
	it('on the detail route, plays nothing and goes nowhere', async () => {
		let release!: () => void;
		const hold = new Promise<void>((r) => (release = r));
		setParams({ id: '7006' });
		serve('7006', { airsOnRefresh: true, hold });
		const pageFetches = watchPageFetches();
		app = mount(DetailPage, { target });
		await until(() => tile(3)?.classList.contains('ep-tile-unaired') === true, 'tile 3 unaired');

		tile(3)!.click();
		await until(() => refreshes.length === 2, 'the check to go out');
		startNavigation();
		release();
		// The check's answer is the one about a page the viewer is
		// leaving: the click does nothing with it, and nothing it would
		// have set off is asked for.
		expect(await unairedClickOver(pageFetches)).toBe('none');

		expect(pageFetches.sent.filter((r) => r.path === '/api/play' && !r.body.prefetch)).toEqual([]);
		expect(playedEpisode(3)).toBe(false);
		expect(goto).not.toHaveBeenCalled();
		expect(target.querySelector('[role="status"].backdrop')).toBeNull();
	});

	it('on the play route, switches to nothing and goes nowhere', async () => {
		let release!: () => void;
		const hold = new Promise<void>((r) => (release = r));
		setParams({ id: '7007' });
		setUrl('/play/7007', { episode: '1' });
		serve('7007', { airsOnRefresh: true, hold });
		const pageFetches = watchPageFetches();
		app = mount(PlayPage, { target });
		await until(() => tile(3)?.classList.contains('ep-card-unaired') === true, 'card 3 unaired');

		tile(3)!.click();
		await until(() => refreshes.length === 2, 'the check to go out');
		startNavigation();
		release();
		// The check's answer is the one about a page the viewer is
		// leaving: the click does nothing with it, and nothing it would
		// have set off is asked for.
		expect(await unairedClickOver(pageFetches)).toBe('none');

		expect(pageFetches.sent.filter((r) => r.path === '/api/play' && !r.body.prefetch)).toEqual([]);
		expect(playedEpisode(3)).toBe(false);
		expect(goto).not.toHaveBeenCalled();
	});
});

// Both routes raise their block before the check and count on the click
// to take it down: a check that throws must not leave it up for good.
describe('a check that throws', () => {
	const recheckFailed = () =>
		toastStore.items.some((t) => t.message === m.detail_ep_recheck_failed());
	afterEach(() => {
		for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
		vi.restoreAllMocks();
	});

	it('on the detail route, lets the page go and says the check failed, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		setParams({ id: '7008' });
		serve('7008', { airsOnRefresh: true });
		app = mount(DetailPage, { target });
		await until(() => tile(3)?.classList.contains('ep-tile-unaired') === true, 'tile 3 unaired');

		const thrown = new Error('the check threw');
		brokenCheck.thrown = thrown;
		tile(3)!.click();

		await until(() => unairedClicks.length > 0, 'an unaired click');
		await Promise.allSettled(unairedClicks);
		await until(() => target.querySelector('[role="status"].backdrop') === null, 'the page let go');
		await until(recheckFailed, 'the check-failed notice');
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
		expect(playedEpisode(3)).toBe(false);
	});

	it('on the play route, lets the player go and says the check failed, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		setParams({ id: '7009' });
		setUrl('/play/7009', { episode: '1' });
		serve('7009', { airsOnRefresh: true });
		app = mount(PlayPage, { target });
		await until(() => tile(3)?.classList.contains('ep-card-unaired') === true, 'card 3 unaired');

		const thrown = new Error('the check threw');
		brokenCheck.thrown = thrown;
		tile(3)!.click();

		await until(() => unairedClicks.length > 0, 'an unaired click');
		await Promise.allSettled(unairedClicks);
		await until(recheckFailed, 'the check-failed notice');
		await until(
			() => target.querySelector('[role="status"].backdrop') === null,
			'the player let go'
		);
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
	});
});
