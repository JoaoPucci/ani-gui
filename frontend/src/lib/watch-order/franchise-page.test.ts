import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { Artwork, FranchiseView, FranchiseWire } from '$lib/api';
import { franchiseTrail, keepDrawnBand } from './franchise-page';
import type { WatchOrderAnswer } from './loader';

describe('franchiseTrail', () => {
	it('reads Home, the show it was opened from, then Franchise', () => {
		// The show is the trail's title: the label that gives way, and
		// the one the top bar keeps its room for ($lib/breadcrumb).
		expect(
			franchiseTrail({
				opened_from: { id: '41410', title: "JoJo's Bizarre Adventure: Golden Wind" }
			})
		).toEqual([
			{ label: 'Home', href: '/' },
			{ label: "JoJo's Bizarre Adventure: Golden Wind", href: '/anime/41410', show: true },
			{ label: 'Franchise' }
		]);
	});

	it('keeps the word standing in for the show, linked back to it, where the page does not list the show', () => {
		// The trail the page opened with (defaultTrailFor): the page
		// landing then leaves the top bar as it was, the title's place
		// still held.
		expect(franchiseTrail({ opened_from: null }, '/anime/41410')).toEqual([
			{ label: 'Home', href: '/' },
			{ label: 'Anime', href: '/anime/41410', show: true },
			{ label: 'Franchise' }
		]);
	});

	it('leaves the stand-in unlinked where it is given no page to link back to', () => {
		expect(franchiseTrail({ opened_from: null })[1]).toEqual({ label: 'Anime', show: true });
	});

	it('always ends on Franchise, with the show, or the word standing in for it, between Home and it', () => {
		fc.assert(
			fc.property(
				fc.option(fc.record({ id: fc.stringMatching(/^\d{1,5}$/), title: fc.string() }), {
					nil: null
				}),
				fc.stringMatching(/^\d{1,5}$/),
				(from, id) => {
					const trail = franchiseTrail({ opened_from: from }, `/anime/${id}`);
					expect(trail[0]).toEqual({ label: 'Home', href: '/' });
					expect(trail.at(-1)).toEqual({ label: 'Franchise' });
					expect(trail).toHaveLength(3);
					expect(trail[1]).toEqual(
						from
							? { label: from.title, href: `/anime/${from.id}`, show: true }
							: { label: 'Anime', href: `/anime/${id}`, show: true }
					);
				}
			)
		);
	});
});

describe('keepDrawnBand', () => {
	const POSTER: Artwork = {
		cover_image: null,
		poster_image: { tiny: null, small: null, medium: null, large: 'p/large', original: null }
	};
	const BANNER: Artwork = {
		anilist_banner: 'banner',
		cover_image: { tiny: null, small: null, large: 'banner', original: 'banner' },
		poster_image: POSTER.poster_image
	};
	/** An answer whose page is named after `lead`, drawing `hero`, called `name`. */
	const answer = (lead: string, hero: Artwork, name = 'Saga'): WatchOrderAnswer<FranchiseView> => ({
		view: {
			order: 'linked',
			history: true,
			page: { name, art: { id: lead }, hero } as unknown as FranchiseWire
		}
	});
	const noPage: WatchOrderAnswer<FranchiseView> = {
		view: { order: 'linked', history: true, page: null }
	};

	it('keeps the band the page drew, and takes the rest from the read made again', () => {
		const kept = keepDrawnBand(answer('10', POSTER), answer('10', BANNER, 'Saga, read again'));
		expect(kept?.view?.page?.hero).toEqual(POSTER);
		expect(kept?.view?.page?.name).toBe('Saga, read again');
	});

	it('takes the new band when the page is now named after another title', () => {
		const kept = keepDrawnBand(answer('10', POSTER), answer('11', BANNER));
		expect(kept?.view?.page?.hero).toEqual(BANNER);
	});

	it('takes the answer as it came when no page was drawn', () => {
		const fresh = answer('10', BANNER);
		expect(keepDrawnBand(null, fresh)).toBe(fresh);
		expect(keepDrawnBand({ view: null }, fresh)).toBe(fresh);
		expect(keepDrawnBand(noPage, fresh)).toBe(fresh);
	});

	it('passes on an answer with no page, or none at all', () => {
		const shown = answer('10', POSTER);
		expect(keepDrawnBand(shown, null)).toBeNull();
		expect(keepDrawnBand(shown, { view: null })).toEqual({ view: null });
		expect(keepDrawnBand(shown, noPage)).toBe(noPage);
	});

	it('for any two answers, changes nothing but the band, and that only for the same title', () => {
		const art = fc.constantFrom(POSTER, BANNER);
		const one = fc.oneof(
			fc.constant(null),
			fc.constant<WatchOrderAnswer<FranchiseView>>({ view: null }),
			fc.constant(noPage),
			fc.tuple(fc.constantFrom('10', '11'), art, fc.string()).map(([l, h, n]) => answer(l, h, n))
		);
		fc.assert(
			fc.property(one, one, (shown, fresh) => {
				const kept = keepDrawnBand(shown, fresh);
				const drawn = shown?.view?.page ?? null;
				const read = fresh?.view?.page ?? null;
				if (!read) {
					expect(kept).toBe(fresh);
					return;
				}
				const same = drawn !== null && drawn.art.id === read.art.id;
				expect(kept?.view?.page?.hero).toEqual(same ? drawn.hero : read.hero);
				expect({ ...kept?.view?.page, hero: null }).toEqual({ ...read, hero: null });
				expect(kept?.view?.order).toBe(fresh?.view?.order);
				expect(kept?.view?.history).toBe(fresh?.view?.history);
			})
		);
	});
});
