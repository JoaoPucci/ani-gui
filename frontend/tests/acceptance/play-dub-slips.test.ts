// Acceptance: the player's notes about an episode's audio, with the
// video sources on.
//
// The viewer watches in the dub. Auto-play onto an episode no source has
// a dub for plays it with subtitles at once, and a slip under the player
// says so: it stays until hidden, and it waits out fullscreen. A step the
// viewer took onto such an episode is told so, with one click to the
// subtitles. A dub play the self-check caught as the original audio opens
// a slip with "Look for the dub": the look plays the episode again in the
// dub, or, with none anywhere, with subtitles at the same moment, and the
// slip says which. The dub stays the choice for the next episode. With
// the switch off, an episode with no dub is the failure it was.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { availabilityAnswer, errorAnswer, sessionAnswer } from '../answers';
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

import PlayRoute from './PlayRoute.svelte';
import {
	__resetApiBaseForTests,
	type AiringStatus,
	type AvailabilityResponse,
	type Config,
	type CreateSessionResponse,
	type DubCheck,
	type KitsuAnimeRef,
	type KitsuEpisode,
	type SkipInterval
} from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { m } from '../../src/lib/paraglide/messages';

const KITSU_ID = '1';
const SHOW = 'Gintama';
const EPISODES = 12;
const LENGTH = 1440;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

function launchedWith(on: boolean): void {
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...bridge, flags: { ...bridge?.flags, video_sources: on } };
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge;
	bridge = null;
	setFullscreen(false);
	target.remove();
});

function episodes(): KitsuEpisode[] {
	return Array.from({ length: EPISODES }, (_, i) => ({
		id: `ep-${i + 1}`,
		number: i + 1,
		canonical_title: `Episode ${i + 1}`,
		thumbnail: null,
		synopsis: null,
		season_number: null,
		relative_number: i + 1,
		length: 24,
		airdate: null
	}));
}

const NO_DUB = { kind: 'no_dub', key: 'error.play.no_dub', sub_served: true };

interface Played {
	episode: string;
	mode: string;
}

/** The backend: a viewer in the dub with auto-play on. A play of an
 *  episode in `noDub` in the dub fails with no dub; every other plays.
 *  The dub check of `session-1` answers `check`. */
function backend(opts: { noDub: number[]; check?: DubCheck['state'] }) {
	const played: Played[] = [];
	server.use(
		http.get(`${API_BASE}/api/settings`, () =>
			HttpResponse.json<Config>({ ...appConfig('dub'), auto_play_next: true })
		),
		http.get(`${API_BASE}/api/kitsu/anime/:id`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, SHOW, EPISODES),
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/:id`, () =>
			HttpResponse.json<AiringStatus>({
				aired: EPISODES,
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
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({ available: true, episode_count: EPISODES })
			)
		),
		http.post(`${API_BASE}/api/play`, async ({ request }) => {
			const body = (await request.json()) as { episode: string; mode: string; prefetch?: boolean };
			if (!body.prefetch) played.push({ episode: body.episode, mode: body.mode });
			if (body.mode === 'dub' && opts.noDub.includes(Number(body.episode)))
				return errorAnswer(404, NO_DUB);
			return HttpResponse.json<CreateSessionResponse>(
				sessionAnswer({
					session_id: `session-${body.episode}-${body.mode}`,
					media_url: `${API_BASE}/s/session-${body.episode}/master.m3u8`,
					media_kind: 'mp4'
				})
			);
		}),
		http.get(`${API_BASE}/api/play/dub-check`, () =>
			HttpResponse.json<DubCheck>({ state: opts.check ?? 'clean' })
		),
		http.post(`${API_BASE}/api/watch-order/:id/up-next`, () => errorAnswer(503)),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/finished`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
	return played;
}

/** Opens episode 1, as a dub play, with or without the self-check. */
async function openEpisodeOne(dubCheck = false) {
	const query: Record<string, string> = { session: 'session-1', episode: '1', kind: 'mp4' };
	if (dubCheck) query.dubcheck = '1';
	setUrl(`/play/${KITSU_ID}`, query);
	app = mount(PlayRoute, { target });
	await vi.waitFor(() => expect(playerVideoInSlot()).toBe(true), { timeout: 8000 });
	await vi.waitFor(() => expect(target.textContent).toContain(SHOW), { timeout: 8000 });
	const video = playerVideo();
	Object.defineProperty(video, 'duration', { configurable: true, get: () => LENGTH });
	video.dispatchEvent(new Event('loadedmetadata'));
	video.dispatchEvent(new Event('durationchange'));
	video.dispatchEvent(new Event('playing'));
	return video;
}

async function playToEnd(video: HTMLVideoElement) {
	video.currentTime = LENGTH;
	video.dispatchEvent(new Event('timeupdate'));
	video.dispatchEvent(new Event('ended'));
}

let fullscreenElement: Element | null = null;
Object.defineProperty(document, 'fullscreenElement', {
	configurable: true,
	get: () => fullscreenElement
});
function setFullscreen(on: boolean) {
	fullscreenElement = on ? document.body : null;
	document.dispatchEvent(new Event('fullscreenchange'));
}

const slip = () => target.querySelector<HTMLElement>('[data-testid="dub-slip"]');
const slipText = () => slip()?.querySelector('.text')?.textContent?.trim() ?? '';
const slipButton = (label: string) =>
	Array.from(slip()?.querySelectorAll('button') ?? []).find(
		(b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label
	) ?? null;
const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');

describe('the player, an episode with no dub, with the video sources on', () => {
	it('plays it with subtitles on auto-play, and the slip under the player says so until hidden', async () => {
		launchedWith(true);
		const played = backend({ noDub: [2] });
		const video = await openEpisodeOne();

		await playToEnd(video);
		await vi.waitFor(() => expect(played).toContainEqual({ episode: '2', mode: 'sub' }), {
			timeout: 8000
		});
		expect(played).toContainEqual({ episode: '2', mode: 'dub' });
		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught_not_found()), {
			timeout: 5000
		});
		expect(slip()?.dataset.state).toBe('not_found');
		// No failure was put in front of the viewer.
		expect(dialog()).toBeNull();

		slipButton(m.play_link_hide_aria())!.click();
		await vi.waitFor(() => expect(slip()).toBeNull());
	});

	it('shows nothing while in fullscreen, and the slip once fullscreen ends', async () => {
		launchedWith(true);
		const played = backend({ noDub: [2] });
		const video = await openEpisodeOne();
		setFullscreen(true);

		await playToEnd(video);
		await vi.waitFor(() => expect(played).toContainEqual({ episode: '2', mode: 'sub' }), {
			timeout: 8000
		});
		await new Promise((r) => setTimeout(r, 50));
		expect(slip()).toBeNull();
		expect(dialog()).toBeNull();

		setFullscreen(false);
		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught_not_found()));
	});

	it('tells a viewer who stepped onto it, and plays it with subtitles in one click', async () => {
		launchedWith(true);
		const played = backend({ noDub: [2] });
		await openEpisodeOne();

		const next = () =>
			target.querySelector<HTMLButtonElement>(
				`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
			);
		await vi.waitFor(() => expect(next()?.disabled).toBe(false), { timeout: 8000 });
		next()!.click();
		await vi.waitFor(() => expect(dialog()?.textContent).toContain(m.play_dub_none_headline()), {
			timeout: 8000
		});
		expect(dialog()?.textContent).toContain(m.play_dub_none_body());
		const watch = Array.from(dialog()!.querySelectorAll('button')).find(
			(b) => b.textContent?.trim() === m.play_dub_none_watch_subbed()
		)!;
		watch.click();
		await vi.waitFor(() => expect(played).toContainEqual({ episode: '2', mode: 'sub' }), {
			timeout: 8000
		});
		await vi.waitFor(() => expect(dialog()).toBeNull());
	});
});

describe('the player, a dub caught as the original audio', () => {
	it('looks for the dub at the moment on screen, and plays it with subtitles when none is found', async () => {
		launchedWith(true);
		const played = backend({ noDub: [1], check: 'caught' });
		const video = await openEpisodeOne(true);
		video.currentTime = 300;

		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught()), { timeout: 8000 });
		slipButton(m.play_dub_caught_look())!.click();
		await vi.waitFor(() => expect(played).toContainEqual({ episode: '1', mode: 'sub' }), {
			timeout: 8000
		});
		expect(played).toContainEqual({ episode: '1', mode: 'dub' });
		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught_not_found()));
		expect(dialog()).toBeNull();
	});

	it('says the dub plays now when the look finds one', async () => {
		launchedWith(true);
		const played = backend({ noDub: [], check: 'caught' });
		await openEpisodeOne(true);

		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught()), { timeout: 8000 });
		slipButton(m.play_dub_caught_look())!.click();
		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught_found()), {
			timeout: 8000
		});
		expect(played).toEqual([{ episode: '1', mode: 'dub' }]);
	});

	it('says nothing for a play the check found clean', async () => {
		launchedWith(true);
		backend({ noDub: [], check: 'clean' });
		await openEpisodeOne(true);
		await new Promise((r) => setTimeout(r, 200));
		expect(slip()).toBeNull();
	});
});

describe('the player, with the video sources off', () => {
	it('meets an episode with no dub as the failure it was, and draws no slip', async () => {
		launchedWith(false);
		backend({ noDub: [2], check: 'caught' });
		const video = await openEpisodeOne(true);

		await playToEnd(video);
		await vi.waitFor(() => expect(dialog()).not.toBeNull(), { timeout: 8000 });
		expect(dialog()?.textContent).not.toContain(m.play_dub_none_watch_subbed());
		expect(slip()).toBeNull();
	});
});
