// Acceptance: the stale-stream recovery announces itself and hands
// playback back where it stood.
//
// A mid-stream network error triggers the silent recovery. The user
// must see a toast naming what is happening (the black frame used to
// be unexplained), and once the fresh session attaches, playback
// must resume from where it stalled instead of restarting at zero.
//
// The toast surface renders in the layout, which this tier does not
// mount, so the assertion reads the toast store the surface renders
// from. The stream is an mp4 session — happy-dom has no MediaSource —
// and the video error is simulated the way Chromium reports it:
// MediaError code 2 on the element plus an `error` event.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { ownedPlays } from './owned-plays';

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
// What a recovery for a page left is judged by. It acts on its
// eviction's answer in the turn that answer settles, and a fresh
// resolve starts there as a switch, through `runOwnedPlay`: recording
// both lets a case wait for the page to have acted on the answer
// rather than for a fixed time.
const seen = vi.hoisted(() => ({ evictions: [] as Promise<unknown>[] }));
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

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { getOrFire, makeKey } from '../../src/lib/play/play-cache';
import { playerVideo, playerVideoInSlot } from './player-video';

import type {
	AiringStatus,
	AniErrorPayload,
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
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	seen.evictions.length = 0;
	ownedPlays.length = 0;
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

describe('play route — the stale-stream recovery is visible and lossless', () => {
	it('toasts the recovery and resumes playback where it stalled', async () => {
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
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
			http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
		);

		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });

		await until(() => playerVideoInSlot(), 'the video in its slot');
		const video = playerVideo();
		// The show detail must have landed before the recovery can run;
		// the episode-nav cluster renders once it has.
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');

		// Twelve minutes in, the stream dies the way Chromium reports a
		// network failure mid-play.
		video.currentTime = 720;
		Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
		const toastsBefore = toastStore.items.length;
		const streamsBefore = FakeEventSource.instances.length;
		video.dispatchEvent(new Event('error'));

		// The silent recovery announces itself…
		await until(() => toastStore.items.length > toastsBefore, 'the recovery toast');
		const toast = toastStore.items[toastStore.items.length - 1];
		expect(toast.message).toBe(m.play_stall_toast_link_stale());
		expect(toast.kind).toBe('info');

		// …and re-resolves. The fresh session lands the way the real
		// navigation would: done on the recovery's stream, then the
		// session URL (goto is stubbed in this tier).
		await until(
			() => FakeEventSource.instances.length > streamsBefore,
			'the recovery resolve stream'
		);
		FakeEventSource.instances[FakeEventSource.instances.length - 1].dispatch(
			'done',
			wire<CreateSessionResponse>(
				sessionAnswer({
					session_id: 'session-2',
					media_url: `${API_BASE}/s/session-2/file.mp4`,
					media_kind: 'mp4'
				})
			)
		);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-2', episode: '1', kind: 'mp4' });

		// The re-attach starts at zero; metadata arriving is when the
		// page can seek. happy-dom never fires loadedmetadata on its
		// own, so the test fires what the browser would.
		await until(() => video.src.includes('session-2'), 'the fresh session to attach');
		video.currentTime = 0;
		video.dispatchEvent(new Event('loadedmetadata'));
		await until(() => video.currentTime === 720, 'playback to resume where it stalled');
	});

	it('a recovery inside a file of two episodes resumes in the second, in its own file', async () => {
		// Thirty minutes into a file of episodes 1 and 2, the second
		// beginning at 24:00, the stream dies. The replacement's play is
		// asked with episode 2 beside 1 (`place`), so a source whose file
		// of 1 holds 1 alone plays 2 instead, and 2 opens six minutes in.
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
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
			http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
		);

		setUrl(`/play/${KITSU_ID}`, {
			session: 'session-1',
			episode: '1',
			kind: 'mp4',
			covers: '2',
			split: '1440'
		});
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		const video = playerVideo();
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');

		Object.defineProperty(video, 'duration', { configurable: true, get: () => 2868 });
		video.currentTime = 1800;
		Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
		const streamsBefore = FakeEventSource.instances.length;
		video.dispatchEvent(new Event('error'));
		await until(
			() => FakeEventSource.instances.length > streamsBefore,
			'the recovery resolve stream'
		);
		const stream = FakeEventSource.instances[FakeEventSource.instances.length - 1];
		const asked = new URL(stream.url).searchParams;
		expect(asked.get('episode')).toBe('1');
		expect(asked.get('place')).toBe('2');

		stream.dispatch(
			'done',
			wire<CreateSessionResponse>(
				sessionAnswer({
					session_id: 'session-2',
					media_url: `${API_BASE}/s/session-2/file.mp4`,
					media_kind: 'mp4',
					episode: '2'
				})
			)
		);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-2', episode: '2', kind: 'mp4' });
		await until(() => video.src.includes('session-2'), 'the fresh session to attach');
		video.currentTime = 0;
		video.dispatchEvent(new Event('loadedmetadata'));
		await until(() => video.currentTime === 360, 'playback to resume six minutes into 2');
		// The session the recovery's play brought, episode 2's, is kept
		// as the answer to a play asked with that place, never as a play
		// of episode 1 alone: one now asks afresh.
		const fire = vi.fn(async () =>
			sessionAnswer({
				session_id: 'session-3',
				media_url: `${API_BASE}/s/session-3/file.mp4`,
				media_kind: 'mp4'
			})
		);
		await getOrFire(makeKey(KITSU_ID, 1, 'sub'), fire);
		expect(fire).toHaveBeenCalledOnce();
	});

	it('the captured position survives a play-page remount', async () => {
		// A recovery captures the position, and the viewer leaves
		// before it lands; coming back to the episode is a FRESH
		// play-page mount with a fresh video. The pending position
		// rides the recovery's carrier, not the destroyed component,
		// so the remounted attach still seeks back.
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
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
			http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
		);

		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		const video = playerVideo();
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');

		// The stream dies twelve minutes in; the recovery captures the
		// position…
		video.currentTime = 720;
		Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
		const streamsBefore = FakeEventSource.instances.length;
		video.dispatchEvent(new Event('error'));
		await until(
			() => FakeEventSource.instances.length > streamsBefore,
			'the recovery resolve stream'
		);

		// …and the page is gone before the landing.
		unmount(app);
		app = null;

		// Coming back is a fresh mount with its own video.
		setUrl(`/play/${KITSU_ID}`, { session: 'session-2', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(
			() => playerVideoInSlot() && playerVideo().src.includes('session-2'),
			'the fresh mount to attach'
		);
		const fresh = playerVideo();
		expect(fresh).not.toBe(video);
		fresh.currentTime = 0;
		fresh.dispatchEvent(new Event('loadedmetadata'));
		await until(() => fresh.currentTime === 720, 'playback to resume where it stalled');
	});

	it('a provider 503 on a play click names the source as down', async () => {
		// End-to-end through the typed SSE payload: the click joins
		// the next-episode warm's stream, the server answers with the
		// upstream envelope, and the failure overlay must say the
		// source is down — not "check your connection", which sent a
		// user chasing their own VPN through a provider maintenance
		// window.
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
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
		);

		// A session id no other case uses, so the case reads alone.
		setUrl(`/play/${KITSU_ID}`, { session: 'session-down', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
		// The narrowed warm resolves episode 2 — the click below joins
		// its in-flight stream.
		await until(
			() => FakeEventSource.instances.some((i) => i.url.includes('episode=2')),
			'the next-episode warm stream'
		);

		const tile = target.querySelector('li[data-ep-num="2"] button') as HTMLButtonElement;
		expect(tile).not.toBeNull();
		tile.click();

		// The click takes over the warm: it aborts the background
		// stream and opens its own interactive one (no prefetch flag)
		// — the provider's answer arrives on THAT stream.
		await until(
			() =>
				FakeEventSource.instances.some(
					(i) => i.url.includes('episode=2') && !i.url.includes('prefetch=1')
				),
			"the click's interactive stream"
		);
		const interactive = FakeEventSource.instances
			.filter((i) => i.url.includes('episode=2') && !i.url.includes('prefetch=1'))
			.pop()!;
		interactive.dispatch(
			'error',
			wire<AniErrorPayload>({ kind: 'upstream', status: 503, key: 'error.network.upstream' })
		);
		await until(
			() => (target.textContent ?? '').includes(m.play_play_failure_source_down()),
			'the source-down copy on the failure overlay'
		);
	});

	it('a superseded attach cancels its pending resume seek', async () => {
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
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
			http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
		);

		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });

		await until(() => playerVideoInSlot(), 'the video in its slot');
		const video = playerVideo();
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');

		// A recovery captures the position and its fresh session
		// attaches, arming the pending seek…
		video.currentTime = 720;
		Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
		const streamsBefore = FakeEventSource.instances.length;
		video.dispatchEvent(new Event('error'));
		await until(
			() => FakeEventSource.instances.length > streamsBefore,
			'the recovery resolve stream'
		);
		FakeEventSource.instances[FakeEventSource.instances.length - 1].dispatch(
			'done',
			wire<CreateSessionResponse>(
				sessionAnswer({
					session_id: 'session-2',
					media_url: `${API_BASE}/s/session-2/file.mp4`,
					media_kind: 'mp4'
				})
			)
		);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-2', episode: '1', kind: 'mp4' });
		await until(() => video.src.includes('session-2'), 'the recovered session to attach');

		// …but before its metadata lands, the user moves on and a
		// different session attaches. The armed seek belongs to the
		// superseded attach and must not fire into this one.
		setUrl(`/play/${KITSU_ID}`, { session: 'session-3', episode: '2', kind: 'mp4' });
		await until(() => video.src.includes('session-3'), 'the superseding session to attach');
		video.currentTime = 0;
		video.dispatchEvent(new Event('loadedmetadata'));
		await new Promise((r) => setTimeout(r, 100));
		expect(video.currentTime).toBe(0);
	});
});

describe('play route — a recovery for a show the page has left', () => {
	for (const [how, back] of [
		['to another show', false],
		['away and back', true]
	] as const) {
		it(`does not re-resolve after the page moved ${how}`, async () => {
			// The route's component is reused across shows. A recovery
			// started for the first show waits on the cache eviction; the
			// page moves to another show meanwhile. Resolving afresh then
			// would play the wrong show's episode into the new page.
			let release!: () => void;
			const held = new Promise<void>((r) => (release = r));
			let evicting = false;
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
				http.post(
					`${API_BASE}/api/play/mark-watched`,
					() => new HttpResponse(null, { status: 204 })
				),
				http.get(`${API_BASE}/api/download/default-dir`, () =>
					HttpResponse.json<string | null>('/dl')
				),
				http.post(`${API_BASE}/api/play/cache/evict`, async () => {
					evicting = true;
					await held;
					return new HttpResponse(null, { status: 204 });
				}),
				http.get(`${API_BASE}/api/aniskip/:id/:episode`, () =>
					HttpResponse.json<SkipInterval[]>([])
				)
			);

			setUrl(`/play/${KITSU_ID}`, { session: 'session-left', episode: '1', kind: 'mp4' });
			app = mount(PlayPage, { target });
			await until(() => playerVideoInSlot(), 'the video in its slot');
			const video = playerVideo();
			await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');

			video.currentTime = 720;
			Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
			video.dispatchEvent(new Event('error'));
			await until(() => evicting, 'the recovery to evict the stale resolution');

			setParams({ id: '777' });
			setUrl('/play/777', { session: 'session-other', episode: '1', kind: 'mp4' });
			await new Promise((r) => setTimeout(r, 20));
			if (back) {
				setParams({ id: KITSU_ID });
				setUrl(`/play/${KITSU_ID}`, { session: 'session-left', episode: '1', kind: 'mp4' });
				await new Promise((r) => setTimeout(r, 20));
			}
			const streamsBefore = FakeEventSource.instances.length;
			const playsBefore = ownedPlays.length;
			release();
			// The page has acted on the eviction's answer. A fresh resolve
			// starts as a switch in that turn; its stream opens later, once
			// the request's URL is read, so the switch is what is ruled out.
			await until(() => seen.evictions.length > 0, 'the eviction');
			await Promise.allSettled([seen.evictions[seen.evictions.length - 1]]);
			expect(ownedPlays.length, 'no switch is started after the move').toBe(playsBefore);
			expect(FakeEventSource.instances.length, 'no fresh resolve after the move').toBe(
				streamsBefore
			);
		});
	}
});
