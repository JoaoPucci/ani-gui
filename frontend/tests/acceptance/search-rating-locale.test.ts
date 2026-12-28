// Acceptance: a search result's rating is written the way the reader's
// language writes a decimal (see detail-rating-locale.test.ts: a comma
// in Portuguese and Russian, a point in English and in Latin American
// Spanish).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { appConfig, kitsuRef } from './home-handlers';

const pageState = { url: new URL(`${API_BASE}/search?q=rated`) };
vi.mock('$app/state', () => ({
	get page() {
		return pageState;
	},
	get navigating() {
		return { type: null };
	}
}));

import SearchPage from '../../src/routes/search/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { setLocale } from '../../src/lib/paraglide/runtime';

import type {
	AvailabilityBatchResponse,
	Config,
	KitsuAnimeRef,
	KitsuSearchPage
} from '../../src/lib/api';

// 7.96 out of ten: one decimal of it is 8.0, and the zero is kept.
const RATED: KitsuAnimeRef = { ...kitsuRef('1', 'Rated Show', 12), average_rating: 79.6 };

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	target = document.createElement('div');
	document.body.appendChild(target);
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/trending-anilist`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([])
		),
		http.get(`${API_BASE}/api/kitsu/top-rated`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/kitsu/search/page`, () =>
			HttpResponse.json<KitsuSearchPage>({ hits: [RATED], next_offset: null })
		),
		// Known playable, so the card is there as soon as the hits are.
		http.post(`${API_BASE}/api/availability/batch`, () =>
			HttpResponse.json<AvailabilityBatchResponse>({
				cached: { [RATED.id]: true },
				playable_episode_counts: {}
			})
		)
	);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	setLocale('en', { reload: false });
});

describe("a search result's rating", () => {
	it.each([
		['en', '8.0'],
		['es-419', '8.0'],
		['pt-BR', '8,0'],
		['ru', '8,0']
	] as const)('in %s reads %s', async (locale, shown) => {
		setLocale(locale, { reload: false });
		app = mount(SearchPage, { target });
		const rating = await vi.waitFor(
			() => {
				const el = target.querySelector('.card-meta-rating');
				expect(el).not.toBeNull();
				return el as HTMLElement;
			},
			{ timeout: 6000 }
		);
		expect(rating.textContent?.trim()).toBe(shown);
	});
});
