// Acceptance: a long watch history does not hold Home's hero back.
//
// A cold start with a long Continue strip has one match to ask per row.
// They share the API lane with the hero's reads, behind Chromium's six
// connections to it ($lib/backend/lanes), and a match can take as long
// as Kitsu does. Asked all at once, the strip queued the hero's pick
// behind every row's match, and the hero stayed a skeleton until the
// history was matched. The strip asks its matches six at a time
// ($lib/history/match-turns), so the pick waits on those six at most,
// and the banner draws while most rows are still to be matched.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';
import { CONNECTIONS, sixConnections, type Connections } from './connections';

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
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { failedHeroImages } from '../../src/lib/hero/framing';
import { m } from '../../src/lib/paraglide/messages';

import type { HistoryEntry, KitsuAnimeRef } from '../../src/lib/api';

/** Forty-nine rows, none matched before: each is matched by a search. */
const HISTORY: HistoryEntry[] = Array.from({ length: 49 }, (_, i) => ({
	ep_no: '1',
	id: `listing:row-${i}`,
	title: `Watched Show ${i}`
}));

const withBanner = (id: string, title: string): KitsuAnimeRef => ({
	...kitsuRef(id, title, 12),
	anilist_banner: `https://s4.anilist.co/file/anilistcdn/media/anime/banner/${id}.jpg`
});

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let pool: Connections | null = null;
let bridge: FlagsBridge['aniGui'];

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	localStorage.clear();
	failedHeroImages.clear();
	bridge = (window as unknown as FlagsBridge).aniGui;
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	pool?.restore();
	pool = null;
	(window as unknown as FlagsBridge).aniGui = bridge;
	target.remove();
	localStorage.clear();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const heroTitle = () => target.querySelector('.hero .hero-title')?.textContent?.trim() ?? null;

/** The titles of the strip whose eyebrow reads `eyebrow`, in order. */
function strip(eyebrow: string): string[] {
	const section = Array.from(target.querySelectorAll('section.strip')).find((s) =>
		s.querySelector('.eyebrow-key')?.textContent?.includes(eyebrow)
	);
	return Array.from(section?.querySelectorAll('.card-title') ?? []).map(
		(t) => t.textContent?.trim() ?? ''
	);
}

describe.each([false, true])('Home on a cold start with a long history (switch on: %s)', (on) => {
	it('draws the hero once the matches already out have answered, not the whole strip', async () => {
		(window as unknown as FlagsBridge).aniGui = {
			...bridge,
			flags: { ...bridge?.flags, video_sources: on }
		};
		/** The matches that reached the backend, each answered once released. */
		const matches: Array<() => void> = [];
		let topRatedAsked = 0;
		// Trending answers once the strip has begun asking its matches, as a
		// cold read of AniList does: the hero's pick is asked after them.
		let matchesBegan!: () => void;
		const began = new Promise<void>((r) => (matchesBegan = r));
		server.use(
			...homeHandlers({ history: HISTORY }, [
				http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
					const { query } = (await request.json()) as { query: string };
					await new Promise<void>((r) => {
						matches.push(r);
						matchesBegan();
					});
					return HttpResponse.json<KitsuAnimeRef[]>([kitsuRef(`7${matches.length}`, query, 12)]);
				}),
				http.get(`${API_BASE}/api/kitsu/trending-anilist`, async () => {
					await began;
					return HttpResponse.json<KitsuAnimeRef[]>([
						withBanner('801', 'Banner One'),
						withBanner('802', 'Banner Two'),
						withBanner('803', 'Banner Three')
					]);
				}),
				http.get(`${API_BASE}/api/kitsu/top-rated`, () => {
					topRatedAsked += 1;
					return HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('901', 'Rated Highly', 12)]);
				})
			])
		);
		// Six connections to the API's origin, as Chromium has.
		pool = sixConnections();
		app = mount(HomePage, { target });

		// Answer the matches one at a time, each once it reached the backend,
		// until the hero draws: each answer frees a connection for the next
		// request in line.
		let answered = 0;
		while (heroTitle() === null) {
			await until(
				() => heroTitle() !== null || matches.length > answered,
				'the hero, or the next match to reach the backend'
			);
			if (heroTitle() !== null) break;
			matches[answered++]();
		}
		expect(heroTitle()).toBe('Banner One');
		// The hero waited on the matches already out when its pick was asked,
		// no more than the six connections hold: asked all at once, the strip
		// queued it behind nearly every row's match (48 of 49).
		expect(answered).toBeLessThanOrEqual(CONNECTIONS);
		await until(
			() => strip(m.home_strip_top_rated_eyebrow()).includes('Rated Highly'),
			'the top-rated row to draw'
		);
		expect(topRatedAsked).toBeGreaterThan(0);
	});
});
