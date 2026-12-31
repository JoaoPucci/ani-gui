// Acceptance: a next page whose hand-off to the page throws says it
// failed, and its Try again loads it.
//
// The search runner hands each step of a page to the search page: the
// phase it is in, the cards, whether it is busy. Nobody holds the
// promise of a next page, so a hand-off that throws as the page starts
// loading was nobody's to catch and left the page loading for good.
// The case breaks that hand-off once, for the second page, after the
// page has been told it loads (where a throw in the page's own handler
// would land). It asks that the page shows the failed-page line with
// its Try again, that the throw is logged once and escapes nowhere,
// and that pressing Try again loads the second page below the first.
// With the switch on or off: the switch picks the filter a page goes
// through, and the retry goes through it, so show 4, which the
// sources answer "no" for, is marked in the video sources' mode and
// left out of the released page.

import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, tick, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { navigating, page, setQuery } from './page-state.svelte';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	},
	get navigating() {
		return navigating;
	}
}));
/** The hand-off to break: armed, the next time the runner tells the
 *  page a page is loading, the page is told and the hand-off then
 *  throws `thrown`, once. */
const broken = vi.hoisted(() => ({ loadingMore: null as Error | null }));
vi.mock('$lib/search/run-search', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/search/run-search')>();
	return {
		...real,
		createSearchRunner: (deps: Parameters<typeof real.createSearchRunner>[0]) =>
			real.createSearchRunner({
				...deps,
				onPhase: (p) => {
					deps.onPhase(p);
					const thrown = broken.loadingMore;
					if (thrown && p.kind === 'loading-more') {
						broken.loadingMore = null;
						throw thrown;
					}
				}
			})
	};
});

import SearchPage from '../../src/routes/search/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';

import type {
	AvailabilityArgs,
	AvailabilityBatchResponse,
	AvailabilityResponse,
	Config,
	KitsuAnimeRef,
	KitsuSearchPage
} from '../../src/lib/api';
import { availabilityAnswer, configAnswer, kitsuRefAnswer } from '../answers';

const finished = (id: string): KitsuAnimeRef =>
	kitsuRefAnswer({ id, canonical_title: `Show ${id}`, status: 'finished', episode_count: 12 });

/** The observers the page made, and a way to bring the marker under
 *  the grid into reach. */
const observers = new Set<{ cb: IntersectionObserverCallback; targets: Set<Element> }>();
class ReachObserver {
	private entry: { cb: IntersectionObserverCallback; targets: Set<Element> };
	constructor(cb: IntersectionObserverCallback) {
		this.entry = { cb, targets: new Set() };
		observers.add(this.entry);
	}
	observe(el: Element) {
		this.entry.targets.add(el);
	}
	unobserve(el: Element) {
		this.entry.targets.delete(el);
	}
	disconnect() {
		observers.delete(this.entry);
	}
}

function reachBottom() {
	for (const o of [...observers]) {
		const entries = [...o.targets].map(
			(target) =>
				({ target, isIntersecting: true, time: performance.now() }) as IntersectionObserverEntry
		);
		o.cb(entries, {} as IntersectionObserver);
	}
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let savedObserver: unknown;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	broken.loadingMore = null;
	savedObserver = globalThis.IntersectionObserver;
	globalThis.IntersectionObserver = ReachObserver as unknown as typeof IntersectionObserver;
	observers.clear();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	globalThis.IntersectionObserver = savedObserver as typeof IntersectionObserver;
	vi.restoreAllMocks();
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

const screen = () => target.textContent ?? '';
const order = () =>
	Array.from(target.querySelectorAll<HTMLElement>('li.card')).map((c) => c.dataset.cardId);
const verdictOf = (id: string) =>
	target.querySelector<HTMLElement>(`li.card[data-card-id="${id}"]`)?.dataset.verdict;
const pagingPhase = () => target.querySelector('.folio')?.getAttribute('data-phase') ?? null;
const buttonNamed = (name: string) =>
	[...target.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) ?? null;

/** Two pages, every show but 4 kept as playable; every check "yes"
 *  but show 4's, which is "no". */
function backend() {
	const offsets: number[] = [];
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(configAnswer())),
		http.get(`${API_BASE}/api/kitsu/trending-anilist`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([])
		),
		http.get(`${API_BASE}/api/kitsu/top-rated`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability/batch`, async ({ request }) => {
			const { kitsu_ids } = (await request.json()) as { kitsu_ids: string[] };
			return HttpResponse.json<AvailabilityBatchResponse>({
				cached: Object.fromEntries(kitsu_ids.filter((id) => id !== '4').map((id) => [id, true])),
				playable_episode_counts: {}
			});
		}),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const { kitsu_id } = (await request.json()) as AvailabilityArgs;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({ available: kitsu_id !== '4' })
			);
		}),
		http.post(`${API_BASE}/api/kitsu/search/page`, async ({ request }) => {
			const { offset } = (await request.json()) as { offset: number };
			offsets.push(offset);
			return HttpResponse.json<KitsuSearchPage>(
				offset === 0
					? { hits: [finished('1'), finished('2')], next_offset: 20 }
					: { hits: [finished('3'), finished('4')], next_offset: null }
			);
		})
	);
	return { offsets };
}

describe('/search, a next page whose hand-off throws', () => {
	for (const on of [true, false]) {
		it(`says it failed and Try again loads it, the switch ${on ? 'on' : 'off'}`, async () => {
			launchedWith(on);
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const escaped: unknown[] = [];
			const note = (e: unknown) => escaped.push(e);
			process.on('unhandledRejection', note);
			onTestFinished(() => {
				process.off('unhandledRejection', note);
			});
			const { offsets } = backend();
			setQuery('show');
			app = mount(SearchPage, { target });

			await until(() => pagingPhase() === 'idle', 'page 1 to settle with more behind it');
			expect(order()).toEqual(['1', '2']);

			// The second page's hand-off throws as it starts loading.
			const thrown = new Error('telling the page it loads threw');
			broken.loadingMore = thrown;
			await tick();
			reachBottom();

			await until(() => screen().includes(m.search_paging_failed()), 'the failed-page line');
			expect(pagingPhase()).toBe('failed');
			// What was shown stays, and nothing was asked of Kitsu: the
			// page failed before its read left.
			expect(order()).toEqual(['1', '2']);
			expect(offsets).toEqual([0]);
			expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
			expect(escaped).toEqual([]);

			const retry = buttonNamed(m.search_paging_retry());
			expect(retry).not.toBeNull();
			expect(retry!.getAttribute('aria-disabled')).not.toBe('true');
			retry!.click();

			await until(() => pagingPhase() === 'end', 'the retried page to end the search');
			expect(offsets).toEqual([0, 20]);
			expect(screen()).not.toContain(m.search_paging_failed());
			expect(buttonNamed(m.search_paging_retry())).toBeNull();
			expect(escaped).toEqual([]);
			// The retried page went through the switch's filter: in the
			// video sources' mode show 4 is marked "no" below page 1, and
			// the released page leaves it out and draws no verdict.
			await until(() => (on ? verdictOf('4') === 'no' : !order().includes('4')), 'show 4 answered');
			expect(order()).toEqual(on ? ['1', '2', '3', '4'] : ['1', '2', '3']);
			const carried = [...target.querySelectorAll<HTMLElement>('li.card')].map(
				(c) => c.dataset.verdict
			);
			expect(carried).toEqual(on ? ['yes', 'yes', 'yes', 'no'] : [undefined, undefined, undefined]);
		});
	}
});
