// Acceptance: the show page's warm of the episode Play goes to, while
// its first history read is still out. The warm is a full resolve of
// that episode at the video sources, so it waits for the read: warming
// episode 1 of a series watched to episode 5 is a call for an episode
// Play will not open. Once the read lands, the episode Play goes to is
// warmed. A read that fails is over, and the page warms as for a show
// never watched.
//
// Every case runs with the video sources' switch off and on.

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

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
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
import { availabilityAnswer, sessionAnswer } from '../answers';

/** Each case its own show, so nothing a case before it warmed answers
 *  for it. */
let showNo = 460;
let KITSU_ID = '';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let release: () => void = () => {};
/** Whether the page has asked for the show's history row. */
let historyAsked = false;
/** Whether the history read has been let go. */
let released = false;
/** Each episode warmed, and whether the history read was still out. */
let warmed: Array<{ episode: string; readOut: boolean }> = [];
let fetches: ReturnType<typeof watchPageFetches>;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	showNo += 1;
	KITSU_ID = String(showNo);
	historyAsked = false;
	released = false;
	warmed = [];
	fetches = watchPageFetches();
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

/** Mount a finished series of 12, its first history read held until
 *  `release`, answering `row` or failing. */
function open(read: { row: HistoryRowByKitsu | null } | 'fails') {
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
				...kitsuRef(KITSU_ID, 'A Series', 12),
				subtype: 'TV',
				status: 'finished'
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
		http.post(`${API_BASE}/api/availability/batch`, () =>
			HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
		),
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
			if (body.prefetch && body.episode) warmed.push({ episode: body.episode, readOut: !released });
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

/** Once the page is up with the read held and nothing else it asked is
 *  out, let the read land. */
async function readLandsLast() {
	await until(() => play() !== null && historyAsked, 'Play, the history asked');
	await fetches.settled('the page', {
		except: (f) => f.path.startsWith('/api/history/by-kitsu/')
	});
	release();
}

const ROW: HistoryRowByKitsu = {
	id: 'provider-9',
	ep_no: '5',
	title: 'A Series',
	kitsu_id: ''
};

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
	describe(`the show page's warm while its first history read is out, with the switch ${on ? 'on' : 'off'}`, () => {
		switchedFor(on);

		it('warms nothing until the read lands, then the episode Play goes to', async () => {
			open({ row: { ...ROW, kitsu_id: KITSU_ID } });
			await readLandsLast();
			await until(() => warmed.length > 0, 'a warm');
			expect(warmed.filter((w) => w.readOut)).toEqual([]);
			expect(warmed.map((w) => w.episode)).toEqual(['6']);
		});

		it('warms episode 1 once a read that fails is over', async () => {
			// A read that fails warms as for a show never watched, once it is
			// over.
			open('fails');
			await readLandsLast();
			await until(() => warmed.length > 0, 'a warm');
			expect(warmed.filter((w) => w.readOut)).toEqual([]);
			expect(warmed.map((w) => w.episode)).toEqual(['1']);
		});
	});
}
