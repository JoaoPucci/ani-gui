// Acceptance: a throw inside an episode switch on the player settles
// the switch.
//
// Every way the player moves to another episode — a tile, Previous or
// Next, auto-play, a recheck that cleared, a Reload's fresh resolve —
// starts the switch with `void`, so nobody holds its promise. A step
// that throws outside what the play itself turns into an outcome
// (building the request, marking the episode started, wording a
// failure, following the episode the session played, recording the
// watch once the player opened) rejected unhandled, and the viewer
// was told nothing: the click did nothing at all.
//
// Each case breaks one stage of a tile click and asks that the busy
// look goes, the throw is logged once, nothing escapes, and the
// viewer sees the play failure overlay a failed play shows — unless
// the player already opened on the switch, or the viewer left.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { forgetNavigationListeners, startNavigation } from './navigation';
import { m } from '../../src/lib/paraglide/messages';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
// A landed switch navigates to the episode it played; following it
// puts the page on the new session, as the real router would, so the
// player opens on it.
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (href: string) => {
		const next = new URL(href, 'http://127.0.0.1:31337');
		setUrl(next.pathname, Object.fromEntries(next.searchParams));
	}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

// The step each case breaks, armed by the case and consumed once.
const broken = vi.hoisted(() => ({
	started: null as Error | null,
	wording: null as Error | null,
	followed: null as Error | null,
	followedLeaving: false,
	record: null as Error | null
}));
vi.mock('$lib/play/watch-position', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/play/watch-position')>();
	return {
		...real,
		markStarted: (...args: Parameters<typeof real.markStarted>) => {
			const thrown = broken.started;
			broken.started = null;
			if (thrown) throw thrown;
			return real.markStarted(...args);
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
		followPlayed: (...args: Parameters<typeof real.followPlayed>) => {
			const thrown = broken.followed;
			broken.followed = null;
			if (thrown) {
				// The viewer leaves as the play lands, and the next step throws.
				if (broken.followedLeaving) startNavigation();
				throw thrown;
			}
			return real.followPlayed(...args);
		}
	};
});
vi.mock('$lib/play/owned-play', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/play/owned-play')>();
	return {
		...real,
		// What the watch records, once the player opened on the switch.
		playedRecord: (...args: Parameters<typeof real.playedRecord>) => {
			const thrown = broken.record;
			broken.record = null;
			if (thrown) throw thrown;
			return real.playedRecord(...args);
		}
	};
});

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer, errorAnswer, sessionAnswer } from '../answers';

const KITSU_ID = '42';
const TITLE = 'Finished Show';
/** The tile each case clicks, on the strip page of the episode playing. */
const TARGET = 3;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let escaped: unknown[];
const note = (e: unknown) => escaped.push(e);

beforeEach(() => {
	window.localStorage.clear();
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	broken.started = null;
	broken.wording = null;
	broken.followed = null;
	broken.followedLeaving = false;
	broken.record = null;
	escaped = [];
	process.on('unhandledRejection', note);
	forgetNavigationListeners();
	setParams({ id: KITSU_ID });
	setUrl(`/play/${KITSU_ID}`, { episode: '1' });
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

const card = (n: number) =>
	(target.querySelector(`li[data-ep-num="${n}"] button`) as HTMLButtonElement | null) ?? null;
/** The switch's busy look: the loading band, and the player frame's. */
const busy = () =>
	target.querySelector('[role="status"].backdrop') !== null ||
	target.querySelector('.player-frame.player-busy') !== null;
/** The play failure overlay. */
const failure = () => target.querySelector('[role="alertdialog"]');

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

/** Every play fails, the source down, or opens a session for the
 *  episode it asks for. */
function serve(plays: 'fail' | 'open') {
	let sessions = 0;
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
		http.post(`${API_BASE}/api/play`, async ({ request }) => {
			if (plays === 'fail') {
				return errorAnswer(503, { kind: 'upstream', status: 503, key: 'error.network.upstream' });
			}
			const { episode } = (await request.json()) as { episode?: string };
			sessions += 1;
			return HttpResponse.json<CreateSessionResponse>(
				sessionAnswer({
					session_id: `session-${episode}-${sessions}`,
					media_url: `${API_BASE}/s/session-${episode}-${sessions}/master.m3u8`,
					media_kind: 'hls',
					...(episode ? { episode } : {})
				})
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>(null))
	);
}

/** The console.error calls that carry `thrown`. */
const logsOf = (logged: { mock: { calls: unknown[][] } }, thrown: Error) =>
	logged.mock.calls.filter((call) => call.includes(thrown));

/** Mount the player on episode 1, wait for the tile, arm the break,
 *  and click the tile. */
async function clickWith(plays: 'fail' | 'open', arm: () => Error) {
	const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
	serve(plays);
	app = mount(PlayPage, { target });
	await until(() => card(TARGET)?.disabled === false, `the tile for episode ${TARGET}`);
	const thrown = arm();
	card(TARGET)!.click();
	await until(() => logsOf(logged, thrown).length > 0, 'the throw logged');
	// Anything the throw let escape is reported a turn later.
	await new Promise((r) => setTimeout(r, 50));
	return { logged, thrown };
}

describe('play route — a throw in an episode switch nobody holds', () => {
	it('shows the play failure when marking the episode started throws', async () => {
		const { logged, thrown } = await clickWith(
			'fail',
			() => (broken.started = new Error('the episode cannot be marked'))
		);
		await until(() => failure() !== null, 'the play failure overlay');
		expect(failure()?.textContent).toContain(
			m.play_error_play_headline({ episode: String(TARGET) })
		);
		expect(busy()).toBe(false);
		expect(escaped).toEqual([]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});

	it("shows the play's own failure when wording it with the other audio throws", async () => {
		const { logged, thrown } = await clickWith(
			'fail',
			() => (broken.wording = new Error('the wording cannot be looked up'))
		);
		await until(() => failure() !== null, 'the play failure overlay');
		// The play's own error, worded without the other audio's answer:
		// the source is down.
		expect(failure()?.textContent).toContain(m.play_play_failure_source_down());
		expect(busy()).toBe(false);
		expect(escaped).toEqual([]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});

	it('shows the play failure when following the episode the session played throws', async () => {
		const { logged, thrown } = await clickWith(
			'open',
			() => (broken.followed = new Error('the episode cannot be followed'))
		);
		await until(() => failure() !== null, 'the play failure overlay');
		expect(failure()?.textContent).toContain(
			m.play_error_play_headline({ episode: String(TARGET) })
		);
		expect(busy()).toBe(false);
		expect(escaped).toEqual([]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});

	it('shows nothing when the viewer left as the switch threw', async () => {
		const { logged, thrown } = await clickWith('open', () => {
			broken.followedLeaving = true;
			return (broken.followed = new Error('the episode cannot be followed'));
		});
		await until(() => !busy(), 'the switch let go');
		expect(failure()).toBeNull();
		expect(escaped).toEqual([]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});

	it('says nothing more when recording the watch throws once the player opened', async () => {
		const { logged, thrown } = await clickWith(
			'open',
			() => (broken.record = new Error('the watch cannot be recorded'))
		);
		await until(() => !busy(), 'the switch let go');
		// The switch went through: the player is on the episode clicked.
		expect(page.url.searchParams.get('episode')).toBe(String(TARGET));
		expect(failure()).toBeNull();
		expect(escaped).toEqual([]);
		expect(logsOf(logged, thrown)).toHaveLength(1);
	});
});
