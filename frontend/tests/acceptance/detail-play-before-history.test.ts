// Acceptance: Play pressed on the show page before its first history
// read has come back. The press waits for the read, asking for no play
// meanwhile, as it waits for a read again, and then goes on from what
// the read found: a series watched to episode 5 plays 6, a film left
// part-way is asked for as left part-way (the player opens it where it
// was left either way, reading the kept place itself). A read that
// fails lets the press go on as for a show never watched. A read still
// out when the wait's bound has passed plays nothing, and says so: going
// on would play episode 1 for someone part-way through the show.
//
// Every case runs with the video sources' switch off and on. The page
// reads the switch, and with it on a press also checks its episode
// against what the sources offer, so a change that let a switch-on
// press go on before the read would pass a switch-off run.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { watchPageFetches } from './page-fetches';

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
import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { savePosition } from '../../src/lib/play/watch-position';
import type {
	AvailabilityBatchResponse,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	HistoryEntry,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { Steps, StepsAsk, StepsAsks } from '../../src/lib/availability/steps';
import { fakeSteps } from '../../src/test/steps-fake';
import { availabilityAnswer, sessionAnswer } from '../answers';
import { m } from '../../src/lib/paraglide/messages';
import { toastStore } from '../../src/lib/toasts/store.svelte';

/** Each case its own show, so nothing a case before it read of the show
 *  answers for it. */
let showNo = 440;
let KITSU_ID = '';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let release: () => void = () => {};
/** Whether the history read has been let go. */
let released = false;
/** Whether the press asked for its play while the read was still out. */
let playedBeforeRead = false;
let fetches: ReturnType<typeof watchPageFetches>;
/** Whether the page has asked for the show's history row. */
let historyAsked = false;
/** What the page did, in order: each steps question it sent, and each
 *  player it opened, by the episode it opened on. */
let sent: Array<{ steps: StepsAsk } | { play: string }> = [];

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	showNo += 1;
	KITSU_ID = String(showNo);
	historyAsked = false;
	released = false;
	playedBeforeRead = false;
	fetches = watchPageFetches();
	sent = [];
	vi.mocked(goto).mockReset();
	vi.mocked(goto).mockImplementation(async (href) => {
		const url = new URL(String(href), 'http://page');
		if (url.pathname.startsWith('/play/'))
			sent.push({ play: url.searchParams.get('episode') ?? '' });
	});
	localStorage.clear();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	release();
	if (app) unmount(app);
	app = null;
	target.remove();
	localStorage.clear();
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

/** The show the page opens: a finished series of 12, or a film. */
type Show = { film: boolean };
/** What the history read answers once released. */
type Read = { row: HistoryRowByKitsu | null } | 'fails';

/** Mount the show's page, its first history read held until `release`. */
function open(show: Show, read: Read) {
	const count = show.film ? 1 : 12;
	const title = show.film ? 'A Film' : 'A Series';
	const held = new Promise<void>(
		(r) =>
			(release = () => {
				released = true;
				r();
			})
	);
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, title, count),
				subtype: show.film ? 'movie' : 'TV',
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(show.film ? [] : kitsuEpisodes(count))
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: count,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.post(`${API_BASE}/api/availability/batch`, () =>
			HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
		),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			for (const ask of body.asks) sent.push({ steps: ask });
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.get(`${API_BASE}/api/history`, () => HttpResponse.json<HistoryEntry[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, async () => {
			historyAsked = true;
			await held;
			if (read === 'fails') return new HttpResponse(null, { status: 500 });
			return HttpResponse.json<HistoryRowByKitsu | null>(read.row);
		}),
		http.get(`${API_BASE}/api/history/:id/number`, () =>
			HttpResponse.json<HistoryNumber | null>(
				read === 'fails' || !read.row ? null : { ep_no: read.row.ep_no }
			)
		),
		http.get(`${API_BASE}/api/watched-at`, () => HttpResponse.json<Record<string, number>>({})),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.post(`${API_BASE}/api/play`, async ({ request }) => {
			const body = (await request.json()) as { episode?: string; prefetch?: boolean };
			// No warm is answered, so the press asks for its own play.
			if (body.prefetch) return new HttpResponse(null, { status: 503 });
			if (!released) playedBeforeRead = true;
			return HttpResponse.json<CreateSessionResponse>(
				sessionAnswer({
					session_id: `session-${body.episode}`,
					media_url: `${API_BASE}/s/session-${body.episode}/master.m3u8`,
					media_kind: 'hls'
				})
			);
		})
	);
	setParams({ id: KITSU_ID });
	app = mount(DetailPage, { target });
}

const play = () => target.querySelector<HTMLButtonElement>('.actions button.btn-glass');

/** The episode the press opened the player on, once it has. */
const played = () => sent.find((s): s is { play: string } => 'play' in s)?.play ?? null;

/** The last question of where Play goes the page sent before the
 *  player opened: what the press went on from. A question of what is
 *  around an episode playing is the player's, not Play's. */
function askedBeforePlay(): StepsAsk | null {
	const at = sent.findIndex((s) => 'play' in s);
	const before = (at < 0 ? sent : sent.slice(0, at)).filter(
		(s): s is { steps: StepsAsk } => 'steps' in s && s.steps.playing === undefined
	);
	return before.at(-1)?.steps ?? null;
}

/** Press Play while the history read is held, then, once nothing else
 *  the page asked is out, let the read land. */
async function pressWhileHistoryOut() {
	await until(
		() => play() !== null && !play()!.disabled && historyAsked,
		'Play, the history asked'
	);
	play()!.click();
	await fetches.settled('the press', {
		except: (f) => f.path.startsWith('/api/history/by-kitsu/')
	});
	release();
	await until(() => played() !== null, 'the player the press opened');
}

const row = (title: string, ep: string): HistoryRowByKitsu => ({
	id: 'provider-9',
	ep_no: ep,
	title,
	kitsu_id: KITSU_ID
});

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };

/** The video sources' rollout switch in the state `on` names, for the
 *  describe it is called in. */
function switchedFor(on: boolean) {
	let bridge: FlagsBridge['aniGui'] | null = null;
	beforeEach(() => {
		if (!on) return;
		const w = window as unknown as FlagsBridge;
		bridge = w.aniGui;
		w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
	});
	afterEach(() => {
		if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
		bridge = null;
	});
}

for (const on of [false, true]) {
	const state = `with the switch ${on ? 'on' : 'off'}`;

	describe(`Play pressed before the first history read is in, ${state}`, () => {
		switchedFor(on);

		it('goes on to episode 6 of a series watched to episode 5', async () => {
			open({ film: false }, { row: row('A Series', '5') });
			await pressWhileHistoryOut();
			expect(playedBeforeRead).toBe(false);
			expect(played()).toBe('6');
			expect(askedBeforePlay()).toMatchObject({ last_watched: 5, left_part_way: false });
		});

		it('goes back to a film left part-way, asked as left part-way', async () => {
			savePosition(KITSU_ID, 1, 2400, 6000);
			open({ film: true }, { row: row('A Film', '1') });
			await pressWhileHistoryOut();
			expect(playedBeforeRead).toBe(false);
			expect(played()).toBe('1');
			expect(askedBeforePlay()).toMatchObject({ last_watched: 1, left_part_way: true });
		});

		it.each([
			['a series', { film: false }],
			['a film', { film: true }]
		])('goes on as never watched when the read fails, for %s', async (_, show) => {
			// What it goes on to is pinned as it is.
			open(show, 'fails');
			await pressWhileHistoryOut();
			expect(played()).toBe('1');
			expect(askedBeforePlay()).toMatchObject({ last_watched: null, left_part_way: false });
		});
	});

	describe(`Play pressed while the first history read never comes back, ${state}`, () => {
		switchedFor(on);
		// The clock is faked from the mount, running on its own, so the case
		// can step it past the wait's bound.
		beforeEach(() => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			for (const t of toastStore.items) toastStore.dismiss(t.id);
		});
		afterEach(() => vi.useRealTimers());

		it.each([
			['a series', { film: false }],
			['a film', { film: true }]
		])('plays nothing past the wait, and says so, for %s', async (_, show) => {
			open(show, { row: show.film ? row('A Film', '1') : row('A Series', '5') });
			await until(
				() => play() !== null && !play()!.disabled && historyAsked,
				'Play, the history asked'
			);
			play()!.click();
			await until(() => play()!.disabled, 'Play held for the read');
			await vi.advanceTimersByTimeAsync(16_000);
			const noticed = () =>
				toastStore.items.some((t) => t.message === m.detail_ep_recheck_failed());
			await until(() => played() !== null || noticed(), 'the press to end');
			// Going on would open episode 1, as for a show never watched.
			expect(played()).toBeNull();
			expect(playedBeforeRead).toBe(false);
			expect(noticed()).toBe(true);
			expect(play()!.disabled).toBe(false);
		});
	});
}
