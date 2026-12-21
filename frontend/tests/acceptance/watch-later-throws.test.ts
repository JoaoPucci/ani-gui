// Acceptance: Home's Watch later row settles when a step of its load or
// refresh throws.
//
// The page starts the row's loads and refreshes without holding their
// promise. A freshness check that threw after the first load landed
// was taken for a failed load: the row's line said the read failed, and
// nothing was logged. A refresh whose pull of a list threw skipped the
// read again and rejected unhandled. Each case breaks one step and asks
// that the row says what it really did, the throw is logged once, and
// nothing escapes.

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
const broken = vi.hoisted(() => ({
	stale: null as Error | null,
	bearer: null as Error | null
}));
vi.mock('$lib/account/watch-later-refresh', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/account/watch-later-refresh')>();
	return {
		...real,
		isWatchLaterStale: (...a: Parameters<typeof real.isWatchLaterStale>) => {
			const thrown = broken.stale;
			broken.stale = null;
			if (thrown) throw thrown;
			return real.isWatchLaterStale(...a);
		}
	};
});
vi.mock('$lib/account/fresh-bearer', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/account/fresh-bearer')>();
	return {
		...real,
		freshBearerFor: (...a: Parameters<typeof real.freshBearerFor>) => {
			const thrown = broken.bearer;
			broken.bearer = null;
			return thrown ? Promise.reject(thrown) : real.freshBearerFor(...a);
		}
	};
});

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { accountStore } from '../../src/lib/account/store.svelte';
import { m } from '../../src/lib/paraglide/messages';
import type { ListEntry } from '../../src/lib/account/types';
import type { AvailabilityBatchResponse, KitsuAnimeRef } from '../../src/lib/api';

const PLANNED: ListEntry = {
	provider: 'anilist',
	media_id: 11,
	mal_id: 11,
	status: 'planning',
	progress_episodes: 0,
	score_0_to_100: null,
	updated_at_epoch_s: 1_700_000_000,
	title: 'Planned Show'
};

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let escaped: unknown[];
const note = (e: unknown) => escaped.push(e);
let cachedReads = 0;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	broken.stale = null;
	broken.bearer = null;
	escaped = [];
	cachedReads = 0;
	process.on('unhandledRejection', note);
	accountStore.setConnected('anilist', {
		access_token: 'test-bearer',
		refresh_token: null,
		expires_at_epoch_s: 4_000_000_000,
		user_id: 'user-1',
		username: 'tester',
		avatar_url: null
	});
	server.use(
		...homeHandlers({}, [
			http.get(`${API_BASE}/api/account/list/anilist/cached`, () => {
				cachedReads += 1;
				return HttpResponse.json<ListEntry[]>([PLANNED]);
			}),
			http.post(`${API_BASE}/api/account/list/anilist`, () =>
				HttpResponse.json<ListEntry[]>([PLANNED])
			),
			http.post(`${API_BASE}/api/kitsu/by-mal-ids`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('11', 'Planned Show', 12)])
			),
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			)
		])
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	process.off('unhandledRejection', note);
	if (app) unmount(app);
	app = null;
	target.remove();
	accountStore.setDisconnected('anilist');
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
const card = () =>
	Array.from(target.querySelectorAll('.poster-card .card-title')).some(
		(el) => el.textContent?.trim() === 'Planned Show'
	);
const refreshButton = () =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find(
		(b) =>
			b.getAttribute('aria-label') === m.account_watch_later_refresh_action() ||
			b.textContent?.trim() === m.account_watch_later_refresh_action()
	) ?? null;
const logsOf = (logged: { mock: { calls: unknown[][] } }, thrown: Error) =>
	logged.mock.calls.filter((call) => call.includes(thrown));

describe("Home's Watch later row — a step that throws", () => {
	it('keeps a landed first load when its freshness check throws, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the freshness check threw');
		broken.stale = thrown;
		app = mount(HomePage, { target });
		await until(card, 'the planned card');
		await until(() => logsOf(logged, thrown).length > 0, 'the throw logged');
		await new Promise((r) => setTimeout(r, 50));
		expect(target.textContent).not.toContain(m.account_watch_later_failed());
		expect(logsOf(logged, thrown)).toHaveLength(1);
		expect(escaped).toEqual([]);
	});

	it('reads the row again and lets the refresh go when a pull throws, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		// Fresh pulls: the first load asks for no refresh of its own.
		window.localStorage.setItem('aniGui:watchLater:lastRefresh:anilist', String(Date.now()));
		app = mount(HomePage, { target });
		await until(card, 'the planned card');
		await until(() => refreshButton() !== null, 'the refresh button');
		const before = cachedReads;
		const thrown = new Error('the bearer threw');
		broken.bearer = thrown;
		refreshButton()!.click();
		await until(() => cachedReads > before, 'the row read again');
		await until(() => refreshButton()?.getAttribute('aria-busy') !== 'true', 'the refresh over');
		await new Promise((r) => setTimeout(r, 50));
		expect(logsOf(logged, thrown)).toHaveLength(1);
		expect(escaped).toEqual([]);
	});
});
