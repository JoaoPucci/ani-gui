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
import { mount, tick, unmount } from 'svelte';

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
// A navigation lands as it does in the app: the address the page reads
// becomes the one it went to.
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (to: string) => {
		const { setUrl } = await import('./page-state.svelte');
		const url = new URL(to, 'http://127.0.0.1');
		setUrl(url.pathname, Object.fromEntries(url.searchParams));
	}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

// Forgetting the show's kept sessions, broken once when a case arms it.
const broken = vi.hoisted(() => ({ forget: null as Error | null }));
vi.mock('$lib/play/play-cache', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/play/play-cache')>();
	return {
		...real,
		clearForShow: (...args: Parameters<typeof real.clearForShow>) => {
			const thrown = broken.forget;
			broken.forget = null;
			if (thrown) throw thrown;
			return real.clearForShow(...args);
		}
	};
});

import { goto } from '$app/navigation';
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
	type PlayFinished,
	type SkipInterval
} from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import type { ShowOffer } from '../../src/lib/availability/offer';
import { m } from '../../src/lib/paraglide/messages';
import { servedCopy } from '../../src/lib/versions/served-copy';
import { toastStore } from '../../src/lib/toasts/store.svelte';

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
	delete (globalThis as { EventSource?: unknown }).EventSource;
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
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
 *  The dub check of `session-1` answers `check`, once `checkHeld`
 *  resolves; a play of episode `playHeld.episode` answers once its gate
 *  resolves. With `held`, the show's check holds those episodes back
 *  until it is asked again past what is kept. */
function backend(opts: {
	noDub: number[];
	check?: DubCheck['state'];
	checkHeld?: Promise<void>;
	playHeld?: { episode: string; gate: Promise<void> };
	held?: number[];
	/** The check again answers once this resolves, and still holds the
	 *  episodes back. */
	recheck?: { gate: Promise<void>; stillHeld: boolean };
	finished?: Record<string, unknown>[];
	/** Counts the reads of the dub check. */
	dubChecks?: { n: number };
}) {
	const played: Played[] = [];
	let checkedAgain = false;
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
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const body = (await request.json()) as { bypass_cache?: boolean };
			if (body.bypass_cache === true) {
				await opts.recheck?.gate;
				if (!opts.recheck?.stillHeld) checkedAgain = true;
			}
			if (!opts.held || checkedAgain)
				return HttpResponse.json<AvailabilityResponse | ShowOffer>(
					availabilityAnswer({ available: true, episode_count: EPISODES })
				);
			const first = Math.min(...opts.held);
			return HttpResponse.json<AvailabilityResponse | ShowOffer>({
				available: true,
				episode_count: first - 1,
				extra_episodes: [],
				known_upto: EPISODES,
				also_playable: [{ from: Math.max(...opts.held) + 1, to: EPISODES }],
				withheld: [{ from: first, to: Math.max(...opts.held), reason: 'not_hosted_yet' }],
				joined: [],
				pending: false,
				revision: 'r1'
			});
		}),
		http.post(`${API_BASE}/api/play`, async ({ request }) => {
			const body = (await request.json()) as { episode: string; mode: string; prefetch?: boolean };
			if (!body.prefetch) played.push({ episode: body.episode, mode: body.mode });
			// The warm-up of the next episode is held too: the step onto it
			// takes that play over.
			if (opts.playHeld?.episode === body.episode) await opts.playHeld.gate;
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
		http.get(`${API_BASE}/api/play/dub-check`, async () => {
			if (opts.dubChecks) opts.dubChecks.n += 1;
			await opts.checkHeld;
			return HttpResponse.json<DubCheck>({ state: opts.check ?? 'clean' });
		}),
		http.post(`${API_BASE}/api/watch-order/:id/up-next`, () => errorAnswer(503)),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/finished`, async ({ request }) => {
			opts.finished?.push((await request.json()) as Record<string, unknown>);
			return HttpResponse.json<PlayFinished>({ marked: null });
		}),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
	return played;
}

/** Opens episode 1, as a dub play, with or without the self-check, or
 *  as a play asked with subtitles in place of the dub. */
async function openEpisodeOne(
	dubCheck = false,
	subbed = false,
	covers: number | null = null,
	extra: Record<string, string> = {}
) {
	const query: Record<string, string> = {
		session: 'session-1',
		episode: '1',
		kind: 'mp4',
		...extra
	};
	if (dubCheck) query.dubcheck = '1';
	if (subbed) query.audio = 'sub';
	if (covers !== null) query.covers = String(covers);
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
const card = (n: number) =>
	target.querySelector<HTMLButtonElement>(`li[data-ep-num="${n}"] button`);
const next = () =>
	target.querySelector<HTMLButtonElement>(
		`button[aria-label="${m.play_episode_nav_next_aria_label()}"]`
	);

/** The stream on screen fails as a network error does, and the viewer
 *  reloads it. Returns the plays asked from then on. */
async function reloadAfterFailure(video: HTMLVideoElement, played: Played[]) {
	const before = played.length;
	Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
	video.dispatchEvent(new Event('error'));
	const reload = () => target.querySelector<HTMLButtonElement>('button.player-error-reload');
	await vi.waitFor(() => expect(reload() !== null || played.length > before).toBe(true), {
		timeout: 8000
	});
	reload()?.click();
	await vi.waitFor(() => expect(played.length).toBeGreaterThan(before), { timeout: 8000 });
	return played.slice(before);
}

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

	it("tells the next episode's player the show's audio, beside the subtitles it plays with", async () => {
		// The player keeps the show's audio for the session even when its
		// own read of the Settings fails.
		launchedWith(true);
		const played = backend({ noDub: [2] });
		const video = await openEpisodeOne();

		await playToEnd(video);
		await vi.waitFor(() => expect(played).toContainEqual({ episode: '2', mode: 'sub' }), {
			timeout: 8000
		});
		const href = await vi.waitFor(() => {
			const to = vi
				.mocked(goto)
				.mock.calls.map(([t]) => String(t))
				.find((t) => t.includes('episode=2'));
			expect(to).toBeDefined();
			return new URL(to!, 'http://x');
		});
		expect(href.searchParams.get('audio')).toBe('sub');
		expect(href.searchParams.get('show_audio')).toBe('dub');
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

	it('reloads the episode on screen with the subtitles it plays with, not the dub', async () => {
		launchedWith(true);
		const played = backend({ noDub: [2] });
		const video = await openEpisodeOne();

		await playToEnd(video);
		await vi.waitFor(() => expect(played).toContainEqual({ episode: '2', mode: 'sub' }), {
			timeout: 8000
		});
		const reloaded = await reloadAfterFailure(video, played);
		expect(reloaded.map((p) => p.mode)).toEqual(['sub']);
	});

	it('tells the backend a file finished in the subtitles it played in, so its row is found', async () => {
		launchedWith(true);
		const finished: Record<string, unknown>[] = [];
		backend({ noDub: [1, 2], finished });
		const video = await openEpisodeOne(false, true, 2);

		await playToEnd(video);
		await vi.waitFor(() => expect(finished.length).toBeGreaterThan(0), { timeout: 8000 });
		expect(finished[0]).toMatchObject({ episode: '1', mode: 'sub' });
	});

	it('keeps the copy a play with subtitles in place of the dub was served in for the subtitles', async () => {
		launchedWith(true);
		backend({ noDub: [1] });
		await openEpisodeOne(false, true, null, { copy: 'uncensored' });

		await vi.waitFor(() => expect(servedCopy(KITSU_ID, 'sub')).toBe('uncensored'), {
			timeout: 8000
		});
		expect(servedCopy(KITSU_ID, 'dub')).toBeUndefined();
	});

	it('downloads the episode on screen as it plays, with subtitles, and says so', async () => {
		launchedWith(true);
		backend({ noDub: [1] });
		await openEpisodeOne(false, true);

		// The download's stream, once it starts.
		const streams: string[] = [];
		(globalThis as { EventSource?: unknown }).EventSource = class {
			onmessage = null;
			onerror = null;
			constructor(url: string) {
				streams.push(url);
			}
			addEventListener() {}
			close() {}
		};
		const more = target.querySelector<HTMLButtonElement>(
			`button[aria-label="${m.play_more_aria_label()}"]`
		)!;
		more.click();
		await vi.waitFor(() =>
			expect(
				Array.from(target.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')).some(
					(b) => b.textContent?.includes(m.play_controls_menu_download())
				)
			).toBe(true)
		);
		Array.from(target.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
			.find((b) => b.textContent?.includes(m.play_controls_menu_download()))!
			.click();
		const dir = await vi.waitFor(() => {
			const input = document.querySelector<HTMLInputElement>('#dl-dir-input');
			expect(input).not.toBeNull();
			return input!;
		});
		dir.value = '/dl';
		dir.dispatchEvent(new Event('input', { bubbles: true }));
		const confirm = () =>
			Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
				(b) => b.textContent?.trim() === m.download_button_confirm()
			);
		await vi.waitFor(() => expect(confirm()?.disabled).toBe(false));
		expect(document.querySelector('.dl-eyebrow-audio')?.textContent).toBe(m.app_audio_sub());
		confirm()!.click();
		await vi.waitFor(() => expect(streams.length).toBeGreaterThan(0), { timeout: 8000 });
		expect(new URL(streams[0], 'http://127.0.0.1').searchParams.get('mode')).toBe('sub');
	});

	it('reloads a play asked with subtitles in place of the dub with the subtitles', async () => {
		launchedWith(true);
		const played = backend({ noDub: [1] });
		const video = await openEpisodeOne(false, true);

		const reloaded = await reloadAfterFailure(video, played);
		expect(reloaded).toEqual([{ episode: '1', mode: 'sub' }]);
	});

	it('plays it with subtitles at once when auto-play had to check it again first', async () => {
		launchedWith(true);
		const played = backend({ noDub: [2], held: [2] });
		const video = await openEpisodeOne();

		await playToEnd(video);
		await vi.waitFor(() => expect(played).toContainEqual({ episode: '2', mode: 'sub' }), {
			timeout: 8000
		});
		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught_not_found()), {
			timeout: 5000
		});
		expect(dialog()).toBeNull();
	});

	it('tells a viewer who stepped onto it, and plays it with subtitles in one click', async () => {
		launchedWith(true);
		const played = backend({ noDub: [2] });
		await openEpisodeOne();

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

	it('looks for the dub at the place on screen in a file that holds the next episode too', async () => {
		launchedWith(true);
		const played = backend({ noDub: [1], check: 'caught' });
		const places: (number | null)[] = [];
		server.use(
			http.post(`${API_BASE}/api/play`, async ({ request }) => {
				const body = (await request.clone().json()) as { prefetch?: boolean; place?: number };
				if (!body.prefetch) places.push(body.place ?? null);
			})
		);
		// The file on screen holds 1 and 2, with 2 from 1400 s; the
		// viewer is 100 s into 2.
		const video = await openEpisodeOne(true, false, 2, { split: '1400' });
		video.currentTime = 1500;
		const before = places.length;

		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught()), { timeout: 8000 });
		slipButton(m.play_dub_caught_look())!.click();
		await vi.waitFor(() => expect(played).toContainEqual({ episode: '1', mode: 'sub' }), {
			timeout: 8000
		});
		// The dub, then the subtitles, each asked with the later episode.
		expect(places.slice(before)).toEqual([2, 2]);
	});

	it('offers the look again, logged once, when forgetting the kept sessions throws', async () => {
		// The player starts the look holding no promise of it, the slip
		// drawn as looking: a step that throws must not leave it so.
		launchedWith(true);
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const escaped: unknown[] = [];
		const note = (e: unknown) => escaped.push(e);
		process.on('unhandledRejection', note);
		try {
			const played = backend({ noDub: [], check: 'caught' });
			await openEpisodeOne(true);
			await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught()), { timeout: 8000 });
			const thrown = new Error('the sessions could not be forgotten');
			broken.forget = thrown;
			slipButton(m.play_dub_caught_look())!.click();
			await vi.waitFor(() => expect(logged.mock.calls.some((c) => c.includes(thrown))).toBe(true), {
				timeout: 8000
			});
			await vi.waitFor(() => expect(slipButton(m.play_dub_caught_look())).not.toBeNull());
			expect(slipText()).toBe(m.play_dub_caught());
			expect(played).toEqual([]);
			await new Promise((r) => setTimeout(r, 50));
			expect(escaped).toEqual([]);
			expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
		} finally {
			process.off('unhandledRejection', note);
			logged.mockRestore();
		}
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

	it('offers the look again when the dub it found never opened on the player', async () => {
		// The look's navigation goes nowhere: the player stays on the
		// session the dub was caught in, and the dub's never opened. The
		// slip says no more than it knows, and the look can be taken again.
		launchedWith(true);
		const played = backend({ noDub: [], check: 'caught' });
		await openEpisodeOne(true);

		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught()), { timeout: 8000 });
		const navigations = vi.mocked(goto).mock.calls.length;
		vi.mocked(goto).mockImplementationOnce(async () => {});
		slipButton(m.play_dub_caught_look())!.click();
		await vi.waitFor(() => expect(vi.mocked(goto).mock.calls.length).toBe(navigations + 1), {
			timeout: 8000
		});
		await vi.waitFor(() => expect(slipButton(m.play_dub_caught_look())).not.toBeNull());
		expect(slipText()).toBe(m.play_dub_caught());
		expect(played).toEqual([{ episode: '1', mode: 'dub' }]);
	});

	it("moves the viewer's focus to Hide when the look's answer lands", async () => {
		launchedWith(true);
		backend({ noDub: [], check: 'caught' });
		await openEpisodeOne(true);

		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught()), { timeout: 8000 });
		const look = slipButton(m.play_dub_caught_look())!;
		look.focus();
		look.click();
		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught_found()), {
			timeout: 8000
		});
		await vi.waitFor(() =>
			expect(document.activeElement).toBe(slipButton(m.play_link_hide_aria()))
		);
	});

	it('says nothing on the next episode of what the check of the one left found', async () => {
		launchedWith(true);
		let answerCheck = () => {};
		let answerPlay = () => {};
		backend({
			noDub: [],
			check: 'caught',
			checkHeld: new Promise<void>((r) => (answerCheck = r)),
			playHeld: { episode: '2', gate: new Promise<void>((r) => (answerPlay = r)) }
		});
		await openEpisodeOne(true);

		await vi.waitFor(() => expect(next()?.disabled).toBe(false), { timeout: 8000 });
		next()!.click();
		// The switch is under way: the other cards wait for it.
		await vi.waitFor(() => expect(card(3)?.disabled).toBe(true), { timeout: 8000 });
		// Episode 1's check answers while the switch to 2 is under way.
		answerCheck();
		await new Promise((r) => setTimeout(r, 50));
		answerPlay();
		await vi.waitFor(() => expect(card(3)?.disabled).toBe(false), { timeout: 8000 });
		await new Promise((r) => setTimeout(r, 100));
		expect(slip()).toBeNull();
	});

	it('still says a caught dub for the episode on screen when a switch away did not happen', async () => {
		launchedWith(true);
		let answerCheck = () => {};
		let answerRecheck = () => {};
		const dubChecks = { n: 0 };
		backend({
			dubChecks,
			noDub: [],
			check: 'caught',
			held: [2],
			checkHeld: new Promise<void>((r) => (answerCheck = r)),
			recheck: { gate: new Promise<void>((r) => (answerRecheck = r)), stillHeld: true }
		});
		await openEpisodeOne(true);

		// Two is held back: the card checks it again, and the check is out.
		await vi.waitFor(() => expect(card(2)).not.toBeNull(), { timeout: 8000 });
		await vi.waitFor(() => expect(dubChecks.n).toBeGreaterThan(0), { timeout: 8000 });
		card(2)!.click();
		await vi.waitFor(() => expect(card(3)?.disabled).toBe(true), { timeout: 8000 });
		// Episode 1's check answers while the check again of 2 is out.
		answerCheck();
		await new Promise((r) => setTimeout(r, 50));
		answerRecheck();
		// Two is still held: the viewer stays on 1, whose dub was caught.
		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught()), { timeout: 8000 });
	});

	it('holds Look for the dub while a switch to another episode is under way', async () => {
		launchedWith(true);
		let answerPlay = () => {};
		const played = backend({
			noDub: [],
			check: 'caught',
			playHeld: { episode: '2', gate: new Promise<void>((r) => (answerPlay = r)) }
		});
		await openEpisodeOne(true);
		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught()), { timeout: 8000 });

		next()!.click();
		await vi.waitFor(() => expect(card(3)?.disabled).toBe(true), { timeout: 8000 });
		// The switch is out: the look waits with the other actions.
		const look = slipButton(m.play_dub_caught_look())!;
		expect(look.getAttribute('aria-disabled')).toBe('true');
		const before = played.length;
		look.click();
		await tick();
		// Nothing starts: the slip never says it is looking.
		expect(look.getAttribute('aria-busy')).not.toBe('true');
		expect(slipText()).toBe(m.play_dub_caught());
		await new Promise((r) => setTimeout(r, 100));
		expect(played.slice(before)).not.toContainEqual({ episode: '1', mode: 'dub' });
		expect(slipText()).toBe(m.play_dub_caught());
		answerPlay();
	});

	it('keeps saying a caught dub when a play of another episode fails', async () => {
		launchedWith(true);
		backend({ noDub: [], check: 'caught' });
		server.use(
			http.post(`${API_BASE}/api/play`, async ({ request }) => {
				const body = (await request.clone().json()) as { episode: string };
				if (body.episode === '2')
					return errorAnswer(502, { kind: 'upstream', status: 503, key: 'error.network.upstream' });
			})
		);
		await openEpisodeOne(true);
		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught()), { timeout: 8000 });

		card(2)!.click();
		await vi.waitFor(() => expect(dialog()).not.toBeNull(), { timeout: 8000 });
		// The viewer is still on 1, whose dub was caught.
		expect(slipText()).toBe(m.play_dub_caught());
		expect(slipButton(m.play_dub_caught_look())).not.toBeNull();
	});

	it('keeps saying the subtitles play in place of the dub when a play of another episode fails', async () => {
		launchedWith(true);
		const played = backend({ noDub: [2] });
		server.use(
			http.post(`${API_BASE}/api/play`, async ({ request }) => {
				const body = (await request.clone().json()) as { episode: string };
				if (body.episode === '3')
					return errorAnswer(502, { kind: 'upstream', status: 503, key: 'error.network.upstream' });
			})
		);
		const video = await openEpisodeOne();
		await playToEnd(video);
		await vi.waitFor(() => expect(played).toContainEqual({ episode: '2', mode: 'sub' }), {
			timeout: 8000
		});
		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught_not_found()), {
			timeout: 5000
		});

		await vi.waitFor(() => expect(card(3)?.disabled).toBe(false), { timeout: 8000 });
		card(3)!.click();
		await vi.waitFor(() => expect(dialog()).not.toBeNull(), { timeout: 8000 });
		expect(slipText()).toBe(m.play_dub_caught_not_found());
	});

	it('says a caught dub once: a switch that leaves the viewer where they were does not say it again', async () => {
		launchedWith(true);
		const dubChecks = { n: 0 };
		backend({
			dubChecks,
			noDub: [],
			check: 'caught',
			held: [2],
			recheck: { gate: Promise.resolve(), stillHeld: true }
		});
		await openEpisodeOne(true);

		await vi.waitFor(() => expect(slipText()).toBe(m.play_dub_caught()), { timeout: 8000 });
		slipButton(m.play_link_hide_aria())!.click();
		await vi.waitFor(() => expect(slip()).toBeNull());
		const asked = dubChecks.n;

		// Two is still held: the check again leaves the viewer on 1.
		card(2)!.click();
		await vi.waitFor(
			() =>
				expect(toastStore.items.map((t) => t.message)).toContain(
					m.detail_ep_held_still({ episode: '2' })
				),
			{ timeout: 8000 }
		);
		await vi.waitFor(() => expect(card(3)?.disabled).toBe(false), { timeout: 8000 });
		await new Promise((r) => setTimeout(r, 200));
		expect(slip()).toBeNull();
		expect(dubChecks.n).toBe(asked);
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
