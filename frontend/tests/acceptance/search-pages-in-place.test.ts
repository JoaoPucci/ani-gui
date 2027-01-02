// Acceptance: a search two pages deep keeps the first page where it
// stands when a late "no" lands on it, after the second has loaded or
// while the second is still loading.
//
// In the video sources' mode a card the sources answer "no" for is
// marked where it stands: the second page's "no" and the first page's
// late one both leave every card in its place, and the second page's
// cards follow the first page's. With the switch off the page is the
// released one: each "no" removes its card, what stays keeps its
// order, and the second page still follows the first.
//
// The next page loads as the reader reaches the bottom of the grid;
// happy-dom has no layout, so an observer stand-in reports the marker
// under the grid in reach when the case says so.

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

/** The first page: show 2's check is held, and answers "no" late. */
const FIRST = [finished('1'), finished('2'), finished('3')];
/** The second page: the sources answer "no" for show 5. */
const SECOND = [finished('4'), finished('5')];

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

const cards = () => Array.from(target.querySelectorAll<HTMLElement>('li.card'));
const order = () => cards().map((card) => card.dataset.cardId);
/** The shows drawn, a loading page's placeholders left out. */
const shown = () => order().filter((id) => id !== undefined);
const verdicts = () =>
	Object.fromEntries(cards().map((card) => [card.dataset.cardId, card.dataset.verdict]));
const card = (id: string) => target.querySelector<HTMLElement>(`li.card[data-card-id="${id}"]`);
/** Drawn as a card no source has: dimmed, its line led by the words. */
const marked = (id: string) =>
	card(id)?.classList.contains('card-no-video') === true &&
	(card(id)?.querySelector('.card-meta')?.textContent ?? '').includes(m.search_card_no_video());
const pagingPhase = () => target.querySelector('.folio')?.getAttribute('data-phase') ?? null;

/** Every card id that was ever drawn, from the moment it is called. */
function drawnFromNow() {
	const drawn = new Set(order());
	const watch = new MutationObserver(() => order().forEach((id) => drawn.add(id!)));
	watch.observe(target, { childList: true, subtree: true });
	onTestFinished(() => watch.disconnect());
	return drawn;
}

/** A gate a handler waits on until `open` is called. */
function gate() {
	let open: () => void = () => {};
	const shut = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { shut, open: () => open() };
}

/** The page's backend: two pages, nothing kept, each show checked;
 *  show 2's checks held until `release`, show 2 and show 5 answered
 *  "no", the rest "yes". With `holdSecond`, Kitsu's answer for the
 *  second page waits for `freeSecond`. */
function backend({ holdSecond = false } = {}) {
	const second = gate();
	if (!holdSecond) second.open();
	const check = gate();
	const held = check.shut;
	const release = check.open;
	const offsets: number[] = [];
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(configAnswer())),
		http.get(`${API_BASE}/api/kitsu/trending-anilist`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([])
		),
		http.get(`${API_BASE}/api/kitsu/top-rated`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability/batch`, () =>
			HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
		),
		http.post(`${API_BASE}/api/kitsu/search/page`, async ({ request }) => {
			const { offset } = (await request.json()) as { offset: number };
			offsets.push(offset);
			if (offset !== 0) await second.shut;
			return HttpResponse.json<KitsuSearchPage>(
				offset === 0 ? { hits: FIRST, next_offset: 20 } : { hits: SECOND, next_offset: null }
			);
		}),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const args = (await request.json()) as AvailabilityArgs;
			if (args.kitsu_id === '2') await held;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({ available: args.kitsu_id !== '2' && args.kitsu_id !== '5' })
			);
		})
	);
	// A case that fails before releasing still lets what it held go.
	onTestFinished(() => {
		release();
		second.open();
	});
	return { release, freeSecond: second.open, offsets };
}

/** Load the next page the way the reader does: the first page has
 *  settled, and the bottom of the grid comes into reach. */
async function loadMore() {
	await until(() => pagingPhase() === 'idle', 'the first page to settle with more behind it');
	await tick();
	reachBottom();
}

describe('/search, two pages and a late no', () => {
	it('keeps the first page in place in the video sources mode, the second following it', async () => {
		launchedWith(true);
		const { release, offsets } = backend();
		setQuery('show');
		app = mount(SearchPage, { target });

		await until(() => verdicts()['1'] === 'yes' && verdicts()['3'] === 'yes', 'page 1 checked');
		expect(order()).toEqual(['1', '2', '3']);
		expect(verdicts()['2']).toBeUndefined();

		await loadMore();
		await until(() => verdicts()['5'] === 'no', 'the no on page 2');
		expect(offsets).toEqual([0, 20]);
		// Page 2's no is marked where it lands, after page 1's cards.
		expect(order()).toEqual(['1', '2', '3', '4', '5']);
		expect(marked('5')).toBe(true);
		await until(() => verdicts()['4'] === 'yes', 'the yes on page 2');

		// Page 1's late no, after page 2 is up: dimmed in place.
		release();
		await until(() => verdicts()['2'] === 'no', 'the late no on page 1');
		expect(order()).toEqual(['1', '2', '3', '4', '5']);
		expect(verdicts()).toEqual({ '1': 'yes', '2': 'no', '3': 'yes', '4': 'yes', '5': 'no' });
		expect(['1', '2', '3', '4', '5'].filter(marked)).toEqual(['2', '5']);
		expect(pagingPhase()).toBe('end');
	});

	it('is the released page with the switch off: each no removes its card, the rest keep their order', async () => {
		launchedWith(false);
		const { release, offsets } = backend();
		setQuery('show');
		app = mount(SearchPage, { target });

		// Show 2's check is held, so page 1 renders at the grace deadline
		// with show 2 still in it.
		await until(() => order().length === 3, 'the grace render of page 1');
		expect(order()).toEqual(['1', '2', '3']);
		// The released page draws no verdict, though 1 and 3 have one.
		expect(target.querySelector('.card-no-video')).toBeNull();
		expect(cards().every((c) => c.dataset.verdict === undefined)).toBe(true);

		const drawn = drawnFromNow();
		await loadMore();
		// Page 2's checks all land within the grace: it is drawn without
		// show 5, after page 1's cards.
		await until(() => order().length === 4, 'page 2 after page 1');
		expect(drawn.has('5')).toBe(false);
		expect(offsets).toEqual([0, 20]);
		expect(order()).toEqual(['1', '2', '3', '4']);

		release();
		await until(() => !order().includes('2'), 'the late no on page 1 removing its card');
		expect(order()).toEqual(['1', '3', '4']);
		expect(target.querySelector('.card-no-video')).toBeNull();
		expect(cards().every((c) => c.dataset.verdict === undefined)).toBe(true);
	});

	for (const on of [true, false]) {
		it(`keeps the second page loading when a late no lands on the first, the switch ${on ? 'on' : 'off'}`, async () => {
			launchedWith(on);
			const { release, freeSecond, offsets } = backend({ holdSecond: true });
			setQuery('show');
			app = mount(SearchPage, { target });
			await until(() => order().length === 3, 'page 1 drawn');

			await loadMore();
			await until(() => offsets.length === 2, 'the read of page 2 out');
			await until(() => pagingPhase() === 'loading-more', 'page 2 loading');

			// Page 1's late no, page 2 still out: page 1 changes where it
			// stands, and the page goes on loading the second.
			release();
			if (on) await until(() => marked('2'), 'the late no marked');
			else await until(() => !shown().includes('2'), 'the late no removing its card');
			// The loading page's placeholders carry no show.
			expect(shown()).toEqual(on ? ['1', '2', '3'] : ['1', '3']);
			expect(pagingPhase()).toBe('loading-more');

			freeSecond();
			await until(() => pagingPhase() === 'end', 'the search to end');
			expect(order()).toEqual(on ? ['1', '2', '3', '4', '5'] : ['1', '3', '4']);
			expect(offsets).toEqual([0, 20]);
		});
	}
});
