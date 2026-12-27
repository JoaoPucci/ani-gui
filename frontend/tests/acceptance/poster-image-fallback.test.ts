// Acceptance: a poster or an avatar that fails to load gives its frame
// to the state the surface shows when it has none, and is not asked
// for again on that visit to the page; a return to the page asks
// again. The record is the one the hero bands and the 16:9 tiles keep
// ($lib/images/failed-images).
//
//   - A poster card (the strips on Home and under a search) draws its
//     titled placeholder.
//   - A search result draws its titled placeholder.
//   - The account chip draws its icon.
//   - The account page's provider card draws no avatar.
//
// Before this, each kept the failed image's empty frame: a card with
// no picture and no title in it, a chip with nothing in its circle, a
// bordered square beside the username.
//
// A show page's masthead poster and the player's now-playing poster
// are held beside the tiles of those two pages, in
// tile-image-fallback.test.ts.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { flushSync, mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { navigating, page, setQuery } from './page-state.svelte';
import { appConfig, homeHandlers, kitsuRef } from './home-handlers';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	},
	get navigating() {
		return navigating;
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async () => {}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import PosterCard from '../../src/lib/components/PosterCard.svelte';
import AccountChip from '../../src/lib/components/AccountChip.svelte';
import SearchPage from '../../src/routes/search/+page.svelte';
import AccountPage from '../../src/routes/account/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { accountStore } from '../../src/lib/account/store.svelte';
import { beginImageVisit, failedImages } from '../../src/lib/images/failed-images';
import type { PersistedAccount, ListEntry, Provider } from '../../src/lib/account/types';
import type {
	AvailabilityBatchResponse,
	Config,
	KitsuAnimeRef,
	KitsuSearchPage
} from '../../src/lib/api';

const POSTER = 'https://media.kitsu.app/anime/1/poster_image/medium.jpg';
const POSTER_LARGE = 'https://media.kitsu.app/anime/1/poster_image/large.jpg';
const AVATAR = 'https://s4.anilist.co/file/anilistcdn/user/avatar/large/b7.png';

const SHOW: KitsuAnimeRef = {
	...kitsuRef('1', 'Cowboy Bebop', 26),
	poster_image: { tiny: null, small: null, medium: POSTER, large: null, original: null }
};

/** The same show with its poster in two sizes. */
const SHOW_TWO_SIZES: KitsuAnimeRef = {
	...SHOW,
	poster_image: { tiny: null, small: null, medium: POSTER, large: POSTER_LARGE, original: null }
};

const ACCOUNT: PersistedAccount = {
	access_token: 'al-bearer',
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id: '7',
	username: 'tester',
	avatar_url: AVATAR
};

/** The preload bridge the tier's setup installs: the account page's
 *  case swaps in one that also answers for the keychain, and the setup's
 *  is put back after every case. */
const bridge = window as unknown as { aniGui: unknown };
let ownBridge: unknown;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	ownBridge = bridge.aniGui;
	__resetApiBaseForTests(API_BASE);
	failedImages.clear();
	localStorage.clear();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	for (const p of ['anilist', 'mal', 'inhouse'] as const) accountStore.setDisconnected(p);
	bridge.aniGui = ownBridge;
});

/** The address an image element asks the image proxy for. */
const asked = (img: HTMLImageElement | null) =>
	img ? new URL(img.src).searchParams.get('url') : null;
const fail = (img: HTMLImageElement | null) => img?.dispatchEvent(new Event('error'));
const image = (within: string) => target.querySelector<HTMLImageElement>(`${within} img`);
/** A poster card as a page draws it: mounted, and its effects run.
 *  `mount` leaves them to a microtask, and a browser raises an image's
 *  `load` or `error` as a task, so no image answers before they have
 *  run; a case that fails an image straight after `mount` would
 *  otherwise fail it earlier than any browser can. */
function mountCard(anime: KitsuAnimeRef) {
	const card = mount(PosterCard, { target, props: { anime } });
	flushSync();
	return card;
}
const placeholderTitle = () =>
	target.querySelector('.poster-placeholder-title')?.textContent?.trim();

describe('a poster card', () => {
	it('draws its titled placeholder when its poster fails', async () => {
		app = mountCard(SHOW);
		expect(asked(image('.poster'))).toBe(POSTER);
		expect(placeholderTitle()).toBeUndefined();

		fail(image('.poster'));
		await vi.waitFor(() => expect(image('.poster')).toBeNull());
		expect(placeholderTitle()).toBe('Cowboy Bebop');
	});

	it('asks again for a poster that failed, when the page is returned to', async () => {
		app = mountCard(SHOW);
		const first = image('.poster')?.getAttribute('src');
		fail(image('.poster'));
		await vi.waitFor(() => expect(image('.poster')).toBeNull());
		// Drawn again in the same visit, the card keeps its placeholder.
		unmount(app);
		app = mountCard(SHOW);
		expect(image('.poster')).toBeNull();
		expect(placeholderTitle()).toBe('Cowboy Bebop');
		unmount(app);

		// The app navigated away and back: a new visit.
		beginImageVisit();
		app = mountCard(SHOW);
		expect(first).toBeTruthy();
		expect(image('.poster')?.getAttribute('src')).toBe(first);
	});

	// An empty address is no image: the card asks for the next size.
	it('passes over a size whose address is empty, for the next it holds', () => {
		const anime = { ...SHOW, poster_image: { ...SHOW_TWO_SIZES.poster_image!, medium: '' } };
		app = mountCard(anime);
		expect(asked(image('.poster'))).toBe(POSTER_LARGE);
		expect(placeholderTitle()).toBeUndefined();
	});

	it('tries the next size of the poster it holds before its placeholder', async () => {
		app = mountCard(SHOW_TWO_SIZES);
		expect(asked(image('.poster'))).toBe(POSTER);

		fail(image('.poster'));
		await vi.waitFor(() => expect(asked(image('.poster'))).toBe(POSTER_LARGE));
		expect(placeholderTitle()).toBeUndefined();

		fail(image('.poster'));
		await vi.waitFor(() => expect(image('.poster')).toBeNull());
		expect(placeholderTitle()).toBe('Cowboy Bebop');
	});
});

describe('a poster card that has left the page', () => {
	// The browser goes on loading an image after its card is taken down,
	// as the app navigates away: a poster answered with a failure then
	// fails on an element nobody draws any more. Before, the card's
	// failure handler still ran and recorded that poster, by then in the
	// next page's visit, and every frame of that page that holds the
	// same poster (the show page's masthead, a strip of the same shows)
	// passed it over, as if it had failed there.
	it('records nothing when its poster fails after the app has moved on', async () => {
		app = mountCard(SHOW);
		const left = image('.poster');
		expect(asked(left)).toBe(POSTER);
		unmount(app);
		app = null;

		// The app navigated to another page, and only then did the
		// poster's answer come back, a failure.
		beginImageVisit();
		fail(left);

		expect([...failedImages]).toEqual([]);
		app = mountCard(SHOW);
		expect(asked(image('.poster'))).toBe(POSTER);
		expect(placeholderTitle()).toBeUndefined();
	});
});

/** What the search page reads, with `hit` its one result. */
function useSearch(hit: KitsuAnimeRef) {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/trending-anilist`, () =>
			HttpResponse.json<KitsuAnimeRef[]>([])
		),
		http.get(`${API_BASE}/api/kitsu/top-rated`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/kitsu/search/page`, () =>
			HttpResponse.json<KitsuSearchPage>({ hits: [hit], next_offset: null })
		),
		// The show is known to be at the provider: nothing to probe.
		http.post(`${API_BASE}/api/availability/batch`, () =>
			HttpResponse.json<AvailabilityBatchResponse>({
				cached: { [hit.id]: true },
				playable_episode_counts: {}
			})
		)
	);
}

describe('a search result', () => {
	it('draws its titled placeholder when its poster fails', async () => {
		useSearch(SHOW);
		setQuery('cowboy');
		app = mount(SearchPage, { target });
		const card = `li[data-card-id="${SHOW.id}"] .poster`;
		await vi.waitFor(() => expect(asked(image(card))).toBe(POSTER), { timeout: 6000 });

		fail(image(card));
		await vi.waitFor(() => expect(image(card)).toBeNull());
		expect(target.querySelector(`${card} .poster-placeholder-title`)?.textContent?.trim()).toBe(
			'Cowboy Bebop'
		);
	});

	it('tries the next size of the poster it holds before its placeholder', async () => {
		useSearch(SHOW_TWO_SIZES);
		setQuery('cowboy');
		app = mount(SearchPage, { target });
		const card = `li[data-card-id="${SHOW.id}"] .poster`;
		const main = () => target.querySelector<HTMLImageElement>(`${card} img:not(.poster-hover)`);
		await vi.waitFor(() => expect(asked(main())).toBe(POSTER), { timeout: 6000 });

		fail(main());
		await vi.waitFor(() => expect(asked(main())).toBe(POSTER_LARGE));
		expect(target.querySelector(`${card} .poster-placeholder-title`)).toBeNull();
	});

	it('drops a hover poster that fails and keeps the poster under it', async () => {
		useSearch(SHOW_TWO_SIZES);
		setQuery('cowboy');
		app = mount(SearchPage, { target });
		const card = `li[data-card-id="${SHOW.id}"] .poster`;
		const main = () => target.querySelector<HTMLImageElement>(`${card} img:not(.poster-hover)`);
		const hover = () => target.querySelector<HTMLImageElement>(`${card} img.poster-hover`);
		await vi.waitFor(() => expect(asked(hover())).toBe(POSTER_LARGE), { timeout: 6000 });

		// Its next size is the one the card already draws, so no hover
		// poster is left.
		fail(hover());
		await vi.waitFor(() => expect(hover()).toBeNull());
		expect(asked(main())).toBe(POSTER);
	});
});

describe('the account chip', () => {
	it('draws its icon when the avatar fails', async () => {
		accountStore.setConnected('anilist', ACCOUNT);
		app = mount(AccountChip, { target });
		const avatar = '.account-chip-avatar';
		await vi.waitFor(() => expect(asked(image(avatar))).toBe(AVATAR));
		expect(target.querySelector(`${avatar} svg`)).toBeNull();

		fail(image(avatar));
		await vi.waitFor(() => expect(image(avatar)).toBeNull());
		expect(target.querySelector(`${avatar} svg`)).not.toBeNull();
	});
});

describe('a frame that outlives the navigation', () => {
	// The topbar's account chip is in the layout: no navigation takes it
	// down. When the app navigates and the record is emptied, it asks
	// for its avatar again where it stands.
	it('asks for its image again when the app navigates, without being drawn again', async () => {
		accountStore.setConnected('anilist', ACCOUNT);
		app = mount(AccountChip, { target });
		const avatar = '.account-chip-avatar';
		await vi.waitFor(() => expect(asked(image(avatar))).toBe(AVATAR));
		fail(image(avatar));
		await vi.waitFor(() => expect(image(avatar)).toBeNull());

		beginImageVisit();
		await vi.waitFor(() => expect(asked(image(avatar))).toBe(AVATAR));
	});
});

describe('the account page', () => {
	it('draws no avatar beside the username when the avatar fails', async () => {
		bridge.aniGui = {
			apiBase: API_BASE,
			account: {
				getToken: async (provider: Provider) =>
					provider === 'anilist'
						? { ok: true, payload: ACCOUNT }
						: { ok: false, kind: 'not_found' },
				setToken: async () => ({ ok: true }),
				clearToken: async () => ({ ok: true }),
				openOAuth: () => new Promise(() => {}),
				cancelOAuth: async () => true
			}
		};
		server.use(
			...homeHandlers({}, [
				http.post(`${API_BASE}/api/account/list/:provider`, () =>
					HttpResponse.json<ListEntry[]>([])
				),
				http.get(`${API_BASE}/api/account/list/:provider/cached`, () =>
					HttpResponse.json<ListEntry[]>([])
				),
				http.post(`${API_BASE}/api/kitsu/by-mal-ids`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
				http.post(`${API_BASE}/api/availability/batch`, () =>
					HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
				)
			])
		);
		app = mount(AccountPage, { target });
		await vi.waitFor(() => expect(asked(image('.connected-row'))).toBe(AVATAR), {
			timeout: 3000
		});

		fail(image('.connected-row'));
		await vi.waitFor(() => expect(image('.connected-row')).toBeNull());
		expect(target.querySelector('.connected-row .username')?.textContent?.trim()).toBeTruthy();
	});
});
