// Acceptance: a file that holds two episodes, as Gintama's first does
// (episodes 1 and 2 in one 48-minute file).
//
// With the video sources switched on, the backend knows such a file
// once it has played, and says so: the play's answer names how far its
// file goes (`covers_to`), and the steps route answers across it. The
// player then steps past the file on Next and auto-play, finishing the
// file asks the backend to record its last episode, and a Continue
// card whose row stands inside the file opens the file where that
// episode begins. With the switch off the backend says none of it, and
// every one of these flows is the released one: on from 1 is 2, and
// Continue goes back to the episode left part-way.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, homeHandlers, kitsuRef } from './home-handlers';
import { availabilityAnswer, episodeAnswer, sessionAnswer, wire } from '../answers';
import { playerVideo, playerVideoInSlot } from './player-video';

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

import { goto } from '$app/navigation';
import HomePage from '../../src/routes/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import {
	__resetApiBaseForTests,
	type AiringStatus,
	type AvailabilityResponse,
	type Config,
	type CreateSessionResponse,
	type KitsuAnimeRef,
	type KitsuEpisode,
	type PlayFinished,
	type SkipInterval
} from '../../src/lib/api';
import { fakeStep } from '../../src/test/steps-fake';
import type { Steps, StepsAsk, StepsAsks } from '../../src/lib/availability/steps';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { readPosition, savePosition } from '../../src/lib/play/watch-position';

const KITSU_ID = '1';
const SHOW = 'Gintama';
const EPISODES = 12;
/** The joined file: 47.8 minutes, episode 2 beginning at 24. */
const LENGTH = 2868;
const SPLIT = 1440;

/** An event stream that never answers on its own, keeping each one
 *  opened: a play resolves over one (`playStream`). */
type EsHandler = (ev: MessageEvent) => void;
class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	listeners: Record<string, EsHandler[]> = {};
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	addEventListener(name: string, handler: EsHandler) {
		(this.listeners[name] ??= []).push(handler);
	}
	close() {}
	dispatch(name: string, data: string) {
		const ev = { data, type: name } as unknown as MessageEvent;
		for (const h of this.listeners[name] ?? []) h(ev);
	}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

/**
 * Where the backend sends a viewer of show 1, whose first file holds
 * episodes 1 and 2, with the switch on (offer/steps_joined.rs): past
 * the file from it, and a place kept inside it opened where 2 begins.
 * Asks about any other show, or with the switch off, are the plain
 * steps.
 */
function joinedStep(ask: StepsAsk, on: boolean): Steps {
	const plain = fakeStep(ask);
	if (!on || ask.kitsu_id !== KITSU_ID) return plain;
	const out: Steps = { ...plain };
	// A play that found its file holding 1 alone says so (`covers` 1):
	// that file is not the one that holds 1 and 2.
	if (ask.playing === 1 && out.around && ask.covers !== 1) {
		out.around = { ...out.around, next: { episode: 3, open: true } };
	}
	if (ask.last_watched === 2 && ask.left_part_way) {
		return { ...out, resume: { episode: 1 }, resume_at: SPLIT };
	}
	if ((ask.last_watched === 1 || ask.last_watched === 2) && !ask.left_part_way) {
		return { ...out, resume: { episode: 3 } };
	}
	return out;
}

function stepsRoute(on: boolean, asked: StepsAsk[]) {
	return http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
		const body = (await request.json()) as StepsAsks;
		asked.push(...body.asks);
		return HttpResponse.json<{ steps: Steps[] }>({
			steps: body.asks.map((a) => joinedStep(a, on))
		});
	});
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	vi.mocked(goto).mockClear();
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

function kitsuEpisodes(): KitsuEpisode[] {
	return Array.from({ length: EPISODES }, (_, i) =>
		episodeAnswer({
			id: `ep-${i + 1}`,
			number: i + 1,
			relative_number: i + 1,
			canonical_title: `Episode ${i + 1}`,
			length: 24,
			airdate: '2006-04-04'
		})
	);
}

/** The play streams opened for episode `episode`. */
const playsOf = (episode: number) =>
	FakeEventSource.instances.filter(
		(s) =>
			s.url.includes('/api/play/stream') &&
			new URL(s.url).searchParams.get('episode') === String(episode)
	);

describe('the player across a file that holds two episodes', () => {
	/** Opens episode 1 of show 1, as a play whose answer said its file
	 *  goes to `covers` (none with the switch off), with auto-play on. */
	async function openEpisodeOne(covers: number | null) {
		const finished: Record<string, unknown>[] = [];
		const asked: StepsAsk[] = [];
		server.use(
			stepsRoute(covers !== null, asked),
			http.get(`${API_BASE}/api/settings`, () =>
				HttpResponse.json<Config>({ ...appConfig(), auto_play_next: true })
			),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(KITSU_ID, SHOW, EPISODES),
					status: 'finished'
				})
			),
			http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
				HttpResponse.json<AiringStatus>({
					aired: EPISODES,
					next_episode: null,
					next_airing_at: null,
					upcoming: []
				})
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes())
			),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: EPISODES })
				)
			),
			http.post(
				`${API_BASE}/api/watch-order/:id/up-next`,
				() => new HttpResponse(null, { status: 503 })
			),
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
			http.post(`${API_BASE}/api/play/finished`, async ({ request }) => {
				finished.push((await request.json()) as Record<string, unknown>);
				return HttpResponse.json<PlayFinished>({ marked: 2 });
			}),
			http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
			http.get(`${API_BASE}/api/download/default-dir`, () =>
				HttpResponse.json<string | null>('/dl')
			)
		);
		const query: Record<string, string> = { session: 'session-1', episode: '1', kind: 'mp4' };
		if (covers !== null) query.covers = String(covers);
		setUrl(`/play/${KITSU_ID}`, query);
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		await until(() => (target.textContent ?? '').includes(SHOW), 'the show detail');
		const video = playerVideo();
		Object.defineProperty(video, 'duration', { configurable: true, get: () => LENGTH });
		video.dispatchEvent(new Event('loadedmetadata'));
		video.dispatchEvent(new Event('durationchange'));
		video.dispatchEvent(new Event('playing'));
		await until(() => asked.some((a) => a.playing === 1), 'where the episode playing goes');
		return { video, finished, asked };
	}

	async function playToEnd(video: HTMLVideoElement) {
		video.currentTime = LENGTH;
		video.dispatchEvent(new Event('timeupdate'));
		video.dispatchEvent(new Event('ended'));
		await new Promise((r) => setTimeout(r, 0));
	}

	it('with the switch on, auto-play goes past the file and finishing it records its last episode', async () => {
		const { video, finished, asked } = await openEpisodeOne(2);
		const ask = asked.find((a) => a.playing === 1);
		expect(ask).toMatchObject({ kitsu_id: KITSU_ID, mode: 'sub', covers: 2 });
		await playToEnd(video);
		await until(() => playsOf(3).length > 0, 'episode 3 asked for');
		expect(playsOf(2)).toEqual([]);
		await until(() => finished.length > 0, 'the finished file told');
		expect(finished[0]).toMatchObject({ episode: '1', kitsu_id: KITSU_ID, mode: 'sub' });
	});

	it('with the switch on, a file its play found holding episode 1 alone goes on to episode 2', async () => {
		// Another source keeps 1 and 2 as one file; the one playing is
		// its own source's 1, at Kitsu's length.
		const { video, finished, asked } = await openEpisodeOne(1);
		expect(asked.find((a) => a.playing === 1)).toMatchObject({ kitsu_id: KITSU_ID, covers: 1 });
		await playToEnd(video);
		await until(() => playsOf(2).length > 0, 'episode 2 asked for');
		await new Promise((r) => setTimeout(r, 50));
		expect(playsOf(3)).toEqual([]);
		expect(finished).toEqual([]);
	});

	it('with the switch off, auto-play goes on to episode 2 and asks nothing more', async () => {
		const { video, finished, asked } = await openEpisodeOne(null);
		expect(asked.find((a) => a.playing === 1)).not.toHaveProperty('covers');
		await playToEnd(video);
		await until(() => playsOf(2).length > 0, 'episode 2 asked for');
		await new Promise((r) => setTimeout(r, 50));
		expect(playsOf(3)).toEqual([]);
		expect(finished).toEqual([]);
	});
});

describe('Continue onto a place inside a file that holds two episodes', () => {
	const resumeButton = () =>
		Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.includes(SHOW)) ??
		null;

	/** Home with one row, at episode 2, left part-way there, with the
	 *  switch `on` or off; clicks its card and settles the play. */
	async function continueFromTwo(on: boolean): Promise<URL> {
		savePosition(KITSU_ID, 2, 300, SPLIT);
		const asked: StepsAsk[] = [];
		server.use(
			...homeHandlers(
				{ history: [{ ep_no: '2', id: 'listing:gintama-1', title: SHOW, kitsu_id: KITSU_ID }] },
				[
					stepsRoute(on, asked),
					http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
						HttpResponse.json<KitsuAnimeRef>(kitsuRef(KITSU_ID, SHOW, EPISODES))
					),
					http.post(
						`${API_BASE}/api/play/mark-watched`,
						() => new HttpResponse(null, { status: 204 })
					)
				]
			)
		);
		app = mount(HomePage, { target });
		await until(() => resumeButton() !== null, 'the resolved Continue card');
		resumeButton()!.click();
		await until(
			() => FakeEventSource.instances.some((s) => s.url.includes('/api/play/stream')),
			'the resume play stream'
		);
		const stream = FakeEventSource.instances.find((s) => s.url.includes('/api/play/stream'))!;
		stream.dispatch(
			'done',
			wire<CreateSessionResponse>(
				sessionAnswer({
					session_id: 's-1',
					media_url: `${API_BASE}/s/s-1/file.mp4`,
					media_kind: 'mp4',
					...(on ? { covers_to: 2 } : {})
				})
			)
		);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		expect(asked.some((a) => a.kitsu_id === KITSU_ID && a.mode === 'sub')).toBe(true);
		return new URL(stream.url);
	}

	const opened = () => String(vi.mocked(goto).mock.calls.at(-1)?.[0] ?? '');

	it('with the switch on, opens the file where episode 2 begins', async () => {
		const stream = await continueFromTwo(true);
		expect(stream.searchParams.get('episode')).toBe('1');
		expect(readPosition(KITSU_ID, 1)).toBe(SPLIT);
		expect(readPosition(KITSU_ID, 2)).toBeNull();
		const query = new URLSearchParams(opened().split('?')[1] ?? '');
		expect(query.get('episode')).toBe('1');
		expect(query.get('covers')).toBe('2');
	});

	it('with the switch off, goes back to episode 2 where it was left', async () => {
		const stream = await continueFromTwo(false);
		expect(stream.searchParams.get('episode')).toBe('2');
		expect(readPosition(KITSU_ID, 2)).toBe(300);
		expect(readPosition(KITSU_ID, 1)).toBeNull();
		expect(opened()).not.toContain('covers');
	});
});
