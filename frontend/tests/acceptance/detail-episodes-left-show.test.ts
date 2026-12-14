// Acceptance: an episode page read for a show the viewer has left
// changes nothing on the next show's page.
//
// A read is passed through its visit's `keep`, which settles only while
// the visit lasts. That covers a read still out when the viewer leaves.
// It does not cover a read that answered a moment before: `keep` has
// already resolved, and the page's code after its `await` is queued.
// If the show changes in between, that code runs for the show the
// viewer left — it drew that show's episodes on the next show's page,
// and cleared the loading flag the next show's own read had set.
//
// The window is a few microtasks wide, so the scenario opens it on
// purpose: `keep` is wrapped so that, the moment it resolves the first
// show's episode read, it moves the page to the second show and runs
// Svelte's effects at once (`flushSync`), before the first read's
// continuation gets to run.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { flushSync, mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';

/** Run once, right after `keep` resolves an episode-page read. */
const between = vi.hoisted(() => ({ run: null as null | (() => void) }));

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
vi.mock('$lib/navigation/visit', async (importOriginal) => {
	const real = await importOriginal<typeof import('../../src/lib/navigation/visit')>();
	// An episode page's read settles to the settled results of its
	// Kitsu pages. A list of shows carries a `status` too, so the shape
	// is checked whole: a settled result has a value or a reason.
	const isSettled = (r: unknown) =>
		typeof r === 'object' &&
		r !== null &&
		'status' in r &&
		((r.status === 'fulfilled' && 'value' in r) || (r.status === 'rejected' && 'reason' in r));
	const isEpisodeRead = (value: unknown) =>
		Array.isArray(value) && value.length > 0 && value.every(isSettled);
	return {
		...real,
		beginVisit: () => {
			const visit = real.beginVisit();
			return {
				get signal() {
					return visit.signal;
				},
				get ended() {
					return visit.ended;
				},
				end: visit.end,
				keep: <T>(read: Promise<T>) =>
					new Promise<T>((resolve, reject) => {
						visit.keep(read).then((value) => {
							resolve(value);
							const run = between.run;
							if (run && isEpisodeRead(value)) {
								between.run = null;
								run();
							}
						}, reject);
					})
			};
		}
	};
});

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';

import type { AvailabilityResponse, Config, KitsuAnimeRef, KitsuEpisode } from '../../src/lib/api';
import { availabilityAnswer } from '../answers';

const LEFT = '41381';
const NEXT = '41382';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	setUrl(`/anime/${LEFT}`);
	setParams({ id: LEFT });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	between.run = null;
	if (app) unmount(app);
	app = null;
	target.remove();
	setUrl('/search');
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

function episodes(show: string): KitsuEpisode[] {
	return Array.from({ length: 12 }, (_, k) => ({
		id: `${show}-ep-${k + 1}`,
		number: k + 1,
		relative_number: k + 1,
		season_number: 1,
		canonical_title: `${show} title ${k + 1}`,
		synopsis: null,
		airdate: '2020-01-01',
		length: 24,
		thumbnail: null
	})) as KitsuEpisode[];
}

describe('detail route — an episode read for a show the viewer left', () => {
	it("draws nothing on the next show's page, which waits for its own read", async () => {
		let releaseNext: () => void = () => {};
		const nextHeld = new Promise<void>((r) => (releaseNext = r));
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.get(`${API_BASE}/api/kitsu/anime/:id`, ({ params }) =>
				HttpResponse.json<KitsuAnimeRef>(kitsuRef(String(params.id), `Show ${params.id}`, 12))
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, async ({ params }) => {
				if (params.id === NEXT) await nextHeld;
				return HttpResponse.json<KitsuEpisode[]>(episodes(String(params.id)));
			}),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: 12, extra_episodes: [] })
				)
			)
		);
		between.run = () => {
			setUrl(`/anime/${NEXT}`);
			setParams({ id: NEXT });
			flushSync();
		};

		app = mount(DetailPage, { target });
		await until(() => target.textContent?.includes(`Show ${NEXT}`) ?? false, 'the next show');
		await settle(100);

		// The next show's read is held: its page shows the placeholder,
		// not the left show's episodes.
		expect(target.textContent).not.toContain(`${LEFT} title`);
		expect(target.querySelector('.ep-tile-skel')).not.toBeNull();

		releaseNext();
		await until(
			() => target.textContent?.includes(`${NEXT} title 1`) ?? false,
			"the next show's episodes"
		);
		expect(target.textContent).not.toContain(`${LEFT} title`);
	});
});
