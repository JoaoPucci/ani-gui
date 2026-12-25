// Acceptance: Home asks the backend once, as its history loads, to warm
// the whole Continue strip's stills and banners — the Kitsu ids its
// rows recorded, in strip order — instead of leaving each card to ask
// AniList on its own as its row becomes ready. The rows that recorded
// no id are matched by title, and once every row's match has landed
// Home hands the backend the shows those rows matched, for the read
// their card checks make (POST /api/availability/seed): their stills
// and banners are left to the cards, as before.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';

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

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';

import type { KitsuAnimeRef, KitsuEpisode } from '../../src/lib/api';

const ROWS = [
	{ ep_no: '3', id: 'listing:show-a-1', title: 'Show A', kitsu_id: '101' },
	{ ep_no: '1', id: 'listing:show-b-2', title: 'Show B' },
	{ ep_no: '5', id: 'listing:show-c-3', title: 'Show C', kitsu_id: '103' }
];

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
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

describe("Home's Continue strip", () => {
	it('asks the backend once to warm the recorded shows, before any card asks for its episodes', async () => {
		const order: string[] = [];
		const warms: unknown[] = [];
		server.use(
			...homeHandlers({ history: ROWS }, [
				http.post(`${API_BASE}/api/continue/warm`, async ({ request }) => {
					order.push('warm');
					warms.push(await request.json());
					return new HttpResponse(null, { status: 204 });
				}),
				http.get(`${API_BASE}/api/kitsu/anime/:id`, ({ params }) =>
					HttpResponse.json<KitsuAnimeRef>(kitsuRef(String(params.id), `Show ${params.id}`, 12))
				),
				http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => {
					order.push('episodes');
					return HttpResponse.json<KitsuEpisode[]>([]);
				}),
				http.post(`${API_BASE}/api/kitsu/search`, () =>
					HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('102', 'Show B', 12)])
				)
			])
		);
		app = mount(HomePage, { target });
		await until(() => warms.length > 0, 'the strip warm');
		await until(() => order.includes('episodes'), "a card's episodes");
		expect(warms[0]).toEqual({ kitsu_ids: ['101', '103'] });
		expect(order[0]).toBe('warm');
	});

	it('seeds the shows the rows matched by title, once their matches land, and warms nothing more', async () => {
		const warms: unknown[] = [];
		const seeds: unknown[] = [];
		let searched = false;
		server.use(
			...homeHandlers(
				{ history: [...ROWS, { ep_no: '2', id: 'listing:show-d-4', title: 'Show D' }] },
				[
					http.post(`${API_BASE}/api/continue/warm`, async ({ request }) => {
						warms.push(await request.json());
						return new HttpResponse(null, { status: 204 });
					}),
					http.post(`${API_BASE}/api/availability/seed`, async ({ request }) => {
						seeds.push(await request.json());
						return new HttpResponse(null, { status: 204 });
					}),
					http.get(`${API_BASE}/api/kitsu/anime/:id`, ({ params }) =>
						HttpResponse.json<KitsuAnimeRef>(kitsuRef(String(params.id), `Show ${params.id}`, 12))
					),
					http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
						HttpResponse.json<KitsuEpisode[]>([])
					),
					http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
						searched = true;
						const { query } = (await request.json()) as { query: string };
						const id = query.includes('Show D') ? '104' : '102';
						return HttpResponse.json<KitsuAnimeRef[]>([kitsuRef(id, query, 12)]);
					})
				]
			)
		);
		app = mount(HomePage, { target });
		await until(() => seeds.length >= 1, 'the seed of the title-matched rows');
		expect(searched).toBe(true);
		expect(seeds).toEqual([{ kitsu_ids: ['102', '104'] }]);
		// Nothing more is asked once the seed has gone.
		await new Promise((r) => setTimeout(r, 300));
		expect(seeds).toHaveLength(1);
		expect(warms).toEqual([{ kitsu_ids: ['101', '103'] }]);
	});
});
