// Acceptance: the detail page's episode grid draws a listed extra
// only where the backend reads its tag as an episode.
//
// The grid read a source's extra tags with parseFloat, which takes a
// leading number: a tag "7.5abc", a "7.5" wrapped in a byte-order mark,
// "0" and "-0.5" each drew a tile the steps route, reading the same
// tags, says is no episode. The backend's reading is the decided one
// (tests/fixtures/tag-numbers): a decimal numeral once Unicode's space
// is trimmed, so a tag beside U+0085 draws its tile. Both states of the
// video sources' switch read the tags alike.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams } from './page-state.svelte';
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

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	HistoryEntry,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { ShowOffer } from '../../src/lib/availability/offer';
import { availabilityAnswer } from '../answers';
const KITSU_ID = '42';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	(window as unknown as FlagsBridge).aniGui = undefined;
});

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };

function launchedWith(on: boolean) {
	(window as unknown as FlagsBridge).aniGui = { flags: { video_sources: on } };
}

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

/** The show, its check answered as the backend answers with the
 *  video sources' switch `on`: the sources' offer, or the count alone. */
function useShow(count: number, extras: string[], on: boolean) {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'Ongoing Show', count),
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: count,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<ShowOffer | AvailabilityResponse>(
				on
					? {
							available: true,
							episode_count: count,
							extra_episodes: extras,
							known_upto: count,
							also_playable: [],
							withheld: [],
							joined: [],
							pending: false,
							revision: `r${count}`
						}
					: availabilityAnswer({
							available: true,
							episode_count: count,
							extra_episodes: extras,
							episode_count_approximate: false
						})
			)
		),
		http.get(`${API_BASE}/api/history/by-kitsu/${KITSU_ID}`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.post(`${API_BASE}/api/history/by-kitsu`, () =>
			HttpResponse.json<Record<string, HistoryEntry | null>>({})
		),
		http.get(`${API_BASE}/api/watched-at`, () => HttpResponse.json<Record<string, number>>({}))
	);
}

const tile = (n: string) => target.querySelector(`li[data-ep-num="${n}"]`);

describe.each([false, true])('detail route, video sources on: %s', (on) => {
	it('draws no tile for a tag that names no episode', async () => {
		launchedWith(on);
		// Six episodes: a tile 8 could only come from reading `0x8`.
		useShow(6, ['\ufeff7.5', '7.5abc', '0', '-0.5', '0x8', '5.5'], on);
		app = mount(DetailPage, { target });
		await until(() => tile('5.5') !== null, 'the grid with its one real extra');
		expect(tile('7.5')).toBeNull();
		expect(tile('0')).toBeNull();
		expect(tile('-0.5')).toBeNull();
		expect(tile('8')).toBeNull();
		expect(tile('6')).not.toBeNull();
	});

	it("draws the tile of a tag in Unicode's space, U+0085 among it", async () => {
		launchedWith(on);
		useShow(12, ['7.5\u0085', '\u00853.5'], on);
		app = mount(DetailPage, { target });
		await until(() => tile('7.5') !== null, 'the 7.5 tile');
		expect(tile('3.5')).not.toBeNull();
	});
});
