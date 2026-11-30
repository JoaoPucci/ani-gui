// Acceptance: a show's extras hide while hianime, the only source that
// can play them, is refusing, and come back once it answers again.
//
// The availability answer says so (`extras_unreachable`): the extras
// stay saved and are still in the answer, but a tile for one would only
// fail. The regular episodes are untouched either way.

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
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

/** How many availability answers the page has been sent. */
let answered = 0;

function useShow(unreachable: boolean) {
	answered = 0;
	const answer = {
		...availabilityAnswer({
			available: true,
			episode_count: 24,
			extra_episodes: ['12.5'],
			episode_count_approximate: false
		}),
		extras_unreachable: unreachable
	} as AvailabilityResponse;
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'Finished Show', 24),
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: 24,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () => {
			answered += 1;
			return HttpResponse.json<AvailabilityResponse>(answer);
		}),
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

/** Wait until the page has its availability answer: the regular
 *  tiles are there and the answer has been sent and applied. */
async function settled() {
	await until(() => target.querySelector('li[data-ep-num="12"]') !== null, 'the grid');
	await until(() => answered > 0, 'the availability answer');
	await new Promise((r) => setTimeout(r, 100));
}

describe('detail route — extras while hianime refuses', () => {
	it('hides the extra tile and keeps every regular one', async () => {
		useShow(true);
		app = mount(DetailPage, { target });
		await settled();
		expect(target.querySelector('li[data-ep-num="12.5"]')).toBeNull();
		for (const n of ['1', '2', '12']) {
			expect(target.querySelector(`li[data-ep-num="${n}"]`)).not.toBeNull();
		}
	});

	it('shows the extra tile again once hianime answers', async () => {
		useShow(true);
		app = mount(DetailPage, { target });
		await settled();
		expect(target.querySelector('li[data-ep-num="12.5"]')).toBeNull();
		unmount(app);
		app = null;
		// The next open asks again, and the breaker has closed.
		useShow(false);
		app = mount(DetailPage, { target });
		await until(
			() => target.querySelector('li[data-ep-num="12.5"]') !== null,
			'the 12.5 tile back'
		);
	});
});

describe('detail route — extras read while the page is open', () => {
	it('shows the extra tile once the read the first answer was waiting on lands', async () => {
		// The first answer's extras are still being read from hianime;
		// the page asks again and draws them when they are, without being
		// opened again.
		useShow(false);
		let asked = 0;
		server.use(
			http.post(`${API_BASE}/api/availability`, () => {
				asked += 1;
				answered += 1;
				const read = asked > 1;
				return HttpResponse.json<AvailabilityResponse>({
					...availabilityAnswer({
						available: true,
						episode_count: 24,
						extra_episodes: read ? ['12.5'] : [],
						episode_count_approximate: false
					}),
					...(read ? {} : { extras_unread: true })
				});
			})
		);
		app = mount(DetailPage, { target });
		await settled();
		expect(target.querySelector('li[data-ep-num="12.5"]')).toBeNull();
		await until(
			() => target.querySelector('li[data-ep-num="12.5"]') !== null,
			'the 12.5 tile once read',
			15000
		);
	}, 20000);
});
