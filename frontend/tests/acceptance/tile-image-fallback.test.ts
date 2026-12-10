// Acceptance: a 16:9 tile whose image fails to load falls to the next
// image it has, then to its plain state, and the image that failed is
// not asked for again on that visit to the page: the record the hero
// bands keep ($lib/hero/framing) is the tiles' record too, so a cover a
// band saw fail is not drawn on a card on the same page, and the other
// way round. A return to the page asks again.
//
//   - Continue Watching's hand-off card draws the next show's cover,
//     else its poster, else its bare frame.
//   - An episode's tile, on a show's page and in the player's strip,
//     draws the episode's still, else its numeral.
//
// Before this, each drew the one address it was given and nothing on a
// failure: the hand-off card never reached the poster it held, and an
// episode's tile kept an empty frame where a tile with no still shows
// its numeral.
//
// The same two pages each draw the show's poster in a frame of its own,
// and those fall the same way: the show page's masthead to its titled
// placeholder, the player's now-playing block to no poster. The other
// poster frames and the avatars are in poster-image-fallback.test.ts.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { flushSync, mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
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
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import HandoffCard from '../../src/lib/watch-order/HandoffCard.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { failedHeroImages, recordHeroImageFailure } from '../../src/lib/hero/framing';
import { beginImageVisit } from '../../src/lib/images/failed-images';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { forgetNavigationListeners } from './navigation';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	FranchiseEntry,
	Handoff,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer, sessionAnswer } from '../answers';

const KITSU_ID = '42';
const COVER = 'https://media.kitsu.app/anime/20/cover_image/large.jpg';
const POSTER = 'https://media.kitsu.app/anime/20/poster_image/medium.jpg';
const still = (n: number) => `https://img1.ak.crunchyroll.com/still-${n}.jpg`;
const SHOW_POSTER = 'https://media.kitsu.app/anime/21/poster_image/large.jpg';
const SHOW_POSTER_MEDIUM = 'https://media.kitsu.app/anime/21/poster_image/medium.jpg';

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
	forgetNavigationListeners();
	failedHeroImages.clear();
	g.EventSource = SilentEventSource;
	localStorage.clear();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
	localStorage.clear();
});

/** The address an image element asks the image proxy for. */
const asked = (img: HTMLImageElement | null) =>
	img ? new URL(img.src).searchParams.get('url') : null;
const fail = (img: HTMLImageElement | null) => img?.dispatchEvent(new Event('error'));

describe('the hand-off card', () => {
	const entry = (id: string, art: Partial<FranchiseEntry>): FranchiseEntry => ({
		id,
		title: `Show ${id}`,
		subtype: 'TV',
		start: '2021-01-01',
		episodes: 13,
		status: 'finished',
		poster: null,
		cover: null,
		...art
	});
	const handoff = (art: Partial<FranchiseEntry>): Handoff => ({
		finished: entry('10', {}),
		next: entry('20', art)
	});
	// Mounted as a page draws it, with its effects run: `mount` leaves
	// them to a microtask, and a browser raises an image's `error` as a
	// task, so no image fails before they have run.
	const open = (art: Partial<FranchiseEntry>) => {
		app = mount(HandoffCard, { target, props: { handoff: handoff(art) } });
		flushSync();
	};
	const close = () => {
		if (app) unmount(app);
		app = null;
	};
	const image = () => target.querySelector<HTMLImageElement>('.handoff-card img');

	it('draws the next show’s cover, then its poster when the cover fails, then its bare frame', async () => {
		open({ cover: COVER, poster: POSTER });
		expect(asked(image())).toBe(COVER);

		fail(image());
		await vi.waitFor(() => expect(asked(image())).toBe(POSTER));

		fail(image());
		await vi.waitFor(() => expect(image()).toBeNull());
		// The card is still the link it was.
		expect(target.querySelector('a.handoff-card')?.getAttribute('href')).toContain('/anime/20');
	});

	it('asks again for an image that failed, when the page is returned to', async () => {
		open({ cover: COVER, poster: POSTER });
		fail(image());
		await vi.waitFor(() => expect(asked(image())).toBe(POSTER));
		close();

		// The app navigated away and back: a new visit.
		beginImageVisit();
		open({ cover: COVER, poster: POSTER });
		expect(asked(image())).toBe(COVER);
	});

	it('passes over a cover a hero band saw fail', () => {
		const band = document.createElement('img');
		recordHeroImageFailure(band, COVER);
		band.dispatchEvent(new Event('error'));
		open({ cover: COVER, poster: POSTER });
		expect(asked(image())).toBe(POSTER);
	});

	it('with a poster alone draws the poster, and with neither draws its bare frame', () => {
		open({ poster: POSTER });
		expect(asked(image())).toBe(POSTER);
		close();
		open({});
		expect(image()).toBeNull();
	});
});

const episodes = (count: number): KitsuEpisode[] =>
	Array.from({ length: count }, (_, i) => ({
		id: `ep-${i + 1}`,
		number: i + 1,
		relative_number: i + 1,
		canonical_title: `Episode ${i + 1}`,
		season_number: 1,
		length: 24,
		synopsis: null,
		airdate: '2019-01-01',
		thumbnail: { original: still(i + 1) }
	}));

/** What both pages read of the show: three aired episodes, each with a
 *  still, all of them at the provider. */
function useShow() {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'Ongoing Show', 3),
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, ({ request }) => {
			const p = new URL(request.url).searchParams.get('page') ?? '1';
			return HttpResponse.json<KitsuEpisode[]>(p === '1' ? episodes(3) : []);
		}),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: 3,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 3,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.get(`${API_BASE}/api/history/by-kitsu/${KITSU_ID}`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () =>
			HttpResponse.json<string | null>('/tmp')
		),
		http.post(`${API_BASE}/api/play`, () =>
			HttpResponse.json<CreateSessionResponse>(
				sessionAnswer({
					session_id: 'session-1',
					media_url: `${API_BASE}/s/session-1/master.m3u8`,
					media_kind: 'hls'
				})
			)
		),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
}

/** On top of `useShow`: the show has a poster, in one size or in two. */
function showHasPoster(medium: string | null = null) {
	server.use(
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'Ongoing Show', 3),
				status: 'finished',
				poster_image: { tiny: null, small: null, medium, large: SHOW_POSTER, original: null }
			})
		)
	);
}

/** On top of `useShow`: the show is airing, and its third episode
 *  airs on the 28th of September next year. */
function thirdIsUnaired() {
	const airsAt = Math.floor(Date.UTC(new Date().getUTCFullYear() + 1, 8, 28, 12) / 1000);
	server.use(
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, 'Ongoing Show', 3),
				status: 'current'
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, ({ request }) => {
			const p = new URL(request.url).searchParams.get('page') ?? '1';
			// The third has no air date: a past one counts as aired,
			// whatever the schedule says.
			const three = episodes(3).map((e) => (e.number === 3 ? { ...e, airdate: null } : e));
			return HttpResponse.json<KitsuEpisode[]>(p === '1' ? three : []);
		}),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: 2,
				next_episode: 3,
				next_airing_at: airsAt,
				upcoming: [{ episode: 3, airing_at: airsAt }]
			})
		)
	);
}

describe('an episode’s tile on a show’s page', () => {
	const tile = (n: number) => target.querySelector(`li[data-ep-num="${n}"] .ep-thumb`);
	const image = (n: number) => tile(n)?.querySelector<HTMLImageElement>('img') ?? null;
	const numeral = (n: number) =>
		tile(n)?.querySelector('.ep-thumb-placeholder')?.textContent?.trim();

	const openShow = async () => {
		setParams({ id: KITSU_ID });
		app = mount(DetailPage, { target });
		await vi.waitFor(() => expect(asked(image(3))).toBe(still(3)), { timeout: 3000 });
	};

	it('draws its numeral when its still fails, and leaves the other tiles their stills', async () => {
		useShow();
		await openShow();
		expect(numeral(2)).toBeUndefined();

		fail(image(2));
		await vi.waitFor(() => expect(image(2)).toBeNull());
		expect(numeral(2)).toBe('02');
		expect(asked(image(1))).toBe(still(1));
		expect(asked(image(3))).toBe(still(3));
	});

	it('asks again for a still that failed, when the page is returned to', async () => {
		useShow();
		await openShow();
		const still = asked(image(2));
		fail(image(2));
		await vi.waitFor(() => expect(image(2)).toBeNull());
		expect(numeral(2)).toBe('02');
		if (app) unmount(app);
		app = null;

		// The app navigated away and back: a new visit.
		beginImageVisit();
		await openShow();
		expect(asked(image(2))).toBe(still);
	});

	// An unaired episode says when it airs: under its still, or in the
	// still's place when it has none. A still that failed is none.
	it('says when an unaired episode airs in its failed still’s place, and once', async () => {
		useShow();
		thirdIsUnaired();
		const li = () => target.querySelector('li[data-ep-num="3"]');
		const under = () => li()?.querySelector('.ep-meta .ep-unaired-label')?.textContent?.trim();
		const inPlace = () => li()?.querySelector('.ep-thumb-airs')?.textContent?.trim();
		await openShow();
		await vi.waitFor(() => expect(under()).toBeTruthy(), { timeout: 3000 });
		const airs = under();
		expect(inPlace()).toBeUndefined();

		fail(image(3));
		await vi.waitFor(() => expect(image(3)).toBeNull());
		expect(inPlace()).toBe(airs);
		expect(under()).toBeUndefined();
	});

	it('tries the next size of the show’s poster before the masthead’s placeholder', async () => {
		useShow();
		showHasPoster(SHOW_POSTER_MEDIUM);
		const frame = () => target.querySelector('.masthead .poster-frame');
		const poster = () => frame()?.querySelector<HTMLImageElement>('img') ?? null;
		await openShow();
		await vi.waitFor(() => expect(asked(poster())).toBe(SHOW_POSTER));

		fail(poster());
		await vi.waitFor(() => expect(asked(poster())).toBe(SHOW_POSTER_MEDIUM));
		expect(frame()?.querySelector('.poster-placeholder-title')).toBeNull();
	});

	it('draws the masthead’s titled placeholder when the show’s poster fails', async () => {
		useShow();
		showHasPoster();
		const frame = () => target.querySelector('.masthead .poster-frame');
		const poster = () => frame()?.querySelector<HTMLImageElement>('img') ?? null;
		await openShow();
		await vi.waitFor(() => expect(asked(poster())).toBe(SHOW_POSTER));
		expect(frame()?.querySelector('.poster-placeholder-title')).toBeNull();

		fail(poster());
		await vi.waitFor(() => expect(poster()).toBeNull());
		expect(frame()?.querySelector('.poster-placeholder-title')?.textContent?.trim()).toBe(
			'Ongoing Show'
		);
	});
});

describe('an episode’s card in the player’s strip', () => {
	const thumb = (n: number) => target.querySelector(`li[data-ep-num="${n}"] .ep-card-thumb`);
	const image = (n: number) => thumb(n)?.querySelector<HTMLImageElement>('img') ?? null;
	const numeral = (n: number) =>
		thumb(n)?.querySelector('.ep-card-thumb-placeholder')?.textContent?.trim();

	it('draws its numeral when its still fails, and leaves the other cards their stills', async () => {
		useShow();
		setParams({ id: KITSU_ID });
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		app = mount(PlayPage, { target });
		await vi.waitFor(() => expect(asked(image(3))).toBe(still(3)), { timeout: 8000 });
		expect(numeral(2)).toBeUndefined();

		fail(image(2));
		await vi.waitFor(() => expect(image(2)).toBeNull());
		expect(numeral(2)).toBe('02');
		expect(asked(image(1))).toBe(still(1));
		expect(asked(image(3))).toBe(still(3));
	});

	it('says when an unaired episode airs in its failed still’s place, and once', async () => {
		useShow();
		thirdIsUnaired();
		const li = () => target.querySelector('li[data-ep-num="3"]');
		const under = () => li()?.querySelector('.ep-card-foot-len')?.textContent?.trim();
		const inPlace = () => li()?.querySelector('.ep-card-airs')?.textContent?.trim();
		setParams({ id: KITSU_ID });
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		app = mount(PlayPage, { target });
		await vi.waitFor(() => expect(asked(image(3))).toBe(still(3)), { timeout: 8000 });
		// Wait for the schedule: it is what makes the third card unaired.
		await vi.waitFor(
			() => expect(li()?.querySelector('.ep-card')?.className).toContain('ep-card-unaired'),
			{ timeout: 3000 }
		);
		expect(inPlace()).toBeUndefined();
		const airs = under();
		expect(airs).toBeTruthy();

		fail(image(3));
		await vi.waitFor(() => expect(image(3)).toBeNull());
		expect(inPlace()).toBe(airs);
		expect(under()).toBeUndefined();
	});

	it('tries the next size of the show’s poster beside the now-playing title', async () => {
		useShow();
		showHasPoster(SHOW_POSTER_MEDIUM);
		const poster = () => target.querySelector<HTMLImageElement>('.np-poster img');
		setParams({ id: KITSU_ID });
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		app = mount(PlayPage, { target });
		// The block starts from the smaller of the two.
		await vi.waitFor(() => expect(asked(poster())).toBe(SHOW_POSTER_MEDIUM), { timeout: 8000 });

		fail(poster());
		await vi.waitFor(() => expect(asked(poster())).toBe(SHOW_POSTER));
	});

	it('draws no poster beside the now-playing title when the show’s poster fails', async () => {
		useShow();
		showHasPoster();
		const poster = () => target.querySelector<HTMLImageElement>('.np-poster img');
		setParams({ id: KITSU_ID });
		setUrl(`/play/${KITSU_ID}`, { episode: '1' });
		app = mount(PlayPage, { target });
		await vi.waitFor(() => expect(asked(poster())).toBe(SHOW_POSTER), { timeout: 8000 });

		fail(poster());
		await vi.waitFor(() => expect(target.querySelector('.np-poster')).toBeNull());
	});
});
