// Acceptance: the search page in the video sources' mode never moves
// a card. A finished show the sources say cannot be played stays
// where it is, from the first paint (a kept "no") and when its "no"
// arrives late, and the card carries its verdict for the page to draw.
// With the switch off the page is the released one: a kept "no" is
// left out before the first paint, and a late one removes its card.

import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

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

import type {
	AvailabilityArgs,
	AvailabilityBatchResponse,
	AvailabilityResponse,
	Config,
	KitsuAnimeRef,
	KitsuSearchPage
} from '../../src/lib/api';
import { availabilityAnswer, configAnswer, kitsuRefAnswer } from '../answers';

const finished = (id: string, title: string): KitsuAnimeRef =>
	kitsuRefAnswer({ id, canonical_title: title, status: 'finished', episode_count: 12 });

const HITS = [
	finished('1', 'Playable One'),
	finished('2', 'Kept Gone'),
	finished('3', 'Late Gone'),
	finished('4', 'Playable Four')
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

const cards = () =>
	Array.from(target.querySelectorAll<HTMLElement>('li.card')).map((card) => ({
		id: card.dataset.cardId,
		verdict: card.dataset.verdict
	}));

/** The page's backend: show 2 kept as not carried, and each check
 *  held until `release` is called, then answered per show. */
function backend() {
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const asked: AvailabilityArgs[] = [];
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(configAnswer())),
		http.get(`${API_BASE}/api/kitsu/trending-anilist`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([])
		),
		http.get(`${API_BASE}/api/kitsu/top-rated`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability/batch`, () =>
			HttpResponse.json<AvailabilityBatchResponse>({
				cached: { '2': false },
				playable_episode_counts: {}
			})
		),
		http.post(`${API_BASE}/api/kitsu/search/page`, () =>
			HttpResponse.json<KitsuSearchPage>({ hits: HITS, next_offset: null })
		),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const args = (await request.json()) as AvailabilityArgs;
			asked.push(args);
			await held;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({ available: args.kitsu_id !== '3' })
			);
		})
	);
	return { release: () => release(), asked };
}

describe('/search with a late no', () => {
	it('keeps every card where it stands in the video sources mode, each carrying its verdict', async () => {
		launchedWith(true);
		const { release, asked } = backend();
		setQuery('gone');
		app = mount(SearchPage, { target });

		// The first paint: every card, the kept "no" among them, with
		// no check answered yet.
		await until(() => cards().length === 4, 'every card on the first paint');
		expect(cards()).toEqual([
			{ id: '1', verdict: undefined },
			{ id: '2', verdict: 'no' },
			{ id: '3', verdict: undefined },
			{ id: '4', verdict: undefined }
		]);
		// Checked as cards, top first, and never the one already known.
		await until(() => asked.length > 0, 'the first check');
		expect(asked[0].kitsu_id).toBe('1');
		expect(asked.every((args) => args.background === true)).toBe(true);

		release();
		await until(() => cards().every((card) => card.verdict !== undefined), 'every verdict');
		expect(cards()).toEqual([
			{ id: '1', verdict: 'yes' },
			{ id: '2', verdict: 'no' },
			{ id: '3', verdict: 'no' },
			{ id: '4', verdict: 'yes' }
		]);
		// Each show's subtitles; the dub only of show 3, whose subtitles
		// said no.
		expect(asked.map((args) => `${args.kitsu_id} ${args.mode}`).sort()).toEqual([
			'1 sub',
			'3 dub',
			'3 sub',
			'4 sub'
		]);
	});

	it('is the released page with the switch off: the kept no is left out and the late one removed', async () => {
		launchedWith(false);
		const { release, asked } = backend();
		setQuery('gone');
		app = mount(SearchPage, { target });

		await until(() => cards().length === 3, 'the grace render without the kept no');
		expect(cards().map((card) => card.id)).toEqual(['1', '3', '4']);
		expect(cards().every((card) => card.verdict === undefined)).toBe(true);
		expect(asked.every((args) => args.background === undefined)).toBe(true);

		release();
		await until(() => cards().length === 2, 'the late no removing its card');
		expect(cards().map((card) => card.id)).toEqual(['1', '4']);
	});
});
