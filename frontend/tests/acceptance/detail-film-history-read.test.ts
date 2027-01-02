// Acceptance: a film's Play while the show page reads its history. The
// button reads a plain, busy Play until the history is in, as a
// series' does, so it never says "Watch" and then something else: a
// film never watched then reads Watch, one watched to the end Watch
// again, one left part-way Continue. A history read that fails reads
// as none found, as a series' does: Watch.
//
// Every case runs with the video sources' switch off and on.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';

// Every message reads as its own key, so a case tells which label the
// button chose.
vi.mock('$lib/paraglide/messages', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/paraglide/messages')>();
	const keyed = Object.fromEntries(Object.keys(real.m).map((key) => [key, () => key]));
	return { ...keyed, m: keyed };
});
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
import { savePosition } from '../../src/lib/play/watch-position';
import type {
	AvailabilityBatchResponse,
	AvailabilityResponse,
	Config,
	HistoryEntry,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';

const KITSU_ID = '43';
const TITLE = 'A Film';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let release: () => void = () => {};
/** Whether the page has asked for the film's history row. */
let historyAsked = false;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	historyAsked = false;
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

/** What the film's history read answers, once released. */
type Read = { row: HistoryRowByKitsu | null } | 'fails';

/** Mount the film's page, its history read held until `release`. */
function openFilm(read: Read) {
	const held = new Promise<void>((r) => (release = r));
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, 1),
				subtype: 'movie',
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 1,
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
			HttpResponse.json<HistoryNumber | null>({ ep_no: '1' })
		),
		http.get(`${API_BASE}/api/watched-at`, () => HttpResponse.json<Record<string, number>>({}))
	);
	setParams({ id: KITSU_ID });
	app = mount(DetailPage, { target });
}

const play = () => target.querySelector<HTMLButtonElement>('.actions button.btn-glass');

/** The words the button reads: its label's key. */
const words = () => play()?.textContent?.replace('▸', '').trim() ?? null;

/** Hold the read; the button reads a plain, busy Play, naming no film
 *  label, for as long as it is held. Then release it. */
async function heldThenReleased() {
	// The page is up and has asked for the history, which is held.
	await until(() => play() !== null && historyAsked, 'the Play button, the history asked');
	expect(words()).toBe(m.detail_play_button_play());
	expect(play()!.getAttribute('aria-busy')).toBe('true');
	release();
}

const ROW: HistoryRowByKitsu = { id: 'provider-9', ep_no: '1', title: TITLE, kitsu_id: KITSU_ID };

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
	describe(`a film's Play while its history is read, with the switch ${on ? 'on' : 'off'}`, () => {
		switchedFor(on);

		it('reads a plain, busy Play, then Watch for a film never watched', async () => {
			openFilm({ row: null });
			await heldThenReleased();
			await until(() => words() === m.detail_play_button_watch(), 'Watch');
			expect(play()!.getAttribute('aria-busy')).toBeNull();
		});

		it('reads a plain, busy Play, then Watch again for a film watched to the end', async () => {
			openFilm({ row: ROW });
			await heldThenReleased();
			await until(() => words() === m.detail_play_button_watch_again(), 'Watch again');
			expect(play()!.getAttribute('aria-busy')).toBeNull();
		});

		it('reads a plain, busy Play, then Continue for a film left part-way', async () => {
			savePosition(KITSU_ID, 1, 2400, 6000);
			openFilm({ row: ROW });
			await heldThenReleased();
			await until(() => words() === m.detail_play_button_continue(), 'Continue');
			expect(play()!.getAttribute('aria-busy')).toBeNull();
		});

		it('reads a plain, busy Play, then Watch when the history could not be read', async () => {
			openFilm('fails');
			await heldThenReleased();
			await until(() => words() === m.detail_play_button_watch(), 'Watch');
			expect(play()!.getAttribute('aria-busy')).toBeNull();
		});
	});
}
