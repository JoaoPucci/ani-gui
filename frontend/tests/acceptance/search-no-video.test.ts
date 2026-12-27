// Acceptance: a search result no source has stays where it is, marked.
//
// With the video sources' switch on, a card whose show no source has
// is dimmed in place, and the line under its title leads with "No
// video", then its type and year: the episode count and the rating give
// way. A card known not to play from what is kept is marked from the
// first paint; one whose check lands later is marked where it stands.
// A card that plays, or whose verdict is not known, is drawn as any
// other. Order and count never change. With the switch off the released
// page leaves the kept "no" out and nothing is marked.

import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { navigating, page, setQuery } from './page-state.svelte';
import { m } from '../../src/lib/paraglide/messages';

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
	kitsuRefAnswer({
		id,
		canonical_title: title,
		status: 'finished',
		episode_count: 12,
		subtype: 'TV',
		start_date: '1997-04-01',
		average_rating: 74.2
	});

const HITS = [
	finished('1', 'Plays One'),
	finished('2', 'Kept Gone'),
	finished('3', 'Late Gone'),
	finished('4', 'Plays Four')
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

function launchedWith(on: boolean) {
	(window as unknown as { aniGui?: unknown }).aniGui = { flags: { video_sources: on } };
	onTestFinished(() => {
		(window as unknown as { aniGui?: unknown }).aniGui = undefined;
	});
}

/** The page's backend: show 2 kept as not carried; the check of show 3
 *  answers "no", the others "yes". */
function backend() {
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
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({ available: args.kitsu_id !== '3' })
			);
		})
	);
}

const card = (id: string) => target.querySelector<HTMLElement>(`li.card[data-card-id="${id}"]`);
const line = (id: string) =>
	card(id)?.querySelector('.card-meta')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const marked = (id: string) =>
	card(id)?.classList.contains('card-no-video') === true &&
	line(id).startsWith(m.search_card_no_video());
const order = () =>
	Array.from(target.querySelectorAll<HTMLElement>('li.card')).map((c) => c.dataset.cardId);

describe('/search, a result no source has', () => {
	it('is marked where it stands, from the first paint or when its check lands', async () => {
		launchedWith(true);
		backend();
		setQuery('gone');
		app = mount(SearchPage, { target });

		await vi.waitFor(() => expect(order()).toEqual(['1', '2', '3', '4']), { timeout: 8000 });
		// Known from what is kept: marked from the first paint.
		expect(marked('2')).toBe(true);
		// Its check lands: marked in place, nothing moves.
		await vi.waitFor(() => expect(marked('3')).toBe(true), { timeout: 8000 });
		expect(order()).toEqual(['1', '2', '3', '4']);
		// The words lead, then the type and the year; the count and the
		// rating give way.
		expect(line('3')).toContain('1997');
		expect(line('3')).not.toContain('12');
		expect(line('3')).not.toContain('7.4');
		// A card that plays is drawn as any other.
		await vi.waitFor(() => expect(card('1')?.dataset.verdict).toBe('yes'), { timeout: 8000 });
		expect(marked('1')).toBe(false);
		expect(line('1')).toContain('12');
		// A marked card still opens its show's page.
		expect(card('3')?.querySelector('a')?.getAttribute('href')).toContain('/anime/3');
	});

	it('is left out and nothing is marked with the switch off, as released', async () => {
		launchedWith(false);
		backend();
		setQuery('gone');
		app = mount(SearchPage, { target });

		await vi.waitFor(() => expect(order()).not.toContain('2'), { timeout: 8000 });
		await vi.waitFor(() => expect(order()).toEqual(['1', '4']), { timeout: 8000 });
		expect(target.querySelector('.card-no-video')).toBeNull();
	});
});
