// Acceptance: a show's rating is written the way the reader's language
// writes a decimal.
//
// Kitsu's average is a percentage; the page shows it out of ten with
// one decimal. `toFixed` always writes that decimal with a point, which
// is English's: Portuguese and Russian write a comma. Latin American
// Spanish writes a point, as English does.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';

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

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { setLocale } from '../../src/lib/paraglide/runtime';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';

const KITSU_ID = '42';

type GlobalLike = { EventSource?: unknown };
const g = globalThis as unknown as GlobalLike;
class SilentEventSource {
	addEventListener() {}
	close() {}
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	g.EventSource = SilentEventSource;
	localStorage.clear();
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'Rated Show', 12),
				status: 'finished',
				// 8.412 out of ten: one decimal of it is 8.4.
				average_rating: 84.12
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: 12,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 12,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.get(`${API_BASE}/api/history/by-kitsu/${KITSU_ID}`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/tmp'))
	);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
	localStorage.clear();
	setLocale('en', { reload: false });
});

/** The rating as the hero's pill shows it, its star and its "/ 10" left out. */
async function ratingShown(): Promise<string> {
	const star = await vi.waitFor(
		() => {
			const el = target.querySelector('.meta-pill .star');
			expect(el).not.toBeNull();
			return el as HTMLElement;
		},
		{ timeout: 3000 }
	);
	const value = star.parentElement as HTMLElement;
	return [...value.childNodes]
		.filter((n) => n.nodeType === Node.TEXT_NODE)
		.map((n) => n.textContent ?? '')
		.join('')
		.trim();
}

describe("a show's rating on its page", () => {
	it.each([
		['en', '8.4'],
		['es-419', '8.4'],
		['pt-BR', '8,4'],
		['ru', '8,4']
	] as const)('in %s reads %s', async (locale, shown) => {
		setLocale(locale, { reload: false });
		app = mount(DetailPage, { target });
		expect(await ratingShown()).toBe(shown);
	});
});
