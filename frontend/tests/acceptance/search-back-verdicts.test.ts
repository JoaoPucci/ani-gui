// Acceptance: a search brought back on Back keeps its cards' verdicts
// in the video sources' mode. The page shows the saved results without
// running its filter again (search-back-restore.test.ts), so the
// verdicts are read again from what is kept, and a card known as "no"
// is marked as it was when the reader left. With the switch off the
// page is the released one: it reads nothing for the results it brings
// back.
//
// The page is left and brought back as SvelteKit does it (see
// search-back-restore.test.ts): capture the snapshot, keep it as JSON,
// unmount; then mount, restore, report the navigation.

import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { navigating, page, setQuery, setUrl } from './page-state.svelte';
import { afterRead, watchPageFetches } from './page-fetches';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	},
	get navigating() {
		return navigating;
	}
}));
vi.mock('$app/navigation', () => ({
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import { afterNavigate, beforeNavigate } from '$app/navigation';
import SearchPage from '../../src/routes/search/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';

import type {
	AvailabilityBatchResponse,
	AvailabilityResponse,
	Config,
	KitsuAnimeRef,
	KitsuSearchPage
} from '../../src/lib/api';
import { availabilityAnswer, configAnswer, kitsuRefAnswer } from '../answers';

const finished = (id: string): KitsuAnimeRef =>
	kitsuRefAnswer({ id, canonical_title: `Show ${id}`, status: 'finished', episode_count: 12 });

/** What the page asked of the backend, by route. */
const asked = { batch: 0, check: 0, search: 0 };

function handlers() {
	return [
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(configAnswer())),
		http.get(`${API_BASE}/api/kitsu/trending-anilist`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([])
		),
		http.get(`${API_BASE}/api/kitsu/top-rated`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		// Show 1 is kept as playable, show 2 as not carried.
		http.post(`${API_BASE}/api/availability/batch`, () => {
			asked.batch += 1;
			return HttpResponse.json<AvailabilityBatchResponse>({
				cached: { '1': true, '2': false },
				playable_episode_counts: {}
			});
		}),
		http.post(`${API_BASE}/api/availability`, () => {
			asked.check += 1;
			return HttpResponse.json<AvailabilityResponse>(availabilityAnswer({ available: true }));
		}),
		http.post(`${API_BASE}/api/kitsu/search/page`, () => {
			asked.search += 1;
			return HttpResponse.json<KitsuSearchPage>({
				hits: [finished('1'), finished('2')],
				next_offset: null
			});
		})
	];
}

/** An observer that never reports: no page loads by scrolling. */
class QuietObserver {
	observe() {}
	unobserve() {}
	disconnect() {}
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let fetches: ReturnType<typeof watchPageFetches>;
let savedObserver: unknown;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	asked.batch = 0;
	asked.check = 0;
	asked.search = 0;
	server.use(...handlers());
	fetches = watchPageFetches();
	savedObserver = globalThis.IntersectionObserver;
	globalThis.IntersectionObserver = QuietObserver as unknown as typeof IntersectionObserver;
	setUrl('/search');
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	globalThis.IntersectionObserver = savedObserver as typeof IntersectionObserver;
});

/** Open the window with the rollout switch `on` or off. */
function launchedWith(on: boolean) {
	(window as unknown as { aniGui?: unknown }).aniGui = { flags: { video_sources: on } };
	onTestFinished(() => {
		(window as unknown as { aniGui?: unknown }).aniGui = undefined;
	});
}

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

async function settle() {
	await fetches.settled('the page to settle');
	await afterRead();
}

const cards = () =>
	Array.from(target.querySelectorAll<HTMLElement>('li.card')).map((card) => ({
		id: card.dataset.cardId,
		verdict: card.dataset.verdict
	}));

function navigated(type: 'popstate' | 'link') {
	for (const [callback] of vi.mocked(afterNavigate).mock.calls) {
		(callback as (nav: unknown) => void)({ type, from: null, to: { url: page.url } });
	}
}

function mountSearch() {
	vi.mocked(afterNavigate).mockClear();
	vi.mocked(beforeNavigate).mockClear();
	app = mount(SearchPage, { target });
}

type SnapshotCarrier = { snapshot: { capture: () => unknown; restore: (v: unknown) => void } };

function leave(): unknown {
	const kept = JSON.parse(JSON.stringify((app as unknown as SnapshotCarrier).snapshot.capture()));
	unmount(app!);
	app = null;
	return kept;
}

function comeBack(kept: unknown) {
	mountSearch();
	(app as unknown as SnapshotCarrier).snapshot.restore(kept);
	navigated('popstate');
}

describe("back to a search, its cards' verdicts", () => {
	it('are read again from what is kept in the video sources mode', async () => {
		launchedWith(true);
		setQuery('kept');
		mountSearch();
		navigated('link');
		await until(
			() => cards().every((c) => c.verdict !== undefined) && cards().length === 2,
			'the verdicts'
		);
		await settle();
		const kept = leave();
		asked.batch = 0;

		comeBack(kept);
		await until(() => cards().length === 2, 'the results brought back');
		await until(() => cards().every((c) => c.verdict !== undefined), 'the verdicts brought back');
		await settle();
		expect(cards()).toEqual([
			{ id: '1', verdict: 'yes' },
			{ id: '2', verdict: 'no' }
		]);
		// What is kept, read once per audio: the subtitles, then the dub
		// of the show they do not show.
		expect(asked.batch, 'what is kept, read once per audio').toBe(2);
		expect(asked.check, 'no card was checked').toBe(0);
		expect(asked.search, 'Kitsu was asked once, before leaving').toBe(1);
	});

	it('are not read with the switch off: the released page brings its results back as they were', async () => {
		launchedWith(false);
		setQuery('kept');
		mountSearch();
		navigated('link');
		await until(() => cards().length === 1, 'the released results');
		await settle();
		const kept = leave();
		asked.batch = 0;

		comeBack(kept);
		await until(() => cards().length === 1, 'the results brought back');
		await settle();
		expect(cards()).toEqual([{ id: '1', verdict: undefined }]);
		expect(asked.batch, 'nothing read for the results brought back').toBe(0);
	});
});
