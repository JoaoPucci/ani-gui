// Acceptance: a throw inside a stale-stream recovery puts the failed
// stream's error back, with its Reload.
//
// The automatic retry of a stream that failed mid-play, and the Reload
// on its error, both start the recovery with `void`, so nobody holds
// its promise. The recovery takes the error off screen as it begins.
// A step that threw after that (the notice it shows, its checks after
// the eviction) rejected unhandled and left a failed stream with no
// error and no Reload: a dead player with nothing to press.
//
// Harness as in the recovery spec: an mp4 session, the video error
// raised the way Chromium reports a network failure mid-play
// (MediaError code 2 plus an `error` event).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';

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

// The step the case breaks, armed by the case and consumed once.
const broken = vi.hoisted(() => ({ notice: null as Error | null }));
vi.mock('$lib/play/stall-notice', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/play/stall-notice')>();
	return {
		...real,
		// The notice a recovery shows as it begins.
		stallRecoveryToast: (...args: Parameters<typeof real.stallRecoveryToast>) => {
			const thrown = broken.notice;
			broken.notice = null;
			if (thrown) throw thrown;
			return real.stallRecoveryToast(...args);
		}
	};
});

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { playerVideo, playerVideoInSlot } from './player-video';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';

const KITSU_ID = '42';
const TITLE = 'Finished Show';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let escaped: unknown[];
const note = (e: unknown) => escaped.push(e);

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	broken.notice = null;
	escaped = [];
	process.on('unhandledRejection', note);
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	process.off('unhandledRejection', note);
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

function serve() {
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
}

/** The console.error calls that carry `thrown`. */
const logsOf = (logged: { mock: { calls: unknown[][] } }, thrown: Error) =>
	logged.mock.calls.filter((call) => call.includes(thrown));

const reload = () => target.querySelector<HTMLButtonElement>('.player-error-reload');

describe('play route — a throw in a stale-stream recovery nobody holds', () => {
	it('puts the failed stream’s error back with its Reload, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		serve();
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '1', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => playerVideoInSlot(), 'the video in its slot');
		// The recovery needs the show detail; the title renders once it lands.
		await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');

		const thrown = new Error('the notice cannot be worded');
		broken.notice = thrown;
		const video = playerVideo();
		video.currentTime = 300;
		Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true });
		video.dispatchEvent(new Event('error'));

		await until(() => logsOf(logged, thrown).length > 0, 'the throw logged');
		await until(() => reload() !== null, 'the error back, with its Reload');
		// Anything the throw let escape is reported a turn later.
		await new Promise((r) => setTimeout(r, 50));
		expect(escaped).toEqual([]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});
});
