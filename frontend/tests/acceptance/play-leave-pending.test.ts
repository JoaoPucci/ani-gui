// Acceptance: a play page that has gone sends nobody back to it.
//
// An episode switch and a stale-stream recovery both await a session
// and then navigate to /play. If the page is left while one is
// pending, the answer arriving afterwards must not navigate anywhere
// or start resolving again: the viewer left, and being pulled back
// into the player from wherever they went is the one thing worse
// than the stream not recovering.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { flushSync, mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { ownedPlays } from './owned-plays';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
// What a left page's late answer is judged by. A recovery acts on its
// eviction's answer, and a switch on its `runOwnedPlay` outcome, in the
// turn each settles; recording them lets a case wait for the page to
// have acted on the answer rather than for a fixed time.
const seen = vi.hoisted(() => ({
	evictions: [] as Promise<unknown>[]
}));
vi.mock('$lib/api', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/api')>();
	const evictPlayCache: typeof real.evictPlayCache = (args) => {
		const answered = real.evictPlayCache(args);
		seen.evictions.push(answered);
		return answered;
	};
	return { ...real, evictPlayCache };
});
vi.mock('$lib/play/owned-play', async (importOriginal) =>
	(await import('./owned-plays')).trackOwnedPlays(await importOriginal())
);
// The trackers a watch is sent to, as the page tells them.
vi.mock('$lib/account/push-watched', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/account/push-watched')>()),
	syncWatchedToTrackers: vi.fn(async () => {})
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (href: string | URL) => landAt(href)),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import { goto } from '$app/navigation';
import { syncWatchedToTrackers } from '$lib/account/push-watched';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { playerShows } from '../../src/lib/play/player-shown';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { playerVideo, playerVideoInSlot } from './player-video';
import { readPosition } from '../../src/lib/play/watch-position';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { m } from '../../src/lib/paraglide/messages';
import {
	forgetNavigationListeners,
	landAt,
	landOnErrorAt,
	startNavigation,
	startQueryNavigation
} from './navigation';

import type {
	AiringStatus,
	AniErrorPayload,
	AvailabilityBatchResponse,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer, sessionAnswer, wire } from '../answers';
const KITSU_ID = '42';
const TITLE = 'Ongoing Show';

type EsHandler = (ev: MessageEvent) => void;
class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	listeners: Record<string, EsHandler[]> = {};
	closed = false;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	addEventListener(name: string, handler: EsHandler) {
		(this.listeners[name] ??= []).push(handler);
	}
	close() {
		this.closed = true;
	}
	dispatch(name: string, data?: string) {
		const ev = { data: data ?? '', type: name } as unknown as MessageEvent;
		for (const h of this.listeners[name] ?? []) h(ev);
	}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
/** The watches recorded: each mark-watched the page sent. */
let marked = 0;
/** The episode each mark-watched named. */
let markedEpisodes: string[] = [];
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	markedEpisodes = [];
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	vi.mocked(goto).mockReset();
	vi.mocked(goto).mockImplementation(async (href) => landAt(href));
	vi.mocked(syncWatchedToTrackers).mockClear();
	marked = 0;
	seen.evictions.length = 0;
	ownedPlays.length = 0;
	forgetNavigationListeners();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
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

/** The last of `answers` has settled, and the page has acted on it: it
 *  awaits that promise and registered its wait before this one, so the
 *  turn it runs in — up to a navigation, or the switch a recovery
 *  would start — is over by the time this resumes. */
/** Gives requests the page might still send time to reach the mock
 *  server, so a case that expects none can say so. */
async function settled() {
	for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 10));
}

async function actedOn(answers: Promise<unknown>[], what: string) {
	await until(() => answers.length > 0, what);
	await Promise.allSettled([answers[answers.length - 1]]);
}

/** Resolves once a re-check that finds its episode still past the
 *  cap has answered: the page releases the lock and says so in the
 *  same turn, so the toast is the moment it has acted on the answer.
 *  Call before the re-check is released; toasts already up from
 *  earlier cases are not taken for its own. */
function recheckAnswered(): () => Promise<void> {
	const earlier = new Set(toastStore.items.map((t) => t.id));
	return () =>
		until(
			() =>
				toastStore.items.some(
					(t) => !earlier.has(t.id) && t.message === m.detail_ep_recheck_still_gated()
				),
			"the re-check's answer"
		);
}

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

function useShowHandlers(evict: () => Promise<Response> | Response) {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'finished' })
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: 12,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 12,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
			marked += 1;
			markedEpisodes.push(((await request.json()) as { episode: string }).episode);
			return new HttpResponse(null, { status: 204 });
		}),
		http.post(`${API_BASE}/api/play/cache/evict`, evict),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
}

const session = (id: string) =>
	wire<CreateSessionResponse>(
		sessionAnswer({ session_id: id, media_url: `${API_BASE}/s/${id}/file.mp4`, media_kind: 'mp4' })
	);

describe('play route — a page that has gone sends nobody back to it', () => {
	it('a recovery still evicting when the page is left resolves nothing and goes nowhere', async () => {
		let releaseEvict: () => void = () => {};
		let evictAsked = false;
		useShowHandlers(async () => {
			evictAsked = true;
			await new Promise<void>((r) => {
				releaseEvict = r;
			});
			return new HttpResponse(null, { status: 204 });
		});
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');

		const video = playerVideo();
		video.currentTime = 720;
		Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
		video.dispatchEvent(new Event('error'));
		await until(() => evictAsked, 'the recovery to evict the stale row');

		unmount(app);
		app = null;
		const streamsAtLeave = FakeEventSource.instances.length;
		const playsAtLeave = ownedPlays.length;
		releaseEvict();
		await actedOn(seen.evictions, 'the eviction');

		// A fresh resolve starts as a switch, which the recovery runs in
		// the turn the eviction answers; its stream opens later, once
		// the request's URL is read, so the switch is what is ruled out.
		expect(ownedPlays.length, 'no switch is started for the page left').toBe(playsAtLeave);
		expect(FakeEventSource.instances.length).toBe(streamsAtLeave);
		expect(goto).not.toHaveBeenCalled();
	});

	it('a switch whose session is in hand when the page is left goes nowhere', async () => {
		useShowHandlers(() => new HttpResponse(null, { status: 204 }));
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		// The next episode's warm lands, so the click below has its
		// session at once and only an await stands between it and
		// the navigation.
		await until(
			() => FakeEventSource.instances.some((i) => i.url.includes('episode=2')),
			'the next-episode warm stream'
		);
		FakeEventSource.instances
			.filter((i) => i.url.includes('episode=2'))
			.at(-1)!
			.dispatch('done', session('session-2'));
		await new Promise((r) => setTimeout(r, 20));

		const tile = target.querySelector('li[data-ep-num="2"] button') as HTMLButtonElement;
		expect(tile).not.toBeNull();
		tile.click();
		unmount(app);
		app = null;
		await actedOn(ownedPlays, "the switch's answer");

		expect(goto).not.toHaveBeenCalled();
		// Only a play whose player opened is recorded.
		await settled();
		expect(marked).toBe(0);
		expect(syncWatchedToTrackers).not.toHaveBeenCalled();
	});

	it('switching episodes marks the next one started before its session lands', async () => {
		useShowHandlers(() => new HttpResponse(null, { status: 204 }));
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await until(
			() => target.querySelector('li[data-ep-num="3"] button') !== null,
			'the episode strip'
		);
		expect(readPosition(KITSU_ID, 3)).toBeNull();
		(target.querySelector('li[data-ep-num="3"] button') as HTMLButtonElement).click();
		expect(readPosition(KITSU_ID, 3)).toBe(0);
	});
});

// The viewer can start a navigation without the page going yet — it
// stays on screen until the next one lands. An answer arriving in
// that window navigating to /play cancels the navigation they asked
// for and keeps them in the player.
describe('play route — a navigation the viewer started is theirs', () => {
	it('a recovery still evicting when a navigation starts resolves nothing and goes nowhere', async () => {
		let releaseEvict: () => void = () => {};
		let evictAsked = false;
		useShowHandlers(async () => {
			evictAsked = true;
			await new Promise<void>((r) => {
				releaseEvict = r;
			});
			return new HttpResponse(null, { status: 204 });
		});
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');

		const video = playerVideo();
		video.currentTime = 720;
		Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
		video.dispatchEvent(new Event('error'));
		await until(() => evictAsked, 'the recovery to evict the stale row');

		startNavigation();
		const streamsAtNavigation = FakeEventSource.instances.length;
		const playsAtNavigation = ownedPlays.length;
		releaseEvict();
		await actedOn(seen.evictions, 'the eviction');

		// As for a page left: the switch a fresh resolve starts with is
		// what the eviction's turn would have run.
		expect(ownedPlays.length, 'no switch is started for the page being left').toBe(
			playsAtNavigation
		);
		expect(FakeEventSource.instances.length).toBe(streamsAtNavigation);
		expect(goto).not.toHaveBeenCalled();
	});

	it('a switch whose session is in hand when a navigation starts goes nowhere', async () => {
		useShowHandlers(() => new HttpResponse(null, { status: 204 }));
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await until(
			() => FakeEventSource.instances.some((i) => i.url.includes('episode=2')),
			'the next-episode warm stream'
		);
		FakeEventSource.instances
			.filter((i) => i.url.includes('episode=2'))
			.at(-1)!
			.dispatch('done', session('session-2'));
		await new Promise((r) => setTimeout(r, 20));

		const tile = target.querySelector('li[data-ep-num="2"] button') as HTMLButtonElement;
		expect(tile).not.toBeNull();
		tile.click();
		startNavigation();
		await actedOn(ownedPlays, "the switch's answer");

		expect(goto).not.toHaveBeenCalled();
		await settled();
		expect(marked).toBe(0);
		expect(syncWatchedToTrackers).not.toHaveBeenCalled();
	});
});

describe('play route — a navigation that stays on the player', () => {
	it('lets a switch whose session is in hand go through', async () => {
		useShowHandlers(() => new HttpResponse(null, { status: 204 }));
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await until(
			() => FakeEventSource.instances.some((i) => i.url.includes('episode=2')),
			'the next-episode warm stream'
		);
		FakeEventSource.instances
			.filter((i) => i.url.includes('episode=2'))
			.at(-1)!
			.dispatch('done', session('session-2'));
		await new Promise((r) => setTimeout(r, 20));

		(target.querySelector('li[data-ep-num="2"] button') as HTMLButtonElement).click();
		// The player's own episode query changes, as this switch's goto
		// does: the show stays on screen.
		startQueryNavigation({ episode: '2' });
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
	});
});

// A recovery evicts the stale row, clears the show's cached plays and
// resolves the episode on screen afresh. The viewer can switch episodes
// while the eviction is out. That switch brings its own session; a
// recovery that went on would throw it away and restart the episode
// just started, or, with the switch still resolving, abort it and show
// the viewer a failure for a play nothing was wrong with.
describe('play route — a recovery overtaken by a switch', () => {
	it('stands down once the episode on screen is another', async () => {
		let releaseEvict: () => void = () => {};
		let evictAsked = false;
		useShowHandlers(async () => {
			evictAsked = true;
			await new Promise<void>((r) => {
				releaseEvict = r;
			});
			return new HttpResponse(null, { status: 204 });
		});
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await until(
			() => FakeEventSource.instances.some((i) => i.url.includes('episode=2')),
			'the next-episode warm stream'
		);
		FakeEventSource.instances
			.filter((i) => i.url.includes('episode=2'))
			.at(-1)!
			.dispatch('done', session('session-2'));
		await new Promise((r) => setTimeout(r, 20));

		const video = playerVideo();
		video.currentTime = 720;
		Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
		video.dispatchEvent(new Event('error'));
		await until(() => evictAsked, 'the recovery to evict the stale row');

		(target.querySelector('li[data-ep-num="2"] button') as HTMLButtonElement).click();
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
		// The switch lands: the player is on episode 2.
		setUrl(`/play/${KITSU_ID}`, { session: 'session-2', episode: '2', kind: 'mp4' });
		flushSync();
		const clickedStreams = () =>
			FakeEventSource.instances.filter(
				(i) => i.url.includes('episode=2') && !i.url.includes('prefetch=1')
			).length;
		const before = clickedStreams();
		const playsBefore = ownedPlays.length;

		releaseEvict();
		await actedOn(seen.evictions, 'the eviction');

		// A recovery that went on would start its switch in the turn the
		// eviction answers; the stream it opens comes later.
		expect(ownedPlays.length, 'the recovery starts no switch').toBe(playsBefore);
		expect(clickedStreams()).toBe(before);
		expect(goto).toHaveBeenCalledTimes(1);
	});

	it('leaves a switch still resolving alone', async () => {
		let releaseEvict: () => void = () => {};
		let evictAsked = false;
		useShowHandlers(async () => {
			evictAsked = true;
			await new Promise<void>((r) => {
				releaseEvict = r;
			});
			return new HttpResponse(null, { status: 204 });
		});
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(
			() => target.querySelector('li[data-ep-num="3"] button') !== null,
			'the episode strip'
		);

		const video = playerVideo();
		video.currentTime = 720;
		Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
		video.dispatchEvent(new Event('error'));
		await until(() => evictAsked, 'the recovery to evict the stale row');

		(target.querySelector('li[data-ep-num="3"] button') as HTMLButtonElement).click();
		const switchStream = () =>
			FakeEventSource.instances.find(
				(i) => i.url.includes('episode=3') && !i.url.includes('prefetch=1')
			);
		await until(() => switchStream() !== undefined, "the switch's session request");

		releaseEvict();
		// A recovery that went on would clear the show's plays, the
		// switch's among them, in the turn its eviction answers.
		await actedOn(seen.evictions, 'the eviction');
		expect(switchStream()!.closed).toBe(false);

		switchStream()!.dispatch('done', session('session-3'));
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
	});

	it('a Reload clicked during a switch leaves the switch alone and keeps its overlay', async () => {
		useShowHandlers(() => new HttpResponse(null, { status: 204 }));
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(
			() => target.querySelector('li[data-ep-num="3"] button') !== null,
			'the episode strip'
		);

		(target.querySelector('li[data-ep-num="3"] button') as HTMLButtonElement).click();
		const switchStreams = () =>
			FakeEventSource.instances.filter(
				(i) => i.url.includes('episode=3') && !i.url.includes('prefetch=1')
			);
		await until(() => switchStreams().length > 0, "the switch's session request");

		// The old stream fails mid-switch: no automatic recovery, and the
		// overlay offers Reload. The loading overlay covers it from the
		// pointer, not from the keyboard, and the viewer takes it.
		const video = playerVideo();
		Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
		video.dispatchEvent(new Event('error'));
		const reload = () =>
			target.querySelector('button.player-error-reload') as HTMLButtonElement | null;
		await until(() => reload() !== null, 'the Reload button');
		const shown = target.querySelector('.player-error-detail')?.textContent;
		reload()!.click();
		// The Reload decides in the click itself: the recovery checks the
		// lock before it clears the overlay or asks for an eviction, and
		// the eviction is counted as the page asks for it, not as the
		// handler hears it.
		flushSync();

		// The switch owns the lock and replaces the stream: Reload waits
		// for it, and the error stays on screen with its Reload in case
		// the switch fails.
		expect(seen.evictions, 'the Reload asks no eviction').toHaveLength(0);
		expect(target.querySelector('.player-error-detail')?.textContent).toBe(shown);

		switchStreams()[0].dispatch('done', session('session-3'));
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
		expect(switchStreams()).toHaveLength(1);
	});

	it('offers Reload again when a re-check held the lock as the eviction answered', async () => {
		let releaseEvict: () => void = () => {};
		let evictAsked = false;
		useShowHandlers(async () => {
			evictAsked = true;
			await new Promise<void>((r) => {
				releaseEvict = r;
			});
			return new HttpResponse(null, { status: 204 });
		});
		// Episode 5 aired but sits past the provider's count, so its card
		// is dimmed and a click re-asks; the re-ask is held, and answers
		// that it is still not there.
		let releaseAsk: () => void = () => {};
		let asked = false;
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { bypass_cache?: boolean };
				if (body.bypass_cache) {
					asked = true;
					await new Promise<void>((r) => {
						releaseAsk = r;
					});
				}
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: 4,
						extra_episodes: [],
						episode_count_approximate: false
					})
				);
			})
		);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(
			() => target.querySelector('li[data-ep-num="5"] button') !== null,
			'the dimmed card'
		);

		const video = playerVideo();
		video.currentTime = 720;
		Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
		video.dispatchEvent(new Event('error'));
		await until(() => evictAsked, 'the recovery to evict the stale row');

		(target.querySelector('li[data-ep-num="5"] button') as HTMLButtonElement).click();
		await until(() => asked, 'the re-check to go out');

		// The eviction answers while the re-check still holds the lock,
		// and the re-check answers after it.
		releaseEvict();
		await actedOn(seen.evictions, 'the eviction');
		const answered = recheckAnswered();
		releaseAsk();
		await answered();
		flushSync();

		const reload = target.querySelector('button.player-error-reload') as HTMLButtonElement | null;
		expect(reload).not.toBeNull();

		// And Reload works: the episode on screen is resolved afresh.
		const fresh = () =>
			FakeEventSource.instances.filter(
				(i) => i.url.includes('episode=1') && !i.url.includes('prefetch=1')
			).length;
		const before = fresh();
		evictAsked = false;
		reload!.click();
		await until(() => evictAsked, "the Reload's eviction");
		releaseEvict();
		await until(() => fresh() > before, 'the Reload to resolve the episode afresh');
	});

	it('puts back the error the viewer saw when a Reload meets a re-check', async () => {
		let releaseEvict: () => void = () => {};
		let evictAsked = false;
		useShowHandlers(async () => {
			evictAsked = true;
			await new Promise<void>((r) => {
				releaseEvict = r;
			});
			return new HttpResponse(null, { status: 204 });
		});
		let releaseAsk: () => void = () => {};
		let asked = false;
		server.use(
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { bypass_cache?: boolean };
				if (body.bypass_cache) {
					asked = true;
					await new Promise<void>((r) => {
						releaseAsk = r;
					});
				}
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: 4,
						extra_episodes: [],
						episode_count_approximate: false
					})
				);
			})
		);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(
			() => target.querySelector('li[data-ep-num="5"] button') !== null,
			'the dimmed card'
		);

		// A failure that is not retried on its own: the overlay shows it
		// with Reload, and the viewer takes Reload.
		const video = playerVideo();
		Object.defineProperty(video, 'error', { value: { code: 3 }, configurable: true });
		video.dispatchEvent(new Event('error'));
		const reload = () =>
			target.querySelector('button.player-error-reload') as HTMLButtonElement | null;
		await until(() => reload() !== null, 'the Reload button');
		const shown = target.querySelector('.player-error-detail')?.textContent;
		reload()!.click();
		await until(() => evictAsked, "the Reload's eviction");

		(target.querySelector('li[data-ep-num="5"] button') as HTMLButtonElement).click();
		await until(() => asked, 'the re-check to go out');
		releaseEvict();
		await actedOn(seen.evictions, "the Reload's eviction");
		const answered = recheckAnswered();
		releaseAsk();
		await answered();
		flushSync();

		expect(reload()).not.toBeNull();
		expect(target.querySelector('.player-error-detail')?.textContent).toBe(shown);
	});
});

// Switching episodes clears the playback error, since the switch will
// replace the stream. A switch that fails replaces nothing: the stream
// that failed is still on screen, and so must be its error and Reload.
describe('play route — a failed switch away from a failed stream', () => {
	it('puts the playback error and its Reload back', async () => {
		useShowHandlers(() => new HttpResponse(null, { status: 204 }));
		server.use(
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			)
		);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(
			() => target.querySelector('li[data-ep-num="3"] button') !== null,
			'the episode strip'
		);

		const video = playerVideo();
		Object.defineProperty(video, 'error', { value: { code: 3 }, configurable: true });
		video.dispatchEvent(new Event('error'));
		const reload = () =>
			target.querySelector('button.player-error-reload') as HTMLButtonElement | null;
		await until(() => reload() !== null, 'the Reload button');
		const shown = target.querySelector('.player-error-detail')?.textContent;

		(target.querySelector('li[data-ep-num="3"] button') as HTMLButtonElement).click();
		const switchStream = () =>
			FakeEventSource.instances.find(
				(i) => i.url.includes('episode=3') && !i.url.includes('prefetch=1')
			);
		await until(() => switchStream() !== undefined, "the switch's session request");
		switchStream()!.dispatch(
			'error',
			wire<AniErrorPayload>({ kind: 'episode_unavailable', key: 'error.play.episode_unavailable' })
		);
		await new Promise((r) => setTimeout(r, 200));

		expect(goto).not.toHaveBeenCalled();
		expect(reload()).not.toBeNull();
		expect(target.querySelector('.player-error-detail')?.textContent).toBe(shown);
	});

	it('a Reload whose fresh resolve fails puts the error and Reload back', async () => {
		useShowHandlers(() => new HttpResponse(null, { status: 204 }));
		server.use(
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			)
		);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');

		const video = playerVideo();
		Object.defineProperty(video, 'error', { value: { code: 3 }, configurable: true });
		video.dispatchEvent(new Event('error'));
		const reload = () =>
			target.querySelector('button.player-error-reload') as HTMLButtonElement | null;
		await until(() => reload() !== null, 'the Reload button');
		const shown = target.querySelector('.player-error-detail')?.textContent;
		reload()!.click();

		const fresh = () =>
			FakeEventSource.instances.find(
				(i) => i.url.includes('episode=1') && !i.url.includes('prefetch=1')
			);
		await until(() => fresh() !== undefined, "the Reload's fresh resolve");
		fresh()!.dispatch(
			'error',
			wire<AniErrorPayload>({ kind: 'episode_unavailable', key: 'error.play.episode_unavailable' })
		);
		await new Promise((r) => setTimeout(r, 200));

		expect(reload()).not.toBeNull();
		expect(target.querySelector('.player-error-detail')?.textContent).toBe(shown);
	});

	it('a switch that overtakes a Reload and fails puts the error and Reload back', async () => {
		let releaseEvict: () => void = () => {};
		let evictAsked = false;
		useShowHandlers(async () => {
			evictAsked = true;
			await new Promise<void>((r) => {
				releaseEvict = r;
			});
			return new HttpResponse(null, { status: 204 });
		});
		server.use(
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			)
		);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(
			() => target.querySelector('li[data-ep-num="3"] button') !== null,
			'the episode strip'
		);

		const video = playerVideo();
		Object.defineProperty(video, 'error', { value: { code: 3 }, configurable: true });
		video.dispatchEvent(new Event('error'));
		const reload = () =>
			target.querySelector('button.player-error-reload') as HTMLButtonElement | null;
		await until(() => reload() !== null, 'the Reload button');
		const shown = target.querySelector('.player-error-detail')?.textContent;
		reload()!.click();
		await until(() => evictAsked, "the Reload's eviction");

		(target.querySelector('li[data-ep-num="3"] button') as HTMLButtonElement).click();
		const switchStream = () =>
			FakeEventSource.instances.find(
				(i) => i.url.includes('episode=3') && !i.url.includes('prefetch=1')
			);
		await until(() => switchStream() !== undefined, "the switch's session request");
		const playsAtRelease = ownedPlays.length;
		const theSwitch = ownedPlays[playsAtRelease - 1];
		releaseEvict();
		switchStream()!.dispatch(
			'error',
			wire<AniErrorPayload>({ kind: 'episode_unavailable', key: 'error.play.episode_unavailable' })
		);
		// Both answers are in and acted on: the switch's failure puts the
		// error back, and the Reload's eviction stands the recovery down
		// rather than starting the switch a fresh resolve begins with.
		await actedOn(seen.evictions, "the Reload's eviction");
		await Promise.allSettled([theSwitch]);
		flushSync();

		expect(ownedPlays.length, 'the overtaken Reload starts no switch').toBe(playsAtRelease);
		expect(reload()).not.toBeNull();
		expect(target.querySelector('.player-error-detail')?.textContent).toBe(shown);
	});

	it('a switch whose navigation fails puts the error and Reload back', async () => {
		useShowHandlers(() => new HttpResponse(null, { status: 204 }));
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(
			() => target.querySelector('li[data-ep-num="3"] button') !== null,
			'the episode strip'
		);

		const video = playerVideo();
		Object.defineProperty(video, 'error', { value: { code: 3 }, configurable: true });
		video.dispatchEvent(new Event('error'));
		const reload = () =>
			target.querySelector('button.player-error-reload') as HTMLButtonElement | null;
		await until(() => reload() !== null, 'the Reload button');
		const shown = target.querySelector('.player-error-detail')?.textContent;

		vi.mocked(goto).mockRejectedValueOnce(new Error('navigation aborted'));
		(target.querySelector('li[data-ep-num="3"] button') as HTMLButtonElement).click();
		const switchStream = () =>
			FakeEventSource.instances.find(
				(i) => i.url.includes('episode=3') && !i.url.includes('prefetch=1')
			);
		await until(() => switchStream() !== undefined, "the switch's session request");
		switchStream()!.dispatch('done', session('session-3'));
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
		await new Promise((r) => setTimeout(r, 100));

		expect(reload()).not.toBeNull();
		expect(target.querySelector('.player-error-detail')?.textContent).toBe(shown);
		// The player never opened on episode 3: nothing is recorded.
		expect(marked).toBe(0);
		expect(syncWatchedToTrackers).not.toHaveBeenCalled();
	});
});

// A play is recorded only once its player opened: an episode switch —
// a tile, Next, Previous, auto-play — resolves with the backend asked to
// write no history (`record_later`), and the page records the watch,
// and tells the trackers, once the navigation to the episode landed.
describe('play route — the page says which session it shows', () => {
	it('shows its session once it rendered, the next one after a switch, and none once it went', async () => {
		useShowHandlers(() => new HttpResponse(null, { status: 204 }));
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		expect(playerShows('session-1')).toBe(true);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-3', episode: '3', kind: 'mp4' });
		await until(() => playerShows('session-3'), 'the session switched to');
		expect(playerShows('session-1')).toBe(false);
		unmount(app);
		app = null;
		expect(playerShows('session-3')).toBe(false);
	});
});

describe('play route — an episode switch records its watch once the player opened', () => {
	const switchStream = () =>
		FakeEventSource.instances.find(
			(i) => i.url.includes('episode=3') && !i.url.includes('prefetch=1')
		);

	async function switchToThree() {
		useShowHandlers(() => new HttpResponse(null, { status: 204 }));
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		await until(
			() => target.querySelector('li[data-ep-num="3"] button') !== null,
			'the episode strip'
		);
		(target.querySelector('li[data-ep-num="3"] button') as HTMLButtonElement).click();
		await until(() => switchStream() !== undefined, "the switch's session request");
	}

	it('asks the backend to write no history as the session resolves', async () => {
		await switchToThree();
		expect(new URL(switchStream()!.url, API_BASE).searchParams.get('record_later')).toBe('1');
		switchStream()!.dispatch('done', session('session-3'));
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
	});

	it('records the watch once the navigation to the episode landed', async () => {
		let land!: () => void;
		vi.mocked(goto).mockImplementationOnce(
			(href) =>
				new Promise<void>((r) => {
					land = () => {
						landAt(href);
						r();
					};
				})
		);
		await switchToThree();
		switchStream()!.dispatch('done', session('session-3'));
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
		await settled();
		expect(marked).toBe(0);
		expect(syncWatchedToTrackers).not.toHaveBeenCalled();
		land();
		await until(() => marked === 1, 'the watch recorded');
		await until(
			() => vi.mocked(syncWatchedToTrackers).mock.calls.length === 1,
			'the trackers told'
		);
	});

	it('records nothing when a later navigation overtook the one to the episode', async () => {
		// SvelteKit's goto resolves, too, when a later navigation overtook
		// it: the page is somewhere else, and the player never opened.
		vi.mocked(goto).mockImplementationOnce(async () => landAt(`/anime/${KITSU_ID}`));
		await switchToThree();
		switchStream()!.dispatch('done', session('session-3'));
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
		await settled();
		expect(marked).toBe(0);
		expect(syncWatchedToTrackers).not.toHaveBeenCalled();
	});

	it('records nothing when the play page threw as it rendered the episode', async () => {
		// The play page threw as it rendered the episode switched to, and
		// went. SvelteKit (2.59.1) leaves that navigation unsettled; this
		// stub settles it where a router that did would: on the player's
		// URL with no error page, and no player opened on the episode.
		vi.mocked(goto).mockImplementationOnce(async (href) => {
			if (app) unmount(app);
			app = null;
			landAt(href);
		});
		await switchToThree();
		switchStream()!.dispatch('done', session('session-3'));
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
		await settled();
		expect(marked).toBe(0);
		expect(syncWatchedToTrackers).not.toHaveBeenCalled();
	});

	it('records nothing when the player route failed and its error page shows', async () => {
		// SvelteKit renders its error page at the player's URL when the
		// route fails: the navigation lands there, and no player opened.
		vi.mocked(goto).mockImplementationOnce(async (href) => landOnErrorAt(href));
		await switchToThree();
		switchStream()!.dispatch('done', session('session-3'));
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the switch to navigate');
		await settled();
		expect(marked).toBe(0);
		expect(syncWatchedToTrackers).not.toHaveBeenCalled();
	});

	it('marks the watch under the tag a renumbered play landed on, as the session wrote it', async () => {
		// The backend keeps a play that landed on another tag under that
		// tag, written as the session names it; the mark reads the watch
		// back by it. Read back as a number ("3.5"), it would find no row.
		await switchToThree();
		switchStream()!.dispatch(
			'done',
			wire<CreateSessionResponse>(
				sessionAnswer({
					session_id: 'session-3',
					media_url: `${API_BASE}/s/session-3/file.mp4`,
					media_kind: 'mp4',
					episode: '3.50'
				})
			)
		);
		await until(() => marked === 1, 'the watch recorded');
		expect(markedEpisodes).toEqual(['3.50']);
	});
});
