// Acceptance: a tracker's sign-in renewed in the background does not
// load the Watch later row again.
//
// Home's Watch later row reads the lists of the trackers signed in, and
// its load hands the cards the backend has no verdict for to the warm,
// a walk of the video sources. A sign-in renewed (its token rotated, as
// any read with a token near expiry does) changes no list the row
// reads: the row is not loaded again for it, and nothing is warmed.
// Signing in to another tracker is a real change, and loads the row
// again.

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
import { accountStore } from '../../src/lib/account/store.svelte';
import { primaryAccountStore } from '../../src/lib/account/primary-store.svelte';
import type { ListEntry, PersistedAccount, Provider } from '../../src/lib/account/types';
import type { AvailabilityBatchResponse, KitsuAnimeRef } from '../../src/lib/api';

const TITLE = 'Planned Uncached';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

const account = (token: string): PersistedAccount => ({
	access_token: token,
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id: 'user-1',
	username: 'tester',
	avatar_url: null
});

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	accountStore.setConnected('anilist', account('first-bearer'));
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	vi.restoreAllMocks();
	if (app) unmount(app);
	app = null;
	target.remove();
	accountStore.setDisconnected('anilist');
	accountStore.setDisconnected('mal');
	primaryAccountStore.set(null);
});

async function settle(steps = 40) {
	for (let i = 0; i < steps; i++) await new Promise((r) => setTimeout(r, 5));
}

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}`);
}

/** The backend for a tracker list planning one show, `malId`, the
 *  availability cache has no verdict for (each case its own, as the
 *  warm's record of what it was handed lasts the session). Records the
 *  lists read and the warms. */
function serve(malId: number) {
	const reads: Provider[] = [];
	const warms: string[][] = [];
	const entry = (provider: Provider): ListEntry => ({
		provider,
		media_id: malId,
		mal_id: malId,
		status: 'planning',
		progress_episodes: 0,
		score_0_to_100: null,
		updated_at_epoch_s: 1_700_000_000,
		title: TITLE
	});
	server.use(
		...homeHandlers({}, [
			http.get(`${API_BASE}/api/account/list/:provider/cached`, ({ params }) => {
				const provider = String(params.provider) as Provider;
				reads.push(provider);
				return HttpResponse.json<ListEntry[]>([entry(provider)]);
			}),
			http.post(`${API_BASE}/api/kitsu/by-mal-ids`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([kitsuRef(String(malId), TITLE, 12)])
			),
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			),
			http.post(`${API_BASE}/api/availability/warm`, async ({ request }) => {
				const body = (await request.json()) as { items: { kitsu_id?: string }[] };
				warms.push(body.items.map((i) => i.kitsu_id ?? ''));
				// Accepted, as the backend answers: the warm runs behind it.
				return new HttpResponse(null, { status: 202 });
			})
		])
	);
	return { reads, warms };
}

/** Time moved past the warm's retry wait: a card still uncached when
 *  the row is loaded again would be warmed again. */
function pastRetryWait() {
	const now = Date.now();
	vi.spyOn(Date, 'now').mockImplementation(() => now + 10 * 60_000);
}

describe('Watch later row — a sign-in renewed', () => {
	it('loads nothing again, and warms nothing, when a token rotates', async () => {
		const backend = serve(4711);
		app = mount(HomePage, { target });
		await until(() => backend.warms.length === 1, 'the warm of the uncached card');
		await settle();
		const reads = backend.reads.length;
		pastRetryWait();
		// The same sign-in, renewed: a new token for the same account.
		accountStore.setConnected('anilist', account('rotated-bearer'));
		await settle();
		expect(backend.warms).toHaveLength(1);
		expect(backend.reads).toHaveLength(reads);
	});

	it('loads the row again when another tracker is signed in to', async () => {
		const backend = serve(4712);
		app = mount(HomePage, { target });
		await until(() => backend.warms.length === 1, 'the warm of the uncached card');
		await settle();
		accountStore.setConnected('mal', account('mal-bearer'));
		await until(() => backend.reads.includes('mal'), "the new tracker's list read");
	});
});

describe('Watch later row — the primary tracker', () => {
	it('loads the row again when the primary tracker changes', async () => {
		// The primary decides which tracker's entry leads where two
		// lists plan the same show: a row merged before the primary was
		// known is merged again once it is.
		accountStore.setConnected('mal', account('mal-bearer'));
		const backend = serve(4713);
		app = mount(HomePage, { target });
		await until(() => backend.warms.length === 1, 'the warm of the uncached card');
		await settle();
		const reads = backend.reads.length;
		primaryAccountStore.set('mal');
		await until(() => backend.reads.length > reads, 'the row loaded again');
	});
});
