// Home left while a Continue row is still being worked out: what lands
// after reads nothing of the page that is gone. A `$derived` read once
// its component is destroyed hands back its last value and Svelte warns
// `derived_inert`, which the packaged e2e fails on (docs/testing.md).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, flushSync } from 'svelte';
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
	afterNavigate: () => {},
	beforeNavigate: () => {},
	onNavigate: () => {},
	invalidateAll: vi.fn(async () => {})
}));

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { __resetLaunchSiteForTests } from '../../src/lib/history/site-wait.svelte';
import type { AvailabilityBatchResponse, HistoryNumber, KitsuAnimeRef } from '../../src/lib/api';

const SHOW = 'Cowboy Bebop';
const OTHER = 'Trigun';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	__resetLaunchSiteForTests();
	window.localStorage.clear();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	window.localStorage.clear();
	vi.restoreAllMocks();
});

/** A gate the test opens by hand. */
function gate() {
	let open!: () => void;
	const opened = new Promise<void>((r) => (open = r));
	return { opened, open };
}

/** The `derived_inert` warnings Svelte gave. */
function inertReads(warn: ReturnType<typeof vi.spyOn>): unknown[][] {
	return warn.mock.calls.filter((args: unknown[]) =>
		args.some((a) => String(a).includes('derived_inert'))
	);
}

describe('Home left while a Continue row is being worked out', () => {
	it("reads nothing of the page once the row's reads, kept counts and check answer after", async () => {
		const warn = vi.spyOn(console, 'warn');
		// What the rows ask after their match is held until Home is gone.
		const after = gate();
		let numbered = 0;
		server.use(
			...homeHandlers(
				{
					history: [
						{ ep_no: '4', id: 'row-1', title: SHOW },
						{ ep_no: '2', id: 'row-2', title: OTHER }
					],
					mode: 'sub'
				},
				[
					http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
						const { query } = (await request.json()) as { query?: string };
						return HttpResponse.json<KitsuAnimeRef[]>([
							query === OTHER ? kitsuRef('2', OTHER, 26) : kitsuRef('1', SHOW, 26)
						]);
					}),
					http.get(`${API_BASE}/api/history/:id/number`, async () => {
						numbered += 1;
						await after.opened;
						return HttpResponse.json<HistoryNumber | null>(null);
					}),
					http.post(`${API_BASE}/api/availability/batch`, async () => {
						await after.opened;
						return HttpResponse.json<AvailabilityBatchResponse>({
							cached: {},
							playable_episode_counts: {}
						});
					}),
					http.post(`${API_BASE}/api/availability`, async () => {
						await after.opened;
						return new HttpResponse(null, { status: 503 });
					})
				]
			)
		);
		app = mount(HomePage, { target });
		// Both rows matched, and each one's own read out.
		await vi.waitFor(() => expect(numbered).toBe(2));
		unmount(app);
		app = null;
		after.open();
		// Let every answer held back land, and what it sets off run.
		for (let i = 0; i < 20; i++) {
			await new Promise((r) => setTimeout(r, 10));
			flushSync();
		}
		expect(inertReads(warn)).toEqual([]);
	});
});
