// Acceptance: the franchise page's banner.
//
// The band at the head of /anime/<id>/franchise is the band at the head
// of a show's page, drawn for the show the franchise is named after:
// the same image out of AniList's banner, Kitsu's cover and the poster,
// in the framing the stored preferences name, over the same blurred
// copy, passing over an image that fails to load, and carrying the
// framing switch once the diagnostics page turns it on. For the same
// artwork the two pages draw the same band.
//
// The artwork is the backend's (`page.hero` of
// `POST /api/watch-order/:id/franchise`; which artwork that is, is
// asserted in backend/src/api/franchise_hero_test.rs). The recorded
// answer (./watch-order-answers.ts) carries what the franchise's
// entries hold, which here is none; each scenario puts in its place the
// artwork it is about, as the route does from what the app holds, or,
// for a show it holds no wide image of, from the one read of that show's
// detail it makes (backend/src/api/franchise_hero_read_test.rs).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { restoreWindowScroll, scrollWindowTo, setReducedMotion } from './motion';
import { recordedAnswer, type ScenarioInputs } from './watch-order-answers';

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
import FranchisePage from '../../src/routes/anime/[id]/franchise/+page.svelte';
import {
	__resetApiBaseForTests,
	type AiringStatus,
	type Artwork,
	type AvailabilityResponse,
	type Config,
	type Franchise,
	type FranchiseEntry,
	type FranchiseView,
	type HistoryRowByKitsu,
	type KitsuAnimeRef,
	type KitsuEpisode,
	type LinkOutcome
} from '../../src/lib/api';
import { appLinkDeps } from '../../src/lib/history/link-deps';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { failedHeroImages, heroImageRatios } from '../../src/lib/hero/framing';
import { beginImageVisit } from '../../src/lib/images/failed-images';
import { HERO_FRAMINGS, HERO_PREFS_STORAGE_KEY, type HeroFraming } from '../../src/lib/hero/prefs';
import { m } from '../../src/lib/paraglide/messages';
import { availabilityAnswer } from '../answers';

const SUITE = 'franchise-page-banner';

/** The show the franchise is named after, and the page's banner is of. */
const LEAD = '10';
/** The show the page is opened from. */
const OPENED = '42';

const COVER = `https://media.kitsu.app/anime/${LEAD}/cover_image/large.jpg`;
const COVER_WHOLE = `https://media.kitsu.app/anime/${LEAD}/cover_image/original.jpg`;
const POSTER = `https://media.kitsu.app/anime/${LEAD}/poster_image/large.jpg`;
const BANNER = `https://s4.anilist.co/file/anilistcdn/media/anime/banner/${LEAD}.jpg`;

const cover = { tiny: null, small: null, large: COVER, original: COVER_WHOLE };
const poster = { tiny: null, small: null, medium: null, large: POSTER, original: null };

/** AniList's banner in the cover's place, as a show's detail stores it. */
const bannerAsCover = { tiny: null, small: null, large: BANNER, original: BANNER };

/** Each holding of artwork the app can have of a show. */
const ART = {
	banner: { anilist_banner: BANNER, cover_image: cover, poster_image: poster },
	// A show Kitsu has no cover for, whose detail was read: by its own
	// page, or by the franchise page for want of a wide image.
	read: { anilist_banner: BANNER, cover_image: bannerAsCover, poster_image: poster },
	cover: { cover_image: cover, poster_image: poster },
	poster: { cover_image: null, poster_image: poster },
	none: { cover_image: null, poster_image: null }
} satisfies Record<string, Artwork>;

const entry = (id: string, title: string, start: string): FranchiseEntry => ({
	id,
	title,
	subtype: 'TV',
	start,
	episodes: 12,
	status: 'finished',
	poster: null,
	cover: null
});

const franchise = (complete: boolean): Franchise => ({
	anchor: OPENED,
	name: 'Saga',
	name_from: LEAD,
	entries: [entry(LEAD, 'Saga', '2010-01-01'), entry(OPENED, 'Saga: Second Arc', '2012-01-01')],
	links: [[LEAD, OPENED]],
	versions: [],
	films: [],
	sides: [],
	recaps: [],
	parents: {},
	complete
});

type GlobalLike = { EventSource?: unknown };
const g = globalThis as unknown as GlobalLike;
class SilentEventSource {
	addEventListener() {}
	close() {}
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
/** How many times the franchise page's answer was asked for. */
let franchiseReads = 0;

beforeEach(() => {
	franchiseReads = 0;
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	g.EventSource = SilentEventSource;
	localStorage.clear();
	failedHeroImages.clear();
	heroImageRatios.clear();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(async () => {
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
	localStorage.clear();
	restoreWindowScroll();
	await setReducedMotion(false);
});

/** The franchise page, its show's artwork being `art`. */
function openFranchise(art: Artwork, { complete = true }: { complete?: boolean } = {}) {
	setParams({ id: OPENED });
	server.use(
		http.post(`${API_BASE}/api/watch-order/${OPENED}/franchise`, () => {
			franchiseReads += 1;
			const inputs: ScenarioInputs = {
				route: 'franchise',
				id: OPENED,
				order: 'linked',
				franchise: franchise(complete),
				resumes: {}
			};
			const recorded = recordedAnswer<FranchiseView | undefined>(SUITE, inputs);
			if (!recorded?.page) return new HttpResponse(null, { status: 503 });
			return HttpResponse.json<FranchiseView>({
				...recorded,
				page: { ...recorded.page, hero: art }
			});
		})
	);
	app = mount(FranchisePage, { target });
}

/** The page of the show the franchise is named after, with the same artwork. */
function openShow(art: Artwork) {
	setParams({ id: LEAD });
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${LEAD}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(LEAD, 'Saga', 12),
				status: 'finished',
				...art
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/${LEAD}`, () =>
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
		http.get(`${API_BASE}/api/history/by-kitsu/${LEAD}`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/tmp'))
	);
	app = mount(DetailPage, { target });
}

function close() {
	if (app) unmount(app);
	app = null;
	target.replaceChildren();
}

function store(framing: string, source: string, controls = false) {
	localStorage.setItem(HERO_PREFS_STORAGE_KEY, JSON.stringify({ framing, source, controls }));
}
const stored = () => JSON.parse(localStorage.getItem(HERO_PREFS_STORAGE_KEY) ?? 'null');

const band = () => target.querySelector('section.hero:not(.hero-skeleton)');
const image = () => target.querySelector<HTMLImageElement>('section.hero img.hero-img');
const backdrop = () => target.querySelector<HTMLImageElement>('section.hero img.hero-backdrop');
const proxied = (url: string) => `url=${encodeURIComponent(url)}`;
const src = () => image()?.getAttribute('src') ?? '';
const framingClasses = () =>
	['framing-contain', 'framing-pillar', 'framing-focus'].filter((f) =>
		band()?.classList.contains(f)
	);
const switchButton = (label: string) =>
	Array.from(target.querySelectorAll('.hero-framing-switch button')).find(
		(b) => b.textContent?.trim() === label
	) as HTMLButtonElement;

/** The page's masthead is drawn: the band with it, whatever it holds. */
async function drawn(heading: string) {
	await vi.waitFor(
		() => {
			expect(target.querySelector('h1')?.textContent?.trim()).toBe(heading);
			expect(band()).not.toBeNull();
		},
		{ timeout: 5000 }
	);
}

/** What a band shows, as a viewer could tell two bands apart. */
function shown() {
	return {
		image: image()?.getAttribute('src') ?? null,
		backdrop: backdrop()?.getAttribute('src') ?? null,
		framing: framingClasses(),
		poster: band()?.classList.contains('hero-fallback') ?? false,
		grain: target.querySelector('section.hero .hero-grain') !== null,
		scrim: target.querySelector('section.hero .hero-scrim') !== null
	};
}

describe('the franchise page’s banner', () => {
	it('fills the height with AniList’s banner over a blurred copy when nothing is stored', async () => {
		openFranchise(ART.banner);
		await drawn('Saga');
		expect(src()).toContain(proxied(BANNER));
		expect(framingClasses()).toEqual(['framing-pillar']);
		expect(backdrop()?.getAttribute('src')).toBe(src());
	});

	it('fills the height with the whole Kitsu cover where there is no AniList banner', async () => {
		openFranchise(ART.cover);
		await drawn('Saga');
		expect(src()).toContain(proxied(COVER_WHOLE));
		expect(framingClasses()).toEqual(['framing-pillar']);
		expect(backdrop()?.getAttribute('src')).toBe(src());
	});

	it('draws the blurred poster, uncropped by any framing, for a show with no banner or cover', async () => {
		store('focus', 'anilist');
		openFranchise(ART.poster);
		await drawn('Saga');
		expect(src()).toContain(proxied(POSTER));
		expect(band()?.classList.contains('hero-fallback')).toBe(true);
		expect(framingClasses()).toEqual([]);
		expect(backdrop()).toBeNull();
	});

	it('draws the banner its read of the show found, for a show Kitsu has no cover for', async () => {
		openFranchise(ART.read);
		await drawn('Saga');
		expect(src()).toContain(proxied(BANNER));
		expect(band()?.classList.contains('hero-fallback')).toBe(false);
		expect(framingClasses()).toEqual(['framing-pillar']);
		expect(backdrop()?.getAttribute('src')).toBe(src());
		// The banner came with the page's one answer.
		expect(franchiseReads).toBe(1);
	});

	// The backend waits for that read a second and a half at most. A
	// slower one leaves the answer the poster and stores what it finds:
	// the page keeps the poster it drew, and it is the next opening,
	// the next answer, that brings the banner.
	it('keeps the poster it was answered with, and draws the banner on its next opening', async () => {
		openFranchise(ART.poster);
		await drawn('Saga');
		expect(src()).toContain(proxied(POSTER));
		expect(band()?.classList.contains('hero-fallback')).toBe(true);
		// One answer, drawn: the page has not asked for another.
		expect(franchiseReads).toBe(1);
		close();

		openFranchise(ART.read);
		await drawn('Saga');
		expect(src()).toContain(proxied(BANNER));
		expect(band()?.classList.contains('hero-fallback')).toBe(false);
		expect(franchiseReads).toBe(2);
	});

	// A history link answered while the page is on screen reads the page
	// again and draws that answer over the one shown. By then a read the
	// backend left running may have stored the banner: the rows follow
	// the new answer, and the band stays the one the page drew.
	it('keeps the band it drew when a link reads the page again, while the rest follows', async () => {
		setParams({ id: OPENED });
		server.use(
			http.post(`${API_BASE}/api/history/link`, () =>
				HttpResponse.json<LinkOutcome>({ kitsu_id: OPENED, linked: [] })
			),
			http.post(`${API_BASE}/api/watch-order/${OPENED}/franchise`, () => {
				franchiseReads += 1;
				const inputs: ScenarioInputs = {
					route: 'franchise',
					id: OPENED,
					order: 'linked',
					franchise: franchise(true),
					resumes: {}
				};
				const recorded = recordedAnswer<FranchiseView | undefined>(SUITE, inputs);
				if (!recorded?.page) return new HttpResponse(null, { status: 503 });
				const again = franchiseReads > 1;
				return HttpResponse.json<FranchiseView>({
					...recorded,
					page: {
						...recorded.page,
						hero: again ? ART.read : ART.poster,
						// What a link changes: the title being watched.
						resume:
							again && recorded.page.start
								? { entry: recorded.page.start, episode: 3, position: 1 }
								: null
					}
				});
			})
		);
		app = mount(FranchisePage, { target });
		await drawn('Saga');
		expect(src()).toContain(proxied(POSTER));
		const resume = () =>
			[...target.querySelectorAll('a')].some(
				(a) => a.textContent?.trim() === m.watchorder_franchise_resume()
			);
		expect(resume()).toBe(false);

		await appLinkDeps().link('listing:saga', ['listing:saga'], OPENED);
		await vi.waitFor(() => expect(resume()).toBe(true));
		expect(franchiseReads).toBe(2);
		expect(src()).toContain(proxied(POSTER));
		expect(band()?.classList.contains('hero-fallback')).toBe(true);
	});

	it('keeps the band, on the show’s accent, for a show with no artwork', async () => {
		openFranchise(ART.none);
		await drawn('Saga');
		expect(image()).toBeNull();
		expect(backdrop()).toBeNull();
		expect(band()).not.toBeNull();
	});

	it('falls back from an image that fails to load, to the cover, the poster, and nothing', async () => {
		// happy-dom never fetches an <img>'s source; the `error` a 404 from
		// the image route would raise is fired here.
		openFranchise(ART.banner);
		await drawn('Saga');
		expect(src()).toContain(proxied(BANNER));

		image()!.dispatchEvent(new Event('error'));
		await vi.waitFor(() => expect(src()).toContain(proxied(COVER_WHOLE)));
		expect(framingClasses()).toEqual(['framing-pillar']);
		expect(backdrop()?.getAttribute('src')).toBe(src());

		image()!.dispatchEvent(new Event('error'));
		await vi.waitFor(() => expect(src()).toContain(proxied(COVER)));

		image()!.dispatchEvent(new Event('error'));
		await vi.waitFor(() => expect(src()).toContain(proxied(POSTER)));
		expect(band()?.classList.contains('hero-fallback')).toBe(true);
		expect(framingClasses()).toEqual([]);
		expect(backdrop()).toBeNull();

		image()!.dispatchEvent(new Event('error'));
		await vi.waitFor(() => expect(image()).toBeNull());
		expect(band()).not.toBeNull();
	});

	it('asks again for an image that failed on the show’s own page, once the reader has moved on to this one', async () => {
		openShow(ART.banner);
		await drawn('Saga');
		await vi.waitFor(() => expect(src()).toContain(proxied(BANNER)));
		image()!.dispatchEvent(new Event('error'));
		await vi.waitFor(() => expect(src()).toContain(proxied(COVER_WHOLE)));
		close();

		// The app navigated from the show's page to the franchise's.
		beginImageVisit();
		openFranchise(ART.banner);
		await drawn('Saga');
		expect(src()).toContain(proxied(BANNER));
	});

	it.each([
		['top', [], COVER, false],
		['contain', ['framing-contain'], BANNER, true],
		['pillar', ['framing-pillar'], BANNER, true],
		['focus', ['framing-focus'], BANNER, false]
	] as const)('draws the stored framing: %s', async (framing, classes, picked, backed) => {
		// The top crop is the one framing drawn from Kitsu's sized cover.
		store(framing, framing === 'top' ? 'kitsu' : 'anilist');
		openFranchise(ART.banner);
		await drawn('Saga');
		expect(src()).toContain(proxied(picked));
		expect(framingClasses()).toEqual(classes);
		expect(backdrop() !== null).toBe(backed);
	});

	describe.each(Object.entries(ART))('with %s artwork', (_name, art) => {
		it.each(HERO_FRAMINGS.flatMap((f) => [[f, 'anilist'] as const, [f, 'kitsu'] as const]))(
			'draws the band the show’s own page draws, framed %s from %s',
			async (framing: HeroFraming, source) => {
				store(framing, source);
				openShow(art);
				await drawn('Saga');
				// The show's page draws its band once its detail lands.
				await vi.waitFor(() => expect(image() !== null).toBe(art.poster_image !== null));
				const show = shown();
				close();

				openFranchise(art);
				await drawn('Saga');
				expect(shown()).toEqual(show);
			}
		);
	});

	it('draws the banner of a franchise read only in part', async () => {
		openFranchise(ART.banner, { complete: false });
		await drawn('Saga');
		expect(src()).toContain(proxied(BANNER));
		expect(framingClasses()).toEqual(['framing-pillar']);
		expect(backdrop()).not.toBeNull();
	});

	it('shows no framing switch until the diagnostics page turns it on', async () => {
		openFranchise(ART.banner);
		await drawn('Saga');
		expect(target.querySelector('.hero-framing-switch')).toBeNull();
	});

	it('carries the framing switch inside the band once it is turned on, and a choice applies at once and is kept', async () => {
		store('pillar', 'anilist', true);
		const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
		openFranchise(ART.banner);
		await drawn('Saga');
		expect(target.querySelector('section.hero .hero-framing-switch')).not.toBeNull();

		switchButton(m.hero_framing_focus()).click();
		await vi.waitFor(() => expect(framingClasses()).toEqual(['framing-focus']));
		expect(backdrop()).toBeNull();
		expect(reload).not.toHaveBeenCalled();
		// The show's page reads the same stored choice.
		expect(stored()).toEqual({ framing: 'focus', source: 'anilist', controls: true });
		reload.mockRestore();
	});

	describe('the shape an image was measured to have', () => {
		/** The band's image decodes at `width` by `height`. */
		function decodes(width: number, height: number) {
			const img = image()!;
			Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true });
			Object.defineProperty(img, 'naturalHeight', { value: height, configurable: true });
			img.dispatchEvent(new Event('load'));
		}
		const ratio = () => image()?.style.getPropertyValue('--ratio') ?? '';

		it('is the shape the show’s band is drawn at when the show is opened again', async () => {
			openShow(ART.cover);
			await drawn('Saga');
			expect(ratio()).toBe('');
			decodes(1920, 1080);
			await vi.waitFor(() => expect(Number(ratio())).toBeCloseTo(1920 / 1080));
			close();

			openShow(ART.cover);
			await drawn('Saga');
			// At once, before the image has decoded again.
			expect(Number(ratio())).toBeCloseTo(1920 / 1080);
		});

		it('is not the shape another image of the same show is drawn at', async () => {
			// The franchise page, knowing only the show's poster, measures
			// the poster. The show's own page then has its banner.
			openFranchise(ART.poster);
			await drawn('Saga');
			decodes(550, 780);
			await vi.waitFor(() => expect(Number(ratio())).toBeCloseTo(550 / 780));
			close();

			openShow(ART.banner);
			await drawn('Saga');
			expect(src()).toContain(proxied(BANNER));
			expect(ratio()).toBe('');
		});

		it('is the shape the franchise page draws the same show’s image at', async () => {
			openShow(ART.cover);
			await drawn('Saga');
			decodes(1920, 1080);
			await vi.waitFor(() => expect(Number(ratio())).toBeCloseTo(1920 / 1080));
			close();

			openFranchise(ART.cover);
			await drawn('Saga');
			expect(Number(ratio())).toBeCloseTo(1920 / 1080);
		});
	});

	it('keeps the masthead out of the band’s frame, after it in the page', async () => {
		openFranchise(ART.banner);
		await drawn('Saga');
		const frame = target.querySelector('.hero-frame')!;
		const masthead = target.querySelector('.masthead')!;
		expect(frame.contains(masthead)).toBe(false);
		expect(frame.compareDocumentPosition(masthead) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		// The band's own darkening is drawn, as on the show's page. Where
		// the masthead sits against the band is a layout question, held
		// in the packaged app (electron/e2e/franchise-hero.spec.ts).
		expect(target.querySelector('section.hero .hero-scrim')).not.toBeNull();
	});

	describe.each([
		['under reduced motion', true],
		['with motion on', false]
	] as const)('%s', (_mode, reduced) => {
		beforeEach(() => setReducedMotion(reduced));

		it('scrolls past the banner', async () => {
			openFranchise(ART.banner);
			await drawn('Saga');
			expect(image()!.style.transform).toContain('translate3d(0, 0px, 0)');

			await scrollWindowTo(200);
			// A quarter of the scroll with motion on; still under reduced motion.
			expect(image()!.style.transform).toContain(
				reduced ? 'translate3d(0, 0px, 0)' : 'translate3d(0, 50px, 0)'
			);
			expect(backdrop()!.style.transform).toContain(
				reduced ? 'translate3d(0, 0px, 0)' : 'translate3d(0, 50px, 0)'
			);
		});
	});
});
