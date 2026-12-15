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

import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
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

// An hls.js engine for a play served as HLS: it attaches, loads when
// told, and stops when told, counting each. A play served as an mp4
// never builds one.
vi.mock('hls.js', () => {
	type Handler = (event: string, data: unknown) => void;
	class FakeHls {
		static instances: FakeHls[] = [];
		static Events = {
			ERROR: 'hlsError',
			FRAG_LOADED: 'hlsFragLoaded',
			MANIFEST_LOADING: 'hlsManifestLoading',
			MANIFEST_PARSED: 'hlsManifestParsed'
		};
		static isSupported() {
			return true;
		}
		handlers: Record<string, Handler[]> = {};
		startLoadCalls = 0;
		loadSourceCalls = 0;
		// Where each load was told to start (-1, hls.js's default: where
		// it left off).
		startLoadAt: number[] = [];
		stopLoadCalls = 0;
		levels: unknown[] = [];
		startLevel = -1;
		loadLevel = -1;
		nextLevel = -1;
		currentLevel = -1;
		autoLevelEnabled = true;
		subtitleTracks: unknown[] = [];
		allSubtitleTracks: unknown[] = [];
		subtitleTrack = -1;
		subtitleDisplay = true;
		media: HTMLMediaElement | null = null;
		constructor() {
			FakeHls.instances.push(this);
		}
		loadSource() {
			this.loadSourceCalls += 1;
		}
		attachMedia(media: HTMLMediaElement) {
			this.media = media;
		}
		on(event: string, handler: Handler) {
			(this.handlers[event] ??= []).push(handler);
		}
		startLoad(at = -1) {
			this.startLoadCalls += 1;
			this.startLoadAt.push(at);
		}
		stopLoad() {
			this.stopLoadCalls += 1;
		}
		destroy() {}
		emit(event: string, data: unknown) {
			for (const h of this.handlers[event] ?? []) h(event, data);
		}
	}
	return { default: FakeHls };
});

import Hls from 'hls.js';
import { goto } from '$app/navigation';
import HomePage from '../../src/routes/+page.svelte';
import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import {
	__resetApiBaseForTests,
	type AiringStatus,
	type AvailabilityResponse,
	type Config,
	type CreateSessionResponse,
	type HistoryNumber,
	type HistoryRowByKitsu,
	type KitsuAnimeRef,
	type KitsuEpisode,
	type PlayFinished,
	type SkipInterval
} from '../../src/lib/api';
import { fakeStep } from '../../src/test/steps-fake';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { m } from '../../src/lib/paraglide/messages';
import type { Steps, StepsAsk, StepsAsks } from '../../src/lib/availability/steps';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import {
	clearPosition,
	readKept,
	readPosition,
	savePosition
} from '../../src/lib/play/watch-position';
import { rememberChoice } from '../../src/lib/versions/version-choice';
import { rememberServedCopy, servedCopy } from '../../src/lib/versions/served-copy';
import { get } from 'svelte/store';
import { breadcrumb } from '../../src/lib/breadcrumb';
import { externalOpenLabel } from '../../src/lib/play/external-label';
import { saveStartLook } from '../../src/lib/play/start-look';
import { episodeNumeral } from '../../src/lib/play/start-veil';
import { StripPager } from '../../src/lib/play/strip-pager';

type FakeHlsT = {
	startLoadCalls: number;
	startLoadAt: number[];
	stopLoadCalls: number;
	loadSourceCalls: number;
	emit: (event: string, data: unknown) => void;
};
const hlsInstances = () => (Hls as unknown as { instances: FakeHlsT[] }).instances;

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
 * steps, and so are asks naming a copy other than the numbered one,
 * whose files and holes the sources do not keep.
 */
function joinedStep(ask: StepsAsk, on: boolean): Steps {
	const plain = fakeStep(ask);
	if (!on || ask.kitsu_id !== KITSU_ID) return plain;
	if (ask.version != null && ask.version !== 'standard') return plain;
	const out: Steps = { ...plain };
	if (ask.playing === 1 && out.around) {
		// Next goes past the file playing only as far as its play said
		// (`covers` 2). A play that said nothing steps on as without
		// joins, onto 2, which every source notes it has nothing at: a
		// plain hole closes it. A file found holding 1 alone (`covers` 1)
		// is the source's that lists 2 apart, so 2 is no hole.
		if (ask.covers === 2) out.around = { ...out.around, next: { episode: 3, open: true } };
		else if (ask.covers == null) out.around = { ...out.around, next: { episode: 2, open: false } };
	}
	if (ask.last_watched === 2 && ask.left_part_way) {
		return { ...out, resume: { episode: 1 }, resume_at: SPLIT };
	}
	return out;
}

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
/** The window's bridge before a case switched the sources on. */
let bridge: FlagsBridge['aniGui'] | null = null;

/** A window launched with the video sources on, for what the player
 *  kept in one. */
const SOURCES_ON = { aniGui: { flags: { video_sources: true } } };

/** The window launched with the video sources on, as a backend
 *  answering with the switch on was; `afterEach` puts it back. */
function launchWithSources(): void {
	if (bridge !== null) return;
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...bridge, flags: { ...bridge?.flags, video_sources: true } };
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
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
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
	/** Opens episode 1 of show 1 (`episode`, another), as a play whose
	 *  answer said its file goes to `covers` (none with the switch off),
	 *  with auto-play on, served as an mp4 (`kind`, as HLS). */
	async function openEpisodeOne(
		covers: number | null,
		{
			episode = 1,
			kind = 'mp4' as 'mp4' | 'hls',
			detail = true,
			split = null as number | null,
			on = covers !== null,
			copy = null as string | null,
			chose = undefined as string | undefined,
			started = true,
			metadata = true,
			oneCard = false,
			// The steps route in place of the plain one, noting what is asked
			// in `asked` as that does.
			steps = null as ((asked: StepsAsk[]) => ReturnType<typeof http.post>) | null,
			// Aniskip's times for the file, and whether an ending is skipped
			// by itself.
			skips = [] as SkipInterval[],
			autoSkipEd = false
		} = {}
	) {
		const finished: Record<string, unknown>[] = [];
		const asked: StepsAsk[] = [];
		server.use(
			steps ? steps(asked) : stepsRoute(on, asked),
			http.get(`${API_BASE}/api/settings`, () =>
				HttpResponse.json<Config>({
					...appConfig(),
					auto_play_next: true,
					auto_skip_ed: autoSkipEd
				})
			),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				detail
					? HttpResponse.json<KitsuAnimeRef>({
							...kitsuRef(KITSU_ID, SHOW, EPISODES),
							status: 'finished'
						})
					: new HttpResponse(null, { status: 503 })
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
					oneCard
						? // The sources' offer, listing the file as one card.
							({
								...availabilityAnswer({ available: true, episode_count: EPISODES }),
								known_upto: EPISODES,
								also_playable: [],
								withheld: [],
								joined: [{ first: 1, last: 2, secs: LENGTH }],
								pending: false,
								revision: 'r1'
							} as AvailabilityResponse)
						: availabilityAnswer({ available: true, episode_count: EPISODES })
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
			http.get(`${API_BASE}/api/aniskip/:id/:episode`, () =>
				HttpResponse.json<SkipInterval[]>(skips)
			),
			http.get(`${API_BASE}/api/download/default-dir`, () =>
				HttpResponse.json<string | null>('/dl')
			)
		);
		const query: Record<string, string> = {
			session: 'session-1',
			episode: String(episode),
			kind
		};
		if (covers !== null) query.covers = String(covers);
		if (split !== null) query.split = String(split);
		// The copy the session says served, as the page opening the
		// player carries it ($lib/play/play-url).
		if (copy !== null) query.copy = copy;
		// The copy chosen when the play was asked, as the page opening
		// the player carries it.
		if (chose !== undefined) query.chose = chose;
		// The player keeps the copy served only in a launch with the
		// sources on.
		if (on) launchWithSources();
		setUrl(`/play/${KITSU_ID}`, query);
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		if (detail) await until(() => (target.textContent ?? '').includes(SHOW), 'the show detail');
		const video = playerVideo();
		Object.defineProperty(video, 'duration', { configurable: true, get: () => LENGTH });
		// Not in (`metadata` false): the stream's resume seek waits for it.
		if (metadata) {
			video.dispatchEvent(new Event('loadedmetadata'));
			video.dispatchEvent(new Event('durationchange'));
		}
		// Not started: the start veil stays up.
		if (started) video.dispatchEvent(new Event('playing'));
		await until(() => asked.some((a) => a.playing === episode), 'where the episode playing goes');
		return { video, finished, asked };
	}

	async function playToEnd(video: HTMLVideoElement) {
		video.currentTime = LENGTH;
		video.dispatchEvent(new Event('timeupdate'));
		video.dispatchEvent(new Event('ended'));
		await new Promise((r) => setTimeout(r, 0));
	}

	it('with the switch on, auto-play goes past the file and finishing it records its last episode', async () => {
		// A place kept in 2, as Continue keeps one beside the file's.
		savePosition(KITSU_ID, 2, 300, SPLIT);
		const { video, finished, asked } = await openEpisodeOne(2);
		const ask = asked.find((a) => a.playing === 1);
		expect(ask).toMatchObject({ kitsu_id: KITSU_ID, mode: 'sub', covers: 2 });
		await playToEnd(video);
		await until(() => playsOf(3).length > 0, 'episode 3 asked for');
		expect(playsOf(2)).toEqual([]);
		await until(() => finished.length > 0, 'the finished file told');
		expect(finished[0]).toMatchObject({ episode: '1', kitsu_id: KITSU_ID, mode: 'sub' });
		// Watched through, 2 is left part-way no more.
		expect(readPosition(KITSU_ID, 2)).toBeNull();
	});

	it('with the switch on, a place rewound into 2 after the file reached its end is kept under 2', async () => {
		// The last minutes reached record 2 watched; the viewer goes back
		// six minutes into 2 and leaves. Continue reads 2's place. The
		// steps answer an earlier case kept for this player is dropped, as
		// a backend saying the sources changed drops it, so this one asks.
		factsSeen('rewound-before');
		factsSeen('rewound');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		video.currentTime = LENGTH - 60;
		video.dispatchEvent(new Event('pause'));
		video.currentTime = SPLIT + 360;
		video.dispatchEvent(new Event('pause'));
		expect(readPosition(KITSU_ID, 2)).toBe(360);
	});

	/** Every place the player names the episode playing: the top bar,
	 *  the episode buttons' current one, the strip's current card, the
	 *  window's title and the breadcrumb's last step. */
	const named = () => ({
		bar: target.querySelector('.np-ep')?.textContent?.trim(),
		nav: target.querySelector('.ep-current-btn span')?.textContent?.trim(),
		strip: target.querySelector('.ep-card-current')?.closest('li')?.getAttribute('data-ep-num'),
		title: document.title,
		trail: get(breadcrumb).at(-1)?.label
	});
	const naming = (episode: number) => {
		const n = String(episode);
		return {
			bar: m.play_now_playing_episode_label({ episode: n }),
			nav: m.play_episode_nav_current_label({ episode: n }),
			strip: n,
			// The episode's own title (Kitsu's) follows it too.
			title: `${m.play_head_title_episode_prefix({ episode: n })} · Episode ${n} · ${SHOW} · ani-gui`,
			trail: m.play_head_title_episode_prefix({ episode: n })
		};
	};
	const namesEpisode = (episode: number, what: string) =>
		until(
			() => JSON.stringify(named()) === JSON.stringify(naming(episode)),
			`episode ${episode} named (${what}): ${JSON.stringify(named())}`
		);
	const moveTo = (video: HTMLVideoElement, seconds: number, event: 'timeupdate' | 'seeking') => {
		video.currentTime = seconds;
		video.dispatchEvent(new Event(event));
	};
	const settle = () => new Promise((r) => setTimeout(r, 20));
	/** Drops the steps answer an earlier case kept for this player, as a
	 *  backend saying the sources changed drops it, so this one asks. */
	const freshSteps = (name: string) => {
		factsSeen(`${name}-before`);
		factsSeen(name);
	};

	it('with the switch on, names the episode the playhead is in: 1 before the split, 2 past it, 1 again after a seek back', async () => {
		freshSteps('named-split');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		await namesEpisode(1, 'at the start');
		moveTo(video, SPLIT - 1, 'timeupdate');
		await settle();
		expect(named()).toEqual(naming(1));
		moveTo(video, SPLIT + 5, 'timeupdate');
		await namesEpisode(2, 'past the split');
		moveTo(video, SPLIT - 300, 'seeking');
		await namesEpisode(1, 'after a seek back');
		moveTo(video, SPLIT + 600, 'seeking');
		await namesEpisode(2, 'after a seek past the split');
	});

	it('with the switch on, a stream on its way to a place in 2 is named 2 before it gets there', async () => {
		freshSteps('named-heading');
		// Kept 5 minutes into 2 of the file: the attach seeks there, and
		// until that seek lands the element still reads the start.
		savePosition(KITSU_ID, 1, SPLIT + 300, LENGTH, undefined, null, { last: 2, split: SPLIT });
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		await namesEpisode(2, 'on its way');
		moveTo(video, 0, 'timeupdate');
		await settle();
		expect(named()).toEqual(naming(2));
	});

	it("with the switch on, a stream's resume seek landing before the split names 1, though the time read before it landed", async () => {
		freshSteps('named-heading-lands');
		savePosition(KITSU_ID, 1, SPLIT + 300, LENGTH, undefined, null, { last: 2, split: SPLIT });
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		await namesEpisode(2, 'on its way');
		// The player reads the time as the seek starts; the seek's landing
		// comes after, with no time update behind it while paused.
		moveTo(video, 100, 'seeking');
		await settle();
		video.dispatchEvent(new Event('seeked'));
		await namesEpisode(1, 'landed before the split');
	});

	it('with the switch on, the start veil of a stream on its way to a place in 2 names 2, and resumes at the time into 2', async () => {
		freshSteps('named-veil');
		// The card look names the episode; the still look only the time.
		saveStartLook(window.localStorage, 'card');
		savePosition(KITSU_ID, 1, SPLIT + 300, LENGTH, undefined, null, { last: 2, split: SPLIT });
		await openEpisodeOne(2, { split: SPLIT, started: false });
		const veil = () => target.querySelector('.start-veil');
		const card = () => ({
			numeral: veil()?.querySelector('.numeral')?.textContent?.trim(),
			title: veil()?.querySelector('.card-title')?.textContent?.trim(),
			caption: veil()?.querySelector('.card-caption')?.textContent?.trim()
		});
		const expected = {
			numeral: episodeNumeral(2),
			title: 'Episode 2',
			caption: m.playstart_resuming({ time: '5:00' })
		};
		await until(
			() => JSON.stringify(card()) === JSON.stringify(expected),
			`the veil naming episode 2 and the time into it: ${JSON.stringify(card())}`
		);
	});

	it('with the switch off, the start veil of a point the length forgets loads the episode from its start, with no time to resume at', async () => {
		freshSteps('named-veil-forgotten-off');
		saveStartLook(window.localStorage, 'card');
		// Kept 30 s before the end, while the length was not known.
		savePosition(KITSU_ID, 1, LENGTH - 30, Number.NaN);
		const { video } = await openEpisodeOne(null, { started: false, kind: 'hls' });
		const veil = () => target.querySelector('.start-veil');
		const look = () => ({
			numeral: veil()?.querySelector('.numeral')?.textContent?.trim(),
			caption: veil()?.querySelector('.card-caption')?.textContent?.trim()
		});
		await until(() => video.currentTime === 0 && look().numeral !== undefined, 'the veil');
		await settle();
		expect(look()).toEqual({
			numeral: episodeNumeral(1),
			caption: m.playstart_starting({ n: '1' })
		});
	});

	it('with the switch on, the start veil of the file opened where 2 begins names 2 and loads it from its start, with no time to resume at', async () => {
		freshSteps('named-veil-split');
		saveStartLook(window.localStorage, 'card');
		// Continue opens the file where 2 begins when nothing was kept in 2.
		savePosition(KITSU_ID, 1, SPLIT, LENGTH, undefined, null, { last: 2, split: SPLIT });
		await openEpisodeOne(2, { split: SPLIT, started: false });
		const veil = () => target.querySelector('.start-veil');
		const look = () => ({
			numeral: veil()?.querySelector('.numeral')?.textContent?.trim(),
			caption: veil()?.querySelector('.card-caption')?.textContent?.trim()
		});
		const expected = { numeral: episodeNumeral(2), caption: m.playstart_starting({ n: '2' }) };
		await until(
			() => JSON.stringify(look()) === JSON.stringify(expected),
			`the veil loading 2 from its start: ${JSON.stringify(look())}`
		);
	});

	it("with the switch on, the start veil of a place kept within 2's first second loads 2 from its start, not at 0:00", async () => {
		freshSteps('named-veil-first-second');
		saveStartLook(window.localStorage, 'card');
		// Left a moment after a press on 2's card moved there.
		savePosition(KITSU_ID, 1, SPLIT + 0.4, LENGTH, undefined, null, { last: 2, split: SPLIT });
		await openEpisodeOne(2, { split: SPLIT, started: false });
		const veil = () => target.querySelector('.start-veil');
		const look = () => ({
			numeral: veil()?.querySelector('.numeral')?.textContent?.trim(),
			caption: veil()?.querySelector('.card-caption')?.textContent?.trim()
		});
		const expected = { numeral: episodeNumeral(2), caption: m.playstart_starting({ n: '2' }) };
		await until(
			() => JSON.stringify(look()) === JSON.stringify(expected),
			`the veil loading 2 from its start: ${JSON.stringify(look())}`
		);
	});

	it("with the switch on, the start veil of a place in 2 the file's end forgets names 1, loading from its start", async () => {
		freshSteps('named-veil-forgotten');
		saveStartLook(window.localStorage, 'card');
		// Kept 30 s before the file's end, while its length was not known:
		// the length, once in, forgets it.
		savePosition(KITSU_ID, 1, LENGTH - 30, Number.NaN, undefined, null, {
			last: 2,
			split: SPLIT
		});
		// Served as HLS, the engine starts at the point: forgotten, the
		// stream is sought back to the start, the veil up until it lands.
		const { video } = await openEpisodeOne(2, { split: SPLIT, started: false, kind: 'hls' });
		const veil = () => target.querySelector('.start-veil');
		const look = () => ({
			numeral: veil()?.querySelector('.numeral')?.textContent?.trim(),
			title: veil()?.querySelector('.card-title')?.textContent?.trim(),
			caption: veil()?.querySelector('.card-caption')?.textContent?.trim() ?? null
		});
		await namesEpisode(1, 'from the start');
		expect(video.currentTime).toBe(0);
		await until(() => look().numeral === episodeNumeral(1), 'the veil naming 1');
		await settle();
		// Loading 1, from its start: nothing to resume at.
		expect(look()).toEqual({
			numeral: episodeNumeral(1),
			title: 'Episode 1',
			caption: m.playstart_starting({ n: '1' })
		});
	});

	const card = (n: number) =>
		target.querySelector<HTMLButtonElement>(`li[data-ep-num="${n}"] button.ep-card`);
	/** Plays asked, and navigations, so far: a press that seeks asks none. */
	const asks = () => FakeEventSource.instances.length + vi.mocked(goto).mock.calls.length;

	it("with the switch on, a press on the other episode's card the file holds seeks to where it begins, and on the one playing does nothing", async () => {
		freshSteps('named-cards');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		await until(() => card(1) !== null && card(2) !== null, 'the cards of 1 and 2');
		await namesEpisode(1, 'at the start');
		const before = asks();
		// Before the split, 2's card seeks to where 2 begins.
		card(2)!.click();
		expect(video.currentTime).toBe(SPLIT);
		video.dispatchEvent(new Event('seeking'));
		await namesEpisode(2, 'after the seek to 2');
		// Past it, 2's card is the one playing: nothing.
		moveTo(video, SPLIT + 30, 'timeupdate');
		card(2)!.click();
		expect(video.currentTime).toBe(SPLIT + 30);
		// And 1's card seeks back to the file's start.
		card(1)!.click();
		expect(video.currentTime).toBe(0);
		video.dispatchEvent(new Event('seeking'));
		await namesEpisode(1, 'after the seek to 1');
		// 1's card, playing: nothing.
		moveTo(video, 60, 'timeupdate');
		card(1)!.click();
		expect(video.currentTime).toBe(60);
		await settle();
		expect(asks()).toBe(before);
	});

	it("with the switch on, Previous past the split goes back to the file's own episode, within the stream", async () => {
		freshSteps('named-previous');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		const previous = () =>
			target.querySelector<HTMLButtonElement>(
				`button[aria-label="${m.play_episode_nav_previous_aria_label()}"]`
			);
		await until(() => previous() !== null, 'Previous');
		// In 1, the show's first, there is nothing before it.
		expect(previous()!.disabled).toBe(true);
		moveTo(video, SPLIT + 30, 'timeupdate');
		await namesEpisode(2, 'past the split');
		await until(() => previous()!.disabled === false, 'Previous open past the split');
		expect(previous()!.textContent).toContain(m.play_episode_nav_prev_label({ episode: '1' }));
		const before = asks();
		previous()!.click();
		expect(video.currentTime).toBe(0);
		video.dispatchEvent(new Event('seeking'));
		await namesEpisode(1, 'back at the start');
		await until(() => previous()!.disabled === true, 'Previous closed in 1');
		await settle();
		expect(asks()).toBe(before);
	});

	it("with the switch on, a press on the file's one card, marked playing past the split, does nothing", async () => {
		freshSteps('named-one-card');
		const { video } = await openEpisodeOne(2, { split: SPLIT, oneCard: true });
		await until(() => card(1)?.hasAttribute('data-joined') === true, "the file's one card");
		expect(card(2)).toBeNull();
		moveTo(video, SPLIT + 30, 'timeupdate');
		await until(() => named().bar === naming(2).bar, 'named 2');
		expect(card(1)!.classList.contains('ep-card-current')).toBe(true);
		const before = asks();
		card(1)!.click();
		await settle();
		expect(video.currentTime).toBe(SPLIT + 30);
		expect(asks()).toBe(before);
	});

	it('with the switch on, while a stream is on its way to a place in 2, a press within the file and Previous do nothing', async () => {
		freshSteps('named-press-starting');
		savePosition(KITSU_ID, 1, SPLIT + 300, LENGTH, undefined, null, { last: 2, split: SPLIT });
		const { video } = await openEpisodeOne(2, { split: SPLIT, started: false });
		await namesEpisode(2, 'on its way');
		const previous = target.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.play_episode_nav_previous_aria_label()}"]`
		)!;
		// Its seek would be held, or overridden by the resume's.
		expect(previous.disabled).toBe(true);
		const at = video.currentTime;
		const before = asks();
		card(1)!.click();
		await settle();
		expect(video.currentTime).toBe(at);
		expect(asks()).toBe(before);
	});

	/** The episode handed to the external player at `seconds` into the
	 *  file, as an mp4 is: unloaded, its element reading zero. Answers
	 *  the element's playhead from then on. */
	async function handOffAt(video: HTMLVideoElement, seconds: number) {
		let at = 0;
		Object.defineProperty(video, 'currentTime', {
			configurable: true,
			get: () => at,
			set: (t: number) => (at = t)
		});
		video.load = vi.fn(() => {
			at = 0;
		});
		video.pause = vi.fn();
		video.play = vi.fn(async () => {});
		moveTo(video, seconds, 'timeupdate');
		await handToExternal();
		await until(() => video.getAttribute('src') === null, 'the stream let go of');
		return () => at;
	}
	/** Hands the episode to the external player from the player's menu. */
	async function handToExternal() {
		server.use(
			http.post(`${API_BASE}/api/play/external`, () => new HttpResponse(null, { status: 202 }))
		);
		// A menu an earlier handoff closed is gone first.
		await until(() => target.querySelector('#np-more-menu') === null, 'the menu closed');
		target
			.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_more_aria_label()}"]`)!
			.click();
		const item = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')).find((b) =>
				(b.textContent ?? '').includes(externalOpenLabel('mpv'))
			);
		await until(() => item() !== undefined, 'the external player menu item');
		item()!.click();
	}
	/** The stream let go of attaches again, and its metadata comes in. */
	async function attachedAgain(video: HTMLVideoElement) {
		await until(() => video.getAttribute('src') !== null, 'the stream attached again');
		video.dispatchEvent(new Event('loadedmetadata'));
		video.dispatchEvent(new Event('durationchange'));
		await settle();
	}
	const previousButton = () =>
		target.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.play_episode_nav_previous_aria_label()}"]`
		);
	/** A shortcut key as the page sees it, from the page's body. */
	const pressKey = (key: string) =>
		document.body.dispatchEvent(
			new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
		);

	it('with the switch on, a press on the other episode the file holds, while it is handed to another player, comes back to the stream where that episode begins', async () => {
		freshSteps('named-press-away');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		const time = await handOffAt(video, 100);
		await namesEpisode(1, 'let go of before the split');
		const before = asks();
		card(2)!.click();
		await attachedAgain(video);
		expect(time()).toBe(SPLIT);
		await namesEpisode(2, 'back where 2 begins');
		expect(asks()).toBe(before);
	});

	it("with the switch on, 1's card past the split, while the file is handed to another player, comes back to the file's start, not where it was let go of", async () => {
		freshSteps('named-press-away-back');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		const time = await handOffAt(video, SPLIT + 30);
		await namesEpisode(2, 'let go of past the split');
		const before = asks();
		card(1)!.click();
		await attachedAgain(video);
		expect(time()).toBe(0);
		await namesEpisode(1, "back at the file's start");
		expect(asks()).toBe(before);
	});

	it("with the switch on, 1's card past the split, while a stream served as HLS is handed to another player, loads it again from the file's start and plays it", async () => {
		freshSteps('named-press-away-hls');
		const { video } = await openEpisodeOne(2, { split: SPLIT, kind: 'hls' });
		await until(() => hlsInstances().length > 0, 'the hls engine');
		const engine = hlsInstances().at(-1)!;
		engine.emit('hlsManifestParsed', { levels: [{ height: 720, width: 1280, bitrate: 2e6 }] });
		video.play = vi.fn(async () => {});
		moveTo(video, SPLIT + 30, 'timeupdate');
		await namesEpisode(2, 'past the split');
		await handToExternal();
		await until(() => engine.stopLoadCalls > 0, 'the engine stopped');
		const loads = engine.startLoadCalls;
		const before = asks();
		card(1)!.click();
		expect(engine.startLoadCalls).toBeGreaterThan(loads);
		// Told to load from the file's start, not from where it stopped.
		expect(engine.startLoadAt.at(-1)).toBe(0);
		expect(video.currentTime).toBe(0);
		expect(video.play).toHaveBeenCalled();
		video.dispatchEvent(new Event('seeking'));
		await namesEpisode(1, "back at the file's start");
		await settle();
		expect(asks()).toBe(before);
	});

	const MANIFEST_CASES = {
		after: 'the manifest parsed after the viewer comes back',
		held: 'the manifest parsed while the episode is handed off',
		again: 'handed off again before the manifest is in, then played'
	} as const;
	for (const [key, what] of Object.entries(MANIFEST_CASES)) {
		it(`with the switch on, a press within the file brings an HLS stream handed off before its manifest was in back at that point: ${what}`, async () => {
			freshSteps(`named-press-away-manifest-${key}`);
			const { video } = await openEpisodeOne(2, { split: SPLIT, kind: 'hls' });
			await until(() => hlsInstances().length > 0, 'the hls engine');
			const engine = hlsInstances().at(-1)!;
			video.play = vi.fn(async () => {});
			await namesEpisode(1, 'at the start');
			await handToExternal();
			await until(() => engine.stopLoadCalls > 0, 'the engine stopped');
			const levels = { levels: [{ height: 720, width: 1280, bitrate: 2e6 }] };
			// Held for the viewer: the engine starts when they come back.
			if (key === 'held') engine.emit('hlsManifestParsed', levels);
			const sources = engine.loadSourceCalls;
			const before = asks();
			card(2)!.click();
			if (key !== 'held') {
				// The manifest the handoff cut off is asked for again.
				expect(engine.loadSourceCalls).toBe(sources + 1);
			}
			if (key === 'again') {
				// Handed off again before it is in, the viewer then comes
				// back by playing: the element still stands where 2 begins.
				const stops = engine.stopLoadCalls;
				await handToExternal();
				await until(() => engine.stopLoadCalls > stops, 'the engine stopped again');
				video.dispatchEvent(new Event('play'));
			}
			// The engine starts once the manifest is in.
			if (key !== 'held') engine.emit('hlsManifestParsed', levels);
			await settle();
			expect(engine.startLoadAt).toEqual([SPLIT]);
			expect(video.currentTime).toBe(SPLIT);
			expect(asks()).toBe(before);
		});
	}

	it('with the switch on, a stream served as HLS handed to another player before its resume seek went out takes no move within the file, and resumes where it was kept', async () => {
		freshSteps('named-press-away-early');
		savePosition(KITSU_ID, 1, SPLIT + 300, LENGTH, undefined, null, { last: 2, split: SPLIT });
		const { video } = await openEpisodeOne(2, {
			split: SPLIT,
			kind: 'hls',
			metadata: false,
			started: false
		});
		await until(() => hlsInstances().length > 0, 'the hls engine');
		const engine = hlsInstances().at(-1)!;
		let at = 0;
		const seeks: number[] = [];
		Object.defineProperty(video, 'currentTime', {
			configurable: true,
			get: () => at,
			set: (t: number) => {
				at = t;
				seeks.push(t);
			}
		});
		video.play = vi.fn(async () => {});
		await namesEpisode(2, 'on its way past the split');
		await handToExternal();
		await until(() => engine.stopLoadCalls > 0, 'the engine stopped');
		await settle();
		// The resume seek is still to come, and would override a move.
		expect(previousButton()!.disabled).toBe(true);
		const loads = engine.startLoadCalls;
		const before = asks();
		card(1)!.click();
		previousButton()!.click();
		pressKey('p');
		await settle();
		expect(seeks).toEqual([]);
		expect(video.play).not.toHaveBeenCalled();
		expect(engine.startLoadCalls).toBe(loads);
		expect(asks()).toBe(before);
		// The metadata comes in: the stream goes on to where it was kept.
		engine.emit('hlsManifestParsed', { levels: [{ height: 720, width: 1280, bitrate: 2e6 }] });
		video.dispatchEvent(new Event('loadedmetadata'));
		video.dispatchEvent(new Event('durationchange'));
		await until(() => at === SPLIT + 300, 'the resume seek');
		await namesEpisode(2, 'where it was kept');
	});

	it('with the switch on, a press within the file seeks and plays a stream that attached while the episode was handed to another player', async () => {
		freshSteps('named-press-away-attached');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		const time = await handOffAt(video, SPLIT + 30);
		// Another session of the same episode attaches meanwhile, as a
		// navigation to it does, and is not started.
		setUrl(`/play/${KITSU_ID}`, {
			session: 'session-2',
			episode: '1',
			kind: 'mp4',
			covers: '2',
			split: String(SPLIT)
		});
		await until(
			() => (video.getAttribute('src') ?? '').includes('session-2'),
			'the other session attached'
		);
		video.dispatchEvent(new Event('loadedmetadata'));
		video.dispatchEvent(new Event('durationchange'));
		await until(() => time() === SPLIT + 30, 'its resume seek');
		video.dispatchEvent(new Event('seeked'));
		// Read from this stream now: the attach ended the wait for the one
		// let go of, and with it that one's playhead.
		video.dispatchEvent(new Event('timeupdate'));
		await namesEpisode(2, 'past the split');
		await until(() => previousButton()?.disabled === false, 'Previous open');
		const before = asks();
		card(1)!.click();
		await settle();
		expect(time()).toBe(0);
		expect(video.play).toHaveBeenCalled();
		video.dispatchEvent(new Event('seeking'));
		await namesEpisode(1, "at the file's start");
		expect(asks()).toBe(before);
	});

	it('with the switch on, in a file holding 5 and 6, Previous past the split is closed while the stream is on its way, and names 5, not 4', async () => {
		freshSteps('named-previous-starting');
		savePosition(KITSU_ID, 5, SPLIT + 300, LENGTH, undefined, null, { last: 6, split: SPLIT });
		const { video } = await openEpisodeOne(6, { split: SPLIT, episode: 5, started: false });
		await namesEpisode(6, 'on its way');
		await until(() => previousButton() !== null, 'Previous');
		expect(previousButton()!.textContent).toContain(
			m.play_episode_nav_prev_label({ episode: '5' })
		);
		expect(previousButton()!.disabled).toBe(true);
		const at = video.currentTime;
		const before = asks();
		pressKey('p');
		await settle();
		expect(video.currentTime).toBe(at);
		expect(asks()).toBe(before);
	});

	it('with the switch on, in a file holding 5 and 6, Previous past the split while it is handed to another player comes back to the start of 5, not a play of 4', async () => {
		freshSteps('named-previous-away');
		const { video } = await openEpisodeOne(6, { split: SPLIT, episode: 5 });
		const time = await handOffAt(video, SPLIT + 30);
		await namesEpisode(6, 'let go of past the split');
		await until(() => previousButton()?.disabled === false, 'Previous open');
		expect(previousButton()!.textContent).toContain(
			m.play_episode_nav_prev_label({ episode: '5' })
		);
		const before = asks();
		previousButton()!.click();
		await attachedAgain(video);
		expect(time()).toBe(0);
		await namesEpisode(5, "back at the file's start");
		expect(asks()).toBe(before);
	});

	it("with the switch on, Previous's key does nothing while a switch to another episode is on its way, as its button", async () => {
		freshSteps('named-previous-busy');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		await until(() => card(3) !== null, 'the card of 3');
		moveTo(video, SPLIT + 30, 'timeupdate');
		await namesEpisode(2, 'past the split');
		card(3)!.click();
		await until(() => playsOf(3).length > 0, 'episode 3 asked for');
		await until(() => previousButton()?.disabled === true, 'Previous closed under the switch');
		pressKey('p');
		await settle();
		expect(video.currentTime).toBe(SPLIT + 30);
	});

	const nextButton = () =>
		target.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
		);

	it('with the switch on, Next before the split goes on to where 2 begins, within the stream, and past it plays 3', async () => {
		freshSteps('named-next');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		await namesEpisode(1, 'at the start');
		await until(() => nextButton()?.disabled === false, 'Next open');
		expect(nextButton()!.textContent).toContain(m.play_episode_nav_next_label({ episode: '2' }));
		const before = asks();
		nextButton()!.click();
		expect(video.currentTime).toBe(SPLIT);
		video.dispatchEvent(new Event('seeking'));
		await namesEpisode(2, 'where 2 begins');
		await settle();
		expect(asks()).toBe(before);
		// Past the split, Next steps past the file.
		await until(
			() =>
				(nextButton()?.textContent ?? '').includes(m.play_episode_nav_next_label({ episode: '3' })),
			'Next naming 3'
		);
		nextButton()!.click();
		await until(() => playsOf(3).length > 0, 'episode 3 asked for');
	});

	it('with the switch on, Next before the split is closed while the stream is on its way to its resume point, and its key does nothing', async () => {
		freshSteps('named-next-starting');
		savePosition(KITSU_ID, 1, 300, LENGTH);
		const { video } = await openEpisodeOne(2, { split: SPLIT, started: false });
		await namesEpisode(1, 'on its way to 5:00');
		await until(() => nextButton() !== null, 'Next');
		expect(nextButton()!.textContent).toContain(m.play_episode_nav_next_label({ episode: '2' }));
		expect(nextButton()!.disabled).toBe(true);
		const at = video.currentTime;
		const before = asks();
		pressKey('n');
		await settle();
		expect(video.currentTime).toBe(at);
		expect(asks()).toBe(before);
	});

	it('with the switch on, Next before the split while the file is handed to another player comes back to the stream where 2 begins', async () => {
		freshSteps('named-next-away');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		const time = await handOffAt(video, 100);
		await namesEpisode(1, 'let go of before the split');
		await until(() => nextButton()?.disabled === false, 'Next open');
		expect(nextButton()!.textContent).toContain(m.play_episode_nav_next_label({ episode: '2' }));
		const before = asks();
		nextButton()!.click();
		await attachedAgain(video);
		expect(time()).toBe(SPLIT);
		await namesEpisode(2, 'back where 2 begins');
		expect(asks()).toBe(before);
	});

	/** A steps route whose first answer says to ask again soon (it read
	 *  something that lapses), and whose answer to that is held until
	 *  `answer()`: once the first lapses, a step waits for the new one. */
	function lapsingSteps() {
		let answer: () => void = () => {};
		const held = new Promise<void>((resolve) => {
			answer = resolve;
		});
		let asks = 0;
		const steps = (asked: StepsAsk[]) =>
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				asked.push(...body.asks);
				const first = asks++ === 0;
				if (!first) await held;
				return HttpResponse.json<{ steps: Steps[] }>({
					steps: body.asks.map((a) => ({
						...joinedStep(a, true),
						...(first ? { recheck_in: 0.2 } : {})
					}))
				});
			});
		return { steps, answer: () => answer(), asks: () => asks };
	}

	it("with the switch on, a Previous that waits for the steps' answer before the split still steps back once playback passes into the later episode by itself", async () => {
		freshSteps('named-previous-waits-crossing');
		// A file of 3 that holds 4 too: Previous before the split steps to 2.
		const { steps, answer, asks } = lapsingSteps();
		const { video } = await openEpisodeOne(4, { episode: 3, split: SPLIT, steps });
		moveTo(video, SPLIT - 5, 'timeupdate');
		await namesEpisode(3, 'just before the split');
		await until(() => asks() > 1, 'the lapsed answer asked for again');
		await until(() => previousButton()?.disabled === false, 'Previous open');
		previousButton()!.click();
		// Playback goes on past where 4 begins; the viewer did nothing more.
		moveTo(video, SPLIT + 5, 'timeupdate');
		await namesEpisode(4, 'past the split');
		answer();
		await until(
			() => playsOf(2).some((p) => new URL(p.url).searchParams.get('prefetch') === null),
			'episode 2 asked for'
		);
	});

	it("with the switch on, the page's own skip of an ending that runs into the split passes over no Previous that waits for the steps' answer", async () => {
		freshSteps('named-previous-waits-auto-skip');
		// A file of 3 that holds 4 too; 3's ending, skipped by itself, runs
		// to 10 s past where 4 begins.
		const { steps, answer, asks } = lapsingSteps();
		const { video } = await openEpisodeOne(4, {
			episode: 3,
			split: SPLIT,
			steps,
			skips: [{ skip_type: 'ed', start_time: SPLIT - 30, end_time: SPLIT + 10 }],
			autoSkipEd: true
		});
		moveTo(video, SPLIT - 60, 'timeupdate');
		await namesEpisode(3, 'before the ending');
		await until(() => asks() > 1, 'the lapsed answer asked for again');
		await until(() => previousButton()?.disabled === false, 'Previous open');
		previousButton()!.click();
		// Playback reaches the ending, which the page skips, past the split.
		moveTo(video, SPLIT - 20, 'timeupdate');
		await until(() => video.currentTime > SPLIT, 'the ending skipped');
		video.dispatchEvent(new Event('seeking'));
		await namesEpisode(4, 'past the split');
		answer();
		await until(
			() => playsOf(2).some((p) => new URL(p.url).searchParams.get('prefetch') === null),
			'episode 2 asked for'
		);
	});

	it("with the switch on, a skip's seek the element never reported is not taken for the viewer's seek on the stream attached next", async () => {
		freshSteps('named-stale-own-seek');
		const { steps, answer, asks } = lapsingSteps();
		const { video } = await openEpisodeOne(2, {
			split: SPLIT,
			steps,
			skips: [{ skip_type: 'ed', start_time: 100, end_time: 200 }],
			autoSkipEd: true
		});
		// The page skips the interval; the element reports no seek (as one
		// let go of before its seek ran does not).
		moveTo(video, 150, 'timeupdate');
		await until(() => video.currentTime > 200, "the skip's seek");
		// Another session of the file attaches.
		setUrl(`/play/${KITSU_ID}`, {
			session: 'session-2',
			episode: '1',
			kind: 'mp4',
			covers: '2',
			split: String(SPLIT)
		});
		await until(
			() => (video.getAttribute('src') ?? '').includes('session-2'),
			'the other session attached'
		);
		video.dispatchEvent(new Event('loadedmetadata'));
		video.dispatchEvent(new Event('durationchange'));
		video.dispatchEvent(new Event('seeked'));
		moveTo(video, SPLIT + 60, 'timeupdate');
		await namesEpisode(2, 'past the split');
		await until(() => asks() > 1, 'the lapsed answer asked for again');
		await until(
			() =>
				(nextButton()?.textContent ?? '').includes(
					m.play_episode_nav_next_label({ episode: '3' })
				) && nextButton()?.disabled === false,
			'Next naming 3, open'
		);
		nextButton()!.click();
		// The viewer seeks into 1, near where the skip's seek went.
		moveTo(video, 200.3, 'seeking');
		answer();
		await settle();
		await settle();
		const stepped = playsOf(3).filter((p) => new URL(p.url).searchParams.get('prefetch') === null);
		expect(stepped).toEqual([]);
	});

	it("with the switch on, the viewer's seek back into 1 while the stream is on its way to a place in 2 passes over a Next that waits for the steps' answer", async () => {
		freshSteps('named-seek-while-starting');
		savePosition(KITSU_ID, 1, SPLIT + 60, LENGTH, undefined, null, { last: 2, split: SPLIT });
		const { steps, answer, asks } = lapsingSteps();
		// Its metadata in, the stream's seek to its resume point is out and
		// has not landed (no `seeked`).
		const { video } = await openEpisodeOne(2, { split: SPLIT, steps });
		await namesEpisode(2, 'on its way to 1:00 into 2');
		await until(() => asks() > 1, 'the lapsed answer asked for again');
		await until(
			() =>
				(nextButton()?.textContent ?? '').includes(
					m.play_episode_nav_next_label({ episode: '3' })
				) && nextButton()?.disabled === false,
			'Next naming 3, open'
		);
		nextButton()!.click();
		// Before the stream's own seek lands, the viewer seeks into 1.
		moveTo(video, 100, 'seeking');
		answer();
		await settle();
		await settle();
		const stepped = playsOf(3).filter((p) => new URL(p.url).searchParams.get('prefetch') === null);
		expect(stepped).toEqual([]);
	});

	/** What waits for the steps' answer: Next pressed past the split, or
	 *  auto-play at the file's end. */
	type Waits = 'Next' | 'auto-play';
	const MOVES_OVER_A_WAITING_STEP: Record<
		string,
		{ waits: Waits; away: boolean; press: (video: HTMLVideoElement) => void }
	> = {
		'a press on the card of 1': { waits: 'Next', away: false, press: () => card(1)!.click() },
		'Previous, back to the file start': {
			waits: 'Next',
			away: false,
			press: () => previousButton()!.click()
		},
		"Previous's key": { waits: 'Next', away: false, press: () => pressKey('p') },
		'a press on the card of 1, handed to another player': {
			waits: 'Next',
			away: true,
			press: () => card(1)!.click()
		},
		'a press on the card of 1, auto-play waiting at the end': {
			waits: 'auto-play',
			away: false,
			press: () => card(1)!.click()
		},
		// No step, but the episode named is another: what waited was
		// decided for the one named before.
		'a seek back into 1': {
			waits: 'Next',
			away: false,
			press: (video) => moveTo(video, 100, 'seeking')
		}
	};
	for (const [move, { waits, away, press }] of Object.entries(MOVES_OVER_A_WAITING_STEP)) {
		it(`with the switch on, ${move} within the file passes over ${waits} waiting for the steps' answer`, async () => {
			freshSteps(`named-move-over-step-${move}`);
			// Once the answer lapses, Next, still open from the answer drawn,
			// waits for the new one, as auto-play does.
			const { steps, answer, asks } = lapsingSteps();
			const { video } = await openEpisodeOne(2, { split: SPLIT, steps });
			const at = away ? await handOffAt(video, SPLIT + 60) : null;
			if (!away) moveTo(video, waits === 'auto-play' ? LENGTH : SPLIT + 60, 'timeupdate');
			await namesEpisode(2, 'past the split');
			await until(() => asks() > 1, 'the lapsed answer asked for again');
			await until(
				() =>
					(nextButton()?.textContent ?? '').includes(
						m.play_episode_nav_next_label({ episode: '3' })
					) && nextButton()?.disabled === false,
				'Next naming 3, open'
			);
			if (waits === 'Next') nextButton()!.click();
			else video.dispatchEvent(new Event('ended'));
			// The viewer then moves within the file, back into 1. A seek the
			// element makes reports itself, as Chromium's does (jsdom's sends
			// nothing), which on its own takes the element out of its ended
			// state: auto-play then declines whatever the move started.
			press(video);
			if (!away) video.dispatchEvent(new Event('seeking'));
			if (at) {
				await attachedAgain(video);
				expect(at()).toBe(0);
			} else {
				expect(video.currentTime).toBeLessThan(SPLIT);
			}
			answer();
			await settle();
			await settle();
			// The later move stands: what waited takes the viewer nowhere.
			// (A warm of 3 asked ahead is no step.)
			const stepped = playsOf(3).filter(
				(p) => new URL(p.url).searchParams.get('prefetch') === null
			);
			expect(stepped).toEqual([]);
		});
	}

	it('with the switch off, Next plays the next episode', async () => {
		freshSteps('named-next-off');
		await openEpisodeOne(null);
		await until(() => nextButton()?.disabled === false, 'Next open');
		expect(nextButton()!.textContent).toContain(m.play_episode_nav_next_label({ episode: '2' }));
		nextButton()!.click();
		await until(() => playsOf(2).length > 0, 'episode 2 asked for');
	});

	it('with the switch on, a press on a card the file does not hold plays that episode', async () => {
		freshSteps('named-cards-other');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		await until(() => card(3) !== null, 'the card of 3');
		moveTo(video, SPLIT + 30, 'timeupdate');
		card(3)!.click();
		await until(() => playsOf(3).length > 0, 'episode 3 asked for');
	});

	it("with the switch off, a press on the next episode's card plays it, and on the one playing does nothing", async () => {
		freshSteps('named-cards-off');
		const { video } = await openEpisodeOne(null);
		await until(() => card(1) !== null && card(2) !== null, 'the cards of 1 and 2');
		moveTo(video, SPLIT + 30, 'timeupdate');
		const before = asks();
		card(1)!.click();
		await settle();
		expect(video.currentTime).toBe(SPLIT + 30);
		expect(asks()).toBe(before);
		card(2)!.click();
		await until(() => playsOf(2).length > 0, 'episode 2 asked for');
	});

	it("with the switch on, a step to another joined file never reads the last stream's playhead in the new file", async () => {
		freshSteps('named-step-strip');
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		await until(() => card(1) !== null, 'the strip');
		moveTo(video, SPLIT + 560, 'timeupdate');
		await namesEpisode(2, 'past the split');
		const followed = vi.spyOn(StripPager.prototype, 'episodeChanged');
		onTestFinished(() => followed.mockRestore());
		// The player moves to 5, in a file of 5 and 6 where 6 begins at
		// the same point, as a step's navigation does: the address names
		// the new session before its stream is on the element.
		setUrl(`/play/${KITSU_ID}`, {
			session: 'session-5',
			episode: '5',
			kind: 'mp4',
			covers: '6',
			split: String(SPLIT)
		});
		await namesEpisode(5, 'the new file at its start');
		await settle();
		// The strip followed 5 alone: 2000 s into the file of 5 and 6
		// would have been 6, on the strip's next page.
		expect(followed.mock.calls.map(([ep]) => ep)).not.toContain(6);
		expect(followed.mock.calls.map(([ep]) => ep)).toContain(5);
	});

	it('with the switch on, a file whose split is not known is named for its own episode throughout', async () => {
		freshSteps('named-unknown');
		const { video } = await openEpisodeOne(2);
		await namesEpisode(1, 'at the start');
		moveTo(video, SPLIT + 600, 'timeupdate');
		await settle();
		expect(named()).toEqual(naming(1));
	});

	it('with the switch off, the file played is named for its own episode throughout', async () => {
		freshSteps('named-off');
		// With the switch off a play says nothing of what its file holds.
		const { video } = await openEpisodeOne(null);
		await namesEpisode(1, 'at the start');
		moveTo(video, SPLIT + 600, 'timeupdate');
		await settle();
		expect(named()).toEqual(naming(1));
	});

	it('with the switch on, handed to another player past the split, stays named 2 where it was let go of', async () => {
		freshSteps('named-handoff');
		server.use(
			http.post(`${API_BASE}/api/play/external`, () => new HttpResponse(null, { status: 202 }))
		);
		const { video } = await openEpisodeOne(2, { split: SPLIT });
		let at = 0;
		Object.defineProperty(video, 'currentTime', {
			configurable: true,
			get: () => at,
			set: (t: number) => (at = t)
		});
		video.load = vi.fn(() => {
			at = 0;
		});
		video.pause = vi.fn();
		video.play = vi.fn(async () => {});
		moveTo(video, SPLIT + 30, 'timeupdate');
		await namesEpisode(2, 'past the split');
		target
			.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_more_aria_label()}"]`)!
			.click();
		const item = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')).find((b) =>
				(b.textContent ?? '').includes(externalOpenLabel('mpv'))
			);
		await until(() => item() !== undefined, 'the external player menu item');
		item()!.click();
		await until(() => at === 0, 'the stream let go of');
		// The unloaded element reads zero; the spot is where it was let go.
		video.dispatchEvent(new Event('timeupdate'));
		await settle();
		expect(named()).toEqual(naming(2));
	});

	it("with the switch on, the file's end forgets the place in 2 though the show's detail never came", async () => {
		savePosition(KITSU_ID, 2, 300, SPLIT);
		const { video } = await openEpisodeOne(2, { detail: false });
		await playToEnd(video);
		await until(() => readPosition(KITSU_ID, 2) === null, 'the place in 2 forgotten');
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

	it('with the switch on, a play served the uncensored copy goes on to episode 2', async () => {
		// The uncensored copy lists 1 and 2 apart; the numbered copy's
		// file of 1 holds 2, and every source notes nothing at its 2. The
		// session says the uncensored copy served, whatever was chosen,
		// and the player's question names that copy.
		const { video, finished, asked } = await openEpisodeOne(null, { on: true, copy: 'uncensored' });
		expect(asked.find((a) => a.playing === 1)).toMatchObject({
			kitsu_id: KITSU_ID,
			version: 'uncensored'
		});
		// Kept as the copy this show was last served in, for Continue.
		expect(servedCopy(KITSU_ID, 'sub')).toBe('uncensored');
		await playToEnd(video);
		await until(() => playsOf(2).length > 0, 'episode 2 asked for');
		await new Promise((r) => setTimeout(r, 50));
		expect(playsOf(3)).toEqual([]);
		expect(finished).toEqual([]);
		// The steps of 2, asked as the switch to it began, name the copy
		// too, so the player opening 2 finds them.
		await until(() => asked.some((a) => a.playing === 2), 'the steps of 2 asked');
		for (const ask of asked.filter((a) => a.playing === 2)) {
			expect(ask.version).toBe('uncensored');
		}
	});

	it('with the switch on, the uncensored copy chosen but the numbered file served goes past the file', async () => {
		// The uncensored copy had nothing, and the play fell to the
		// numbered copy's file of 1 and 2: its session names no copy. Its
		// question is the first case's, whose kept answer is dropped, as
		// a backend saying the sources changed drops it, so this one asks.
		factsSeen('fell-before');
		factsSeen('fell');
		rememberChoice(KITSU_ID, 'uncensored');
		const { video, asked } = await openEpisodeOne(2);
		expect(asked.find((a) => a.playing === 1)).not.toHaveProperty('version');
		expect(servedCopy(KITSU_ID, 'sub')).toBeNull();
		await playToEnd(video);
		await until(() => playsOf(3).length > 0, 'episode 3 asked for');
		expect(playsOf(2)).toEqual([]);
		// The play of 3 is asked with the copy chosen, and the player
		// opening it carries that choice, whatever copy serves it.
		const three = playsOf(3).find((s) => !s.url.includes('prefetch=1')) ?? playsOf(3)[0];
		expect(new URL(three.url).searchParams.get('version')).toBe('uncensored');
		vi.mocked(goto).mockClear();
		three.dispatch(
			'done',
			wire<CreateSessionResponse>(
				sessionAnswer({
					session_id: 's-3',
					media_url: `${API_BASE}/s/s-3/file.mp4`,
					media_kind: 'mp4',
					episode: '3'
				})
			)
		);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to 3');
		const query = new URLSearchParams(String(vi.mocked(goto).mock.calls.at(-1)?.[0]).split('?')[1]);
		expect(query.get('episode')).toBe('3');
		expect(query.get('chose')).toBe('uncensored');
		expect(query.get('copy')).toBeNull();
	});

	it('with the switch on, a play opened again after another copy was chosen keeps the choice it was asked with', async () => {
		// The play was asked with the uncensored copy chosen and served
		// it; the standard copy was chosen since, and going back opens the
		// play's address again. What it keeps stands only while the
		// uncensored copy is chosen.
		rememberChoice(KITSU_ID, 'standard');
		await openEpisodeOne(null, { on: true, copy: 'uncensored', chose: 'uncensored' });
		expect(servedCopy(KITSU_ID, 'sub', undefined, SOURCES_ON)).toBeUndefined();
		rememberChoice(KITSU_ID, 'uncensored');
		expect(servedCopy(KITSU_ID, 'sub', undefined, SOURCES_ON)).toBe('uncensored');
		factsSeen('again-before');
		factsSeen('again');
	});

	it('with the switch off, a play keeps no copy it was served in, and its question names the copy chosen', async () => {
		// The released player is served a show's other copy when none was
		// chosen, and its question names the choice, as the pages' warms
		// do, so a warmed answer is found.
		const { asked } = await openEpisodeOne(null, { copy: 'uncensored' });
		expect(servedCopy(KITSU_ID, 'sub', undefined, SOURCES_ON)).toBeUndefined();
		expect(asked.find((a) => a.playing === 1)).not.toHaveProperty('version');
		// The next case asks the same question; the answer kept here is
		// dropped, as a backend saying the sources changed drops it.
		factsSeen('kept-before');
		factsSeen('kept');
	});

	it('with the switch off, a play served another copy names the copy chosen', async () => {
		rememberChoice(KITSU_ID, 'standard');
		const { asked } = await openEpisodeOne(null, { copy: 'uncensored' });
		expect(asked.find((a) => a.playing === 1)).toMatchObject({ version: 'standard' });
		factsSeen('chosen-before');
		factsSeen('chosen');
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

	/** The file the play served: another source's file of 1 and 2, its
	 *  2 beginning at 25:00; a file of the asked-for 1 alone, for which
	 *  the backend played 2 instead; or the released play. */
	type Served = 'joined' | 'alone' | 'off';

	const SERVED: Record<Served, Partial<CreateSessionResponse>> = {
		joined: { episode: '1', covers_to: 2, covers_split: 1500 },
		alone: { episode: '2', covers_to: 2 },
		off: {}
	};

	/** Home with one row, at episode 2, left 5 minutes into it, with the
	 *  switch on (a file `served` as named) or off; clicks its card and
	 *  settles the play. The stream asked for, and the episodes marked. */
	async function continueFromTwo(
		served: Served,
		{ on = served !== 'off', kept = undefined as string | null | undefined } = {}
	): Promise<{ stream: URL; marked: string[] }> {
		savePosition(KITSU_ID, 2, 300, SPLIT);
		// The copy the show's last play was served in, as the player keeps it.
		if (kept !== undefined) {
			// Kept, and read, by a launch with the sources on.
			rememberServedCopy(KITSU_ID, 'sub', kept, undefined, SOURCES_ON);
			launchWithSources();
		}
		const asked: StepsAsk[] = [];
		const marked: string[] = [];
		server.use(
			...homeHandlers(
				{ history: [{ ep_no: '2', id: 'listing:gintama-1', title: SHOW, kitsu_id: KITSU_ID }] },
				[
					stepsRoute(on, asked),
					http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
						HttpResponse.json<KitsuAnimeRef>(kitsuRef(KITSU_ID, SHOW, EPISODES))
					),
					http.post(`${API_BASE}/api/play/mark-watched`, async ({ request }) => {
						marked.push(((await request.json()) as { episode: string }).episode);
						return new HttpResponse(null, { status: 204 });
					})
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
					...SERVED[served]
				})
			)
		);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		await until(() => marked.length > 0, 'the watch marked');
		expect(asked.some((a) => a.kitsu_id === KITSU_ID && a.mode === 'sub')).toBe(true);
		return { stream: new URL(stream.url), marked };
	}

	const opened = () => String(vi.mocked(goto).mock.calls.at(-1)?.[0] ?? '');

	it('with the switch on, opens a joined file served at the place in episode 2', async () => {
		const { stream, marked } = await continueFromTwo('joined');
		expect(stream.searchParams.get('episode')).toBe('1');
		expect(stream.searchParams.get('place')).toBe('2');
		// Kept as 5 minutes into 2 of the file Continue expected; the
		// player opens it where the served file's 2 begins, plus that.
		expect(readKept(KITSU_ID, 1)).toEqual({
			seconds: SPLIT + 300,
			holds: { last: 2, split: SPLIT }
		});
		// Kept under 2 too, for a play that fails or a file that does
		// not hold it; the file's end forgets it.
		expect(readPosition(KITSU_ID, 2)).toBe(300);
		const query = new URLSearchParams(opened().split('?')[1] ?? '');
		expect(query.get('episode')).toBe('1');
		expect(query.get('covers')).toBe('2');
		expect(query.get('split')).toBe('1500');
		expect(marked).toEqual(['1']);
	});

	it('with the switch on, goes past the joined file once it was played to its end', async () => {
		await continueFromTwo('joined');
		// The player reaching the end of the file forgets its point, and
		// the place kept in the 2 it holds (held by the player's case).
		clearPosition(KITSU_ID, 1);
		clearPosition(KITSU_ID, 2);
		unmount(app!);
		app = null;
		vi.mocked(goto).mockClear();
		FakeEventSource.instances.length = 0;
		app = mount(HomePage, { target });
		await until(() => resumeButton() !== null, 'the Continue card again');
		resumeButton()!.click();
		// A play of the file again would be its kept session, opened at
		// once with no stream.
		const stream = () => FakeEventSource.instances.find((s) => s.url.includes('/api/play/stream'));
		await until(
			() => stream() !== undefined || vi.mocked(goto).mock.calls.length > 0,
			'the next play'
		);
		const next = new URL(stream()?.url ?? opened(), 'http://x');
		expect(next.searchParams.get('episode')).toBe('3');
		expect(next.searchParams.get('place')).toBeNull();
	});

	it('with the switch on, plays episode 2 where it was left when the file served holds 1 alone', async () => {
		const { stream, marked } = await continueFromTwo('alone');
		expect(stream.searchParams.get('place')).toBe('2');
		const query = new URLSearchParams(opened().split('?')[1] ?? '');
		expect(query.get('episode')).toBe('2');
		// No copy was chosen when the play was asked.
		expect(query.get('chose')).toBe('');
		expect(query.get('split')).toBeNull();
		expect(readPosition(KITSU_ID, 2)).toBe(300);
		expect(marked).toEqual(['2']);
	});

	it('with the switch on and the uncensored copy chosen, goes back to episode 2 where it was left', async () => {
		// The numbered copy's file of 1 holds 2; the uncensored copy
		// lists them apart, and Continue plays that copy.
		rememberChoice(KITSU_ID, 'uncensored');
		const { stream, marked } = await continueFromTwo('off', { on: true });
		expect(stream.searchParams.get('episode')).toBe('2');
		expect(stream.searchParams.get('place')).toBeNull();
		expect(stream.searchParams.get('version')).toBe('uncensored');
		expect(readPosition(KITSU_ID, 2)).toBe(300);
		expect(readPosition(KITSU_ID, 1)).toBeNull();
		expect(marked).toEqual(['2']);
	});

	it('with the switch on and the uncensored copy last served, goes back to episode 2 where it was left', async () => {
		// Nothing was chosen; the last play fell to the uncensored copy.
		const { stream, marked } = await continueFromTwo('off', { on: true, kept: 'uncensored' });
		expect(stream.searchParams.get('episode')).toBe('2');
		expect(stream.searchParams.get('place')).toBeNull();
		expect(readPosition(KITSU_ID, 1)).toBeNull();
		expect(marked).toEqual(['2']);
	});

	it('with the switch on, the uncensored copy chosen and the numbered file last served, opens that file at the place in 2', async () => {
		rememberChoice(KITSU_ID, 'uncensored');
		const { stream } = await continueFromTwo('joined', { kept: null });
		expect(stream.searchParams.get('episode')).toBe('1');
		expect(stream.searchParams.get('place')).toBe('2');
	});

	it('with the switch off, goes back to episode 2 where it was left', async () => {
		const { stream, marked } = await continueFromTwo('off');
		expect(stream.searchParams.get('episode')).toBe('2');
		expect(stream.searchParams.get('place')).toBeNull();
		expect(readPosition(KITSU_ID, 2)).toBe(300);
		expect(readPosition(KITSU_ID, 1)).toBeNull();
		expect(opened()).not.toContain('covers');
		expect(marked).toEqual(['2']);
	});
});

describe("the show page's Play onto a place inside a file that holds two episodes", () => {
	/** The show page of the row at episode 2, left 5 minutes into it,
	 *  with the switch on; clicks Play, which the steps answer opens at
	 *  the file of 1, and settles the play with a file of 1 alone, for
	 *  which the backend played 2 instead. The stream asked for. */
	async function playFromTwo({
		copy = null as 'uncensored' | 'standard' | null,
		kept = undefined as string | null | undefined
	} = {}): Promise<URL> {
		// The cases before ask the steps of this row too; their kept
		// answers are dropped, as a backend saying the sources changed
		// drops them, so the page asks its own.
		factsSeen('show-page-before');
		factsSeen('show-page');
		savePosition(KITSU_ID, 2, 300, SPLIT);
		// The copy a play was served in, then the copy chosen after it.
		if (kept !== undefined) {
			// Kept, and read, by a launch with the sources on.
			rememberServedCopy(KITSU_ID, 'sub', kept, undefined, SOURCES_ON);
			launchWithSources();
		}
		if (copy) rememberChoice(KITSU_ID, copy);
		// The numbered copy opens the file of 1; another copy, which
		// lists 2 apart, goes back to 2. The copy last served counts,
		// unless a copy was chosen after it.
		const other =
			kept !== undefined && copy === null ? kept !== null : copy !== null && copy !== 'standard';
		const opens = other ? 2 : 1;
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
				HttpResponse.json<KitsuAnimeRef>({
					...kitsuRef(KITSU_ID, SHOW, EPISODES),
					status: 'finished'
				})
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
				HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes())
			),
			http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({
						available: true,
						episode_count: EPISODES,
						extra_episodes: [],
						episode_count_approximate: false
					})
				)
			),
			http.get(`${API_BASE}/api/history/by-kitsu/${KITSU_ID}`, () =>
				HttpResponse.json<HistoryRowByKitsu | null>({
					id: 'listing:gintama-1',
					ep_no: '2',
					title: SHOW
				})
			),
			http.get(`${API_BASE}/api/history/:id/number`, () =>
				HttpResponse.json<HistoryNumber | null>({ ep_no: '2' })
			),
			stepsRoute(true, []),
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 }))
		);
		app = mount(DetailPage, { target });
		const label = m.detail_play_button_resume({ episode: String(opens) });
		const play = () =>
			Array.from(target.querySelectorAll('button')).find((b) =>
				(b.textContent ?? '').includes(label)
			) ?? null;
		await until(() => play() !== null, `the Play button opening the file of ${opens}`);
		play()!.click();
		await until(
			() => playsOf(opens).some((s) => !s.url.includes('prefetch=1')),
			`the play of ${opens}`
		);
		const stream = playsOf(opens).find((s) => !s.url.includes('prefetch=1'))!;
		stream.dispatch(
			'done',
			wire<CreateSessionResponse>(
				sessionAnswer({
					session_id: 's-2',
					media_url: `${API_BASE}/s/s-2/file.mp4`,
					media_kind: 'mp4',
					episode: '2',
					...(other ? {} : { covers_to: 2 })
				})
			)
		);
		await until(() => vi.mocked(goto).mock.calls.length > 0, 'the navigation to the player');
		return new URL(stream.url);
	}

	it('asks the play with episode 2 beside it, and opens 2 where it was left when the file holds 1 alone', async () => {
		const stream = await playFromTwo();
		expect(stream.searchParams.get('place')).toBe('2');
		const query = new URLSearchParams(String(vi.mocked(goto).mock.calls.at(-1)?.[0]).split('?')[1]);
		expect(query.get('episode')).toBe('2');
		expect(readPosition(KITSU_ID, 2)).toBe(300);
	});

	it('with the standard copy chosen after the uncensored copy served, opens the file of 1 at the place in 2', async () => {
		const stream = await playFromTwo({ kept: 'uncensored', copy: 'standard' });
		expect(stream.searchParams.get('episode')).toBe('1');
		expect(stream.searchParams.get('place')).toBe('2');
	});

	it('with the uncensored copy last served, goes back to episode 2 where it was left', async () => {
		const stream = await playFromTwo({ kept: 'uncensored' });
		expect(stream.searchParams.get('episode')).toBe('2');
		expect(stream.searchParams.get('place')).toBeNull();
		expect(readPosition(KITSU_ID, 2)).toBe(300);
	});

	it('with the uncensored copy chosen, goes back to episode 2 where it was left', async () => {
		const stream = await playFromTwo({ copy: 'uncensored' });
		expect(stream.searchParams.get('episode')).toBe('2');
		expect(stream.searchParams.get('place')).toBeNull();
		expect(stream.searchParams.get('version')).toBe('uncensored');
		const query = new URLSearchParams(String(vi.mocked(goto).mock.calls.at(-1)?.[0]).split('?')[1]);
		expect(query.get('episode')).toBe('2');
		expect(query.get('chose')).toBe('uncensored');
		expect(readPosition(KITSU_ID, 2)).toBe(300);
	});
});
