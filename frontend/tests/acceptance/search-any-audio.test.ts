// Acceptance: the search page shows a show any audio has, whatever the
// Settings audio.
//
// The Settings audio is the audio a play starts in. It used to be the
// audio the search asked about too, so a viewer whose default is Dub
// lost every finished show with subtitles and no dub — left out with
// the video sources' switch off, dimmed "No video" with it on — and a
// viewer whose default is Sub lost a show with a dub and no subtitles
// the same way. Now each show's subtitles are asked first, and its dub
// only once the subtitles say no; a show is marked, or left out, only
// when neither audio has it. A show on air or still to come is never
// marked "No video", as Home's rows never leave it out: the sites list
// a show after Kitsu does.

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

const show = (id: string, status: string): KitsuAnimeRef =>
	kitsuRefAnswer({
		id,
		canonical_title: `Show ${id}`,
		status,
		episode_count: 12,
		subtype: 'TV',
		start_date: '2010-04-01'
	});

/** Subtitles only, a dub only, neither, neither on air, and one the
 *  catalogue lists nothing named for. */
const HITS = [
	show('sub-only', 'finished'),
	show('dub-only', 'finished'),
	show('neither', 'finished'),
	show('airing', 'current'),
	show('unlisted', 'finished')
];

/** The shows the catalogue refuses by name, in whatever audio. Only
 *  the released probe says so (switch off): a card's check (switch on)
 *  answers a plain "no" for them, as `offer::card::told` does. */
const REFUSED = new Set(['unlisted']);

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

function launchedWith(on: boolean) {
	(window as unknown as { aniGui?: unknown }).aniGui = { flags: { video_sources: on } };
	onTestFinished(() => {
		(window as unknown as { aniGui?: unknown }).aniGui = undefined;
	});
}

/** The page's backend: nothing kept, and each check answering whether
 *  `has` says the show is there in the audio asked. Every check asked,
 *  as `<show> <audio>`, in order. */
function backend(
	mode: 'sub' | 'dub',
	hits: KitsuAnimeRef[],
	has: (id: string, audio: string) => boolean
) {
	const checks: string[] = [];
	const batches: string[] = [];
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(configAnswer({ mode }))),
		http.get(`${API_BASE}/api/kitsu/trending-anilist`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([])
		),
		http.get(`${API_BASE}/api/kitsu/top-rated`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability/batch`, async ({ request }) => {
			batches.push(((await request.json()) as { mode: string }).mode);
			return HttpResponse.json<AvailabilityBatchResponse>({
				cached: {},
				playable_episode_counts: {}
			});
		}),
		http.post(`${API_BASE}/api/availability/seed`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/kitsu/search/page`, () =>
			HttpResponse.json<KitsuSearchPage>({ hits, next_offset: null })
		),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const args = (await request.json()) as AvailabilityArgs;
			checks.push(`${args.kitsu_id} ${args.mode}`);
			if (REFUSED.has(args.kitsu_id ?? '') && !args.background) {
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: false, unsettled: 'refused' })
				);
			}
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({ available: has(args.kitsu_id ?? '', args.mode) })
			);
		})
	);
	return { checks, batches };
}

const hasOne = (id: string, audio: string) =>
	(id === 'sub-only' && audio === 'sub') || (id === 'dub-only' && audio === 'dub');

const card = (id: string) => target.querySelector<HTMLElement>(`li.card[data-card-id="${id}"]`);
const order = () =>
	Array.from(target.querySelectorAll<HTMLElement>('li.card')).map((c) => c.dataset.cardId);
const marked = (id: string) => card(id)?.classList.contains('card-no-video') === true;

/** Each show's checks, in the order they were asked. */
const checksOf = (checks: string[], id: string) =>
	checks.filter((c) => c.startsWith(`${id} `)).map((c) => c.slice(id.length + 1));

for (const mode of ['dub', 'sub'] as const) {
	describe(`/search with the Settings audio ${mode}`, () => {
		it('with the switch on, marks only a finished show neither audio has', async () => {
			launchedWith(true);
			const { checks } = backend(mode, HITS, hasOne);
			setQuery('audio');
			app = mount(SearchPage, { target });

			await vi.waitFor(() => expect(card('neither')?.dataset.verdict).toBe('no'), {
				timeout: 8000
			});
			await vi.waitFor(() => expect(card('unlisted')?.dataset.verdict).toBe('no'), {
				timeout: 8000
			});
			await vi.waitFor(() => expect(checks).toHaveLength(8), { timeout: 8000 });
			expect(order()).toEqual(['sub-only', 'dub-only', 'neither', 'airing', 'unlisted']);
			expect(card('sub-only')?.dataset.verdict).toBe('yes');
			expect(card('dub-only')?.dataset.verdict).toBe('yes');
			expect(marked('sub-only')).toBe(false);
			expect(marked('dub-only')).toBe(false);
			expect(marked('neither')).toBe(true);
			expect(marked('unlisted')).toBe(true);
			// On air: never "No video", so its dub, which could not change
			// that, is not asked, and it carries no verdict.
			expect(marked('airing')).toBe(false);
			expect(card('airing')?.dataset.verdict).toBeUndefined();
			// The subtitles first; the dub only after their "no", and only
			// where its answer could change the card. A card's check never
			// answers a refusal, so the finished unlisted show is asked its
			// dub as any other.
			expect(checksOf(checks, 'sub-only')).toEqual(['sub']);
			expect(checksOf(checks, 'dub-only')).toEqual(['sub', 'dub']);
			expect(checksOf(checks, 'neither')).toEqual(['sub', 'dub']);
			expect(checksOf(checks, 'airing')).toEqual(['sub']);
			expect(checksOf(checks, 'unlisted')).toEqual(['sub', 'dub']);
		});

		it('with the switch off, leaves out only a finished show neither audio has', async () => {
			launchedWith(false);
			const { checks } = backend(mode, HITS, hasOne);
			setQuery('audio');
			app = mount(SearchPage, { target });

			await vi.waitFor(() => expect(order()).toEqual(['sub-only', 'dub-only', 'airing']), {
				timeout: 8000
			});
			await vi.waitFor(() => expect(checks).toHaveLength(7), { timeout: 8000 });
			await new Promise((r) => setTimeout(r, 100));
			expect(checks).toHaveLength(7);
			expect(order()).toEqual(['sub-only', 'dub-only', 'airing']);
			expect(checksOf(checks, 'sub-only')).toEqual(['sub']);
			expect(checksOf(checks, 'dub-only')).toEqual(['sub', 'dub']);
			expect(checksOf(checks, 'neither')).toEqual(['sub', 'dub']);
			expect(checksOf(checks, 'airing')).toEqual(['sub']);
			expect(checksOf(checks, 'unlisted')).toEqual(['sub']);
			expect(target.querySelector('.card-no-video')).toBeNull();
		});
	});
}

describe('/search, what a search of twenty shows asks', () => {
	// Twenty finished shows, nothing kept; three have no subtitles. A
	// search asks every show's subtitles once, as a Sub search always
	// has, and the dub of those three alone — the same in either
	// Settings audio and either switch state.
	const twenty = Array.from({ length: 20 }, (_, i) => show(String(i + 1), 'finished'));
	const subless = new Set(['4', '11', '17']);
	const has = (id: string, audio: string) => audio === 'sub' && !subless.has(id);

	for (const on of [true, false]) {
		for (const mode of ['dub', 'sub'] as const) {
			it(`asks twenty subtitles and three dubs in ${mode}, switch ${on ? 'on' : 'off'}`, async () => {
				launchedWith(on);
				const { checks, batches } = backend(mode, twenty, has);
				setQuery('twenty');
				app = mount(SearchPage, { target });

				await vi.waitFor(() => expect(checks).toHaveLength(23), { timeout: 8000 });
				await new Promise((r) => setTimeout(r, 100));
				expect(checks).toHaveLength(23);
				expect(checks.filter((c) => c.endsWith(' sub'))).toHaveLength(20);
				expect(
					checks
						.filter((c) => c.endsWith(' dub'))
						.map((c) => c.split(' ')[0])
						.sort()
				).toEqual(['11', '17', '4']);
				// What is kept: the subtitles, then the dub of the shows
				// they do not show; neither asks a site.
				expect(batches).toEqual(['sub', 'dub']);
			});
		}
	}
});

describe('/search, with the settings still out', () => {
	// No setting changes what a search shows, so a search waits for
	// none: its results come up while the settings are unanswered.
	for (const on of [true, false]) {
		it(`shows a search's results, switch ${on ? 'on' : 'off'}`, async () => {
			launchedWith(on);
			const { checks } = backend('dub', [show('sub-only', 'finished')], hasOne);
			server.use(http.get(`${API_BASE}/api/settings`, () => new Promise<never>(() => {})));
			setQuery('waiting');
			app = mount(SearchPage, { target });

			await vi.waitFor(() => expect(card('sub-only')).not.toBeNull(), { timeout: 4000 });
			await vi.waitFor(() => expect(checksOf(checks, 'sub-only')).toEqual(['sub']));
		});
	}
});
