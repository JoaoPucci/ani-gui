// What a show's hero band draws: the picked image at the image proxy,
// its framing, and whether a blurred copy backs it.
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { heroBandView } from './band';
import { pickHeroImage, type HeroImageInput } from './framing';
import { HERO_FRAMINGS, HERO_SOURCES, type HeroPrefs } from './prefs';

const API = 'http://127.0.0.1:42337';
type WinHolder = { window?: { aniGui?: { apiBase?: string } } };
const g = globalThis as unknown as WinHolder;

beforeEach(() => {
	g.window = { aniGui: { apiBase: API } };
});
afterEach(() => {
	delete g.window;
});

const cover = {
	tiny: 'https://k/c-tiny.jpg',
	small: 'https://k/c-small.jpg',
	large: 'https://k/c-large.jpg',
	original: 'https://k/c-original.jpg'
};
const poster = {
	tiny: 'https://k/p-tiny.jpg',
	small: 'https://k/p-small.jpg',
	medium: 'https://k/p-medium.jpg',
	large: 'https://k/p-large.jpg',
	original: 'https://k/p-original.jpg'
};
const banner = 'https://a/banner.jpg';

const art = (over: Partial<HeroImageInput> = {}): HeroImageInput => ({
	anilist_banner: banner,
	cover_image: cover,
	poster_image: poster,
	...over
});
const prefs = (framing: HeroPrefs['framing'], source: HeroPrefs['source'] = 'anilist') => ({
	framing,
	source
});
const proxied = (url: string) => `${API}/api/image?url=${encodeURIComponent(url)}`;
const none = new Set<string>();

describe('heroBandView', () => {
	it('draws AniList’s banner at the band’s height over a blurred copy by default', () => {
		expect(heroBandView(art(), prefs('pillar'), none)).toEqual({
			url: proxied(banner),
			raw: banner,
			origin: 'anilist',
			isCover: true,
			framing: 'pillar',
			backdrop: true
		});
	});

	it('draws the whole Kitsu cover the same way where AniList has no banner', () => {
		expect(heroBandView(art({ anilist_banner: null }), prefs('pillar'), none)).toMatchObject({
			raw: cover.original,
			origin: 'kitsu',
			isCover: true,
			framing: 'pillar',
			backdrop: true
		});
	});

	it('backs the image with its blurred copy under the framings that can leave the sides bare', () => {
		expect(heroBandView(art(), prefs('contain'), none).backdrop).toBe(true);
		expect(heroBandView(art(), prefs('pillar'), none).backdrop).toBe(true);
		expect(heroBandView(art(), prefs('focus'), none).backdrop).toBe(false);
		expect(heroBandView(art(), prefs('top'), none).backdrop).toBe(false);
	});

	it('draws the poster as the fallback, in no framing and with no copy behind it', () => {
		for (const framing of HERO_FRAMINGS) {
			expect(
				heroBandView(art({ anilist_banner: null, cover_image: null }), prefs(framing), none)
			).toEqual({
				url: proxied(poster.large),
				raw: poster.large,
				origin: 'poster',
				isCover: false,
				framing: null,
				backdrop: false
			});
		}
	});

	it('draws no image when the show has none', () => {
		expect(
			heroBandView(
				{ anilist_banner: null, cover_image: null, poster_image: null },
				prefs('pillar'),
				none
			)
		).toEqual({
			url: null,
			raw: null,
			origin: null,
			isCover: false,
			framing: null,
			backdrop: false
		});
	});

	it('passes over an image that failed to load, down to none', () => {
		const failed = new Set<string>();
		const seen: (string | null)[] = [];
		for (;;) {
			const band = heroBandView(art(), prefs('pillar'), failed);
			seen.push(band.raw);
			if (band.raw === null) break;
			failed.add(band.raw);
		}
		expect(seen).toEqual([
			banner,
			cover.original,
			cover.large,
			cover.small,
			poster.large,
			poster.medium,
			poster.original,
			null
		]);
	});

	it('keeps the framing, without a copy behind it, where the image has no address to load from', () => {
		// No backend to ask: the image proxy has no address.
		delete g.window;
		expect(heroBandView(art(), prefs('pillar'), none)).toMatchObject({
			url: null,
			raw: banner,
			isCover: true,
			framing: 'pillar',
			backdrop: false
		});
	});

	const bag = (slots: string[]) =>
		fc.option(
			fc.record(
				Object.fromEntries(
					slots.map((s) => [s, fc.option(fc.constant(`https://k/${s}.jpg`), { nil: null })])
				)
			),
			{ nil: null }
		);
	const anyArt = fc.record({
		anilist_banner: fc.option(fc.constant(banner), { nil: null }),
		cover_image: bag(['tiny', 'small', 'large', 'original']),
		poster_image: bag(['tiny', 'small', 'medium', 'large', 'original'])
	}) as fc.Arbitrary<HeroImageInput>;
	const anyPrefs = fc.record({
		framing: fc.constantFrom(...HERO_FRAMINGS),
		source: fc.constantFrom(...HERO_SOURCES)
	});

	it('draws the image the picker picks for a show’s page, whatever the artwork and preferences', () => {
		fc.assert(
			fc.property(anyArt, anyPrefs, (a, p) => {
				const pick = pickHeroImage(a, p, 'detail', none);
				const band = heroBandView(a, p, none);
				expect(band.raw).toBe(pick.url);
				expect(band.origin).toBe(pick.origin);
				expect(band.isCover).toBe(pick.isCover);
				expect(band.url).toBe(pick.url === null ? null : proxied(pick.url));
			})
		);
	});

	it('frames only a banner or a cover, and backs it only under fit and fill height', () => {
		fc.assert(
			fc.property(anyArt, anyPrefs, (a, p) => {
				const band = heroBandView(a, p, none);
				expect(band.framing).toBe(band.isCover ? p.framing : null);
				expect(band.backdrop).toBe(band.framing === 'contain' || band.framing === 'pillar');
			})
		);
	});
});
