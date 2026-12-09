// Acceptance: the player's episode strip draws, dimmed, the episodes
// an answer holds back, as the show's page does: with the video
// sources switched on, a source that did not answer a check again
// takes nothing it held out of the strip. The show has no episode
// count from the catalogue, and the catalogue lists only the episodes
// that play, so nothing but the answer keeps the others drawn. With
// the switch off the strip is drawn from the released answer as it
// always was.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { setParams, setUrl, page } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';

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
import { __resetApiBaseForTests } from '../../src/lib/api';
import { availabilityAnswer } from '../answers';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import type { ShowOffer } from '../../src/lib/availability/offer';

const KITSU_ID = '4013';
/** The episodes that play, and the only ones the catalogue lists. */
const PLAYS = 8;
/** As far as the source that did not answer was known to go. The
 *  strip shows five episodes a page: the one playing, eight, is on the
 *  page of six to ten, so every episode here is on it. */
const KEPT = 10;

function episodes(listed: number): KitsuEpisode[] {
	return Array.from({ length: listed }, (_, i) => ({
		id: `ep-${i + 1}`,
		number: i + 1,
		canonical_title: `Episode ${i + 1}`,
		thumbnail: null,
		synopsis: null,
		season_number: null,
		relative_number: i + 1,
		length: null,
		airdate: null
	}));
}

/** Eight play; nine to twelve exist and cannot be played now. */
function offer(): ShowOffer {
	return {
		available: true,
		episode_count: PLAYS,
		extra_episodes: [],
		known_upto: KEPT,
		also_playable: [],
		withheld: [{ from: PLAYS + 1, to: KEPT, reason: 'source_unreachable' }],
		resume: { episode: 1 },
		download: { from: 1, to: PLAYS },
		other_audio: { show: null, episode: null },
		pending: false,
		revision: 'r8'
	};
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

function useBackend(answer: () => ShowOffer | AvailabilityResponse, listed = PLAYS) {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/:id`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				// The catalogue gives the show no count.
				...kitsuRef(KITSU_ID, 'A Long Show', 0),
				episode_count: null,
				status: 'current'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/:id`, () =>
			HttpResponse.json<AiringStatus>({
				aired: null,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, ({ request }) => {
			const p = new URL(request.url).searchParams.get('page') ?? '1';
			return HttpResponse.json<KitsuEpisode[]>(p === '1' ? episodes(listed) : []);
		}),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<ShowOffer | AvailabilityResponse>(answer())
		),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
}

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	setParams({ id: KITSU_ID });
	setUrl(`/play/${KITSU_ID}`, { episode: String(PLAYS) });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
});

const tile = (n: number) =>
	target.querySelector<HTMLButtonElement>(`li[data-ep-num="${n}"] button`);
/** Whether the strip draws episode `n` held back, with its check again. */
const heldBack = (n: number) => tile(n)?.getAttribute('title') === m.detail_ep_recheck_idle();
const range = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("the player's strip, on a show with no count", () => {
	it('draws the episodes an answer holds back, dimmed', async () => {
		useBackend(offer);
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(heldBack(KEPT)).toBe(true), { timeout: 8000 });
		for (const n of range(PLAYS + 1, KEPT)) expect(heldBack(n), `episode ${n}`).toBe(true);
		expect(tile(PLAYS)).not.toBeNull();
		expect(heldBack(PLAYS)).toBe(false);
	});

	it('with the switch off, draws what the released answer has', async () => {
		useBackend(
			() =>
				availabilityAnswer({
					available: true,
					episode_count: PLAYS,
					extra_episodes: [],
					episode_count_approximate: false
				}),
			// The catalogue lists one episode past those that play: it is
			// drawn held back once the answer is read, and nothing past it
			// is.
			PLAYS + 1
		);
		app = mount(PlayRoute, { target });

		await vi.waitFor(() => expect(heldBack(PLAYS + 1)).toBe(true), { timeout: 8000 });
		expect(heldBack(PLAYS)).toBe(false);
		for (const n of range(PLAYS + 2, KEPT)) expect(tile(n), `episode ${n}`).toBeNull();
	});
});
