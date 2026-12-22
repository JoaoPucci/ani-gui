import { describe, expect, it } from 'vitest';
import {
	defaultTrailFor,
	goesBack,
	labelCells,
	withSearchOrigin,
	yieldingSegment
} from './breadcrumb';
import { upFrom } from './breadcrumb-up';
import fc from 'fast-check';
import { m } from '$lib/paraglide/messages';
import { franchiseTrail } from '$lib/watch-order/franchise-page';

describe('defaultTrailFor', () => {
	it('returns a single Home segment on the home route', () => {
		expect(defaultTrailFor('/')).toEqual([{ label: m.breadcrumb_home() }]);
	});

	it('returns a single Home segment when the route id is null', () => {
		// Hard-loaded paths before SvelteKit has resolved the route id —
		// a one-segment trail keeps the breadcrumb visible without
		// claiming a child page until we know which one it is.
		expect(defaultTrailFor(null)).toEqual([{ label: m.breadcrumb_home() }]);
	});

	it('puts each top-level route under Home with a clickable parent', () => {
		// Each known route maps to a labelled child segment. The Home
		// parent must be href-set so clicking it walks back up the
		// tree. Labels resolve through Paraglide so a locale switch
		// re-renders them.
		const cases: Array<[string, string]> = [
			['/search', m.breadcrumb_search()],
			['/search?q=foo', m.breadcrumb_search()],
			['/settings', m.breadcrumb_settings()],
			['/diagnostics', m.breadcrumb_diagnostics()],
			['/about', m.breadcrumb_about()],
			['/play/[id]', m.breadcrumb_watching()]
		];
		for (const [route, label] of cases) {
			const trail = defaultTrailFor(route);
			expect(trail[0]).toEqual({ label: m.breadcrumb_home(), href: '/' });
			expect(trail[1]).toEqual({ label });
		}
	});

	it("holds a show page's title in its place while the show is read", () => {
		// The word stands in for the title, and is the label that gives
		// way: the top bar keeps it the title's room from the start, so
		// the title landing in its place moves nothing.
		const trail = defaultTrailFor('/anime/[id]', '/anime/42');
		expect(trail).toEqual([
			{ label: m.breadcrumb_home(), href: '/' },
			{ label: m.breadcrumb_anime(), show: true }
		]);
		expect(yieldingSegment(trail)).toBe(1);
	});

	it("holds a franchise page's whole trail while it is read: the show it was opened from, linked, then the page", () => {
		const trail = defaultTrailFor('/anime/[id]/franchise', '/anime/42/franchise');
		expect(trail).toEqual([
			{ label: m.breadcrumb_home(), href: '/' },
			{ label: m.breadcrumb_anime(), href: '/anime/42', show: true },
			{ label: m.watchorder_franchise_eyebrow() }
		]);
		// The trail the page lands with: the same segments, each with the
		// same fields.
		expect(trail.map((seg) => Object.keys(seg).sort())).toEqual(
			franchiseTrail({ opened_from: { id: '42', title: 'A title' } }).map((seg) =>
				Object.keys(seg).sort()
			)
		);
	});

	it("holds a franchise page's title unlinked where it is given no address", () => {
		expect(defaultTrailFor('/anime/[id]/franchise')[1]).toEqual({
			label: m.breadcrumb_anime(),
			show: true
		});
	});

	it('falls back to a bare Home parent for unknown routes', () => {
		// Defensive — a route added after the breadcrumb still renders
		// something rather than collapsing to "[empty]".
		expect(defaultTrailFor('/some-future-route')).toEqual([
			{ label: m.breadcrumb_home(), href: '/' }
		]);
	});
});

describe('withSearchOrigin', () => {
	const home = { label: m.breadcrumb_home(), href: '/' };
	const show = { label: 'Frieren' };

	it('names the search a page was opened from, between Home and the page', () => {
		expect(withSearchOrigin([home, show], '/search?q=frieren', '/anime/[id]')).toEqual([
			home,
			{ label: m.breadcrumb_search(), href: '/search?q=frieren' },
			show
		]);
	});

	it('leaves the trail alone when the page was not opened from a search', () => {
		for (const origin of [null, '/', '/anime/1', '/search', '/search?q=', '/searching?q=a']) {
			expect(withSearchOrigin([home, show], origin, '/anime/[id]')).toEqual([home, show]);
		}
	});

	it('leaves the search page its own trail', () => {
		const trail = defaultTrailFor('/search');
		expect(withSearchOrigin(trail, '/search?q=a', '/search')).toEqual(trail);
	});

	it('leaves an empty trail empty', () => {
		expect(withSearchOrigin([], '/search?q=a', '/anime/[id]')).toEqual([]);
	});

	it('does not name the search twice', () => {
		const trail = [home, { label: m.breadcrumb_search(), href: '/search?q=a' }, show];
		expect(withSearchOrigin(trail, '/search?q=a', '/anime/[id]')).toEqual(trail);
	});

	it('only ever adds the one crumb, and keeps the page last', () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.record({ label: fc.string(), href: fc.option(fc.string(), { nil: undefined }) }),
					{
						minLength: 1,
						maxLength: 5
					}
				),
				fc.option(fc.string(), { nil: null }),
				(trail, origin) => {
					const out = withSearchOrigin(trail, origin, '/anime/[id]');
					expect(out.length - trail.length).toBeGreaterThanOrEqual(0);
					expect(out.length - trail.length).toBeLessThanOrEqual(1);
					expect(out.at(-1)).toEqual(trail.at(-1));
				}
			)
		);
	});

	it('replays the run that drew `//` as the origin (fast-check seed 877037045)', () => {
		// This seed's 25th case draws the origin `//or%`, which the URL
		// parser refuses (a malformed host behind `//`); fast-check
		// shrank it to `//`. The property above failed on it before
		// searchOrigin caught the refusal.
		fc.assert(
			fc.property(
				fc.array(
					fc.record({ label: fc.string(), href: fc.option(fc.string(), { nil: undefined }) }),
					{ minLength: 1, maxLength: 5 }
				),
				fc.option(fc.string(), { nil: null }),
				(trail, origin) => {
					const out = withSearchOrigin(trail, origin, '/anime/[id]');
					expect(out.length - trail.length).toBeGreaterThanOrEqual(0);
					expect(out.length - trail.length).toBeLessThanOrEqual(1);
					expect(out.at(-1)).toEqual(trail.at(-1));
				}
			),
			{ seed: 877037045 }
		);
		expect(withSearchOrigin([home, show], '//', '/anime/[id]')).toEqual([home, show]);
	});
});

describe('upFrom', () => {
	it('walks up to the segment before the page the trail ends on', () => {
		expect(
			upFrom([
				{ label: 'Home', href: '/' },
				{ label: 'Show', href: '/anime/1', show: true },
				{ label: 'Ep 2' }
			])
		).toBe('/anime/1');
		expect(upFrom([{ label: 'Home' }])).toBe('/');
	});

	it('walks up to the last segment when the trail ends on a link', () => {
		// The player's trail for a film ends at the show: the page itself
		// is not named, so the show is the level above it.
		expect(
			upFrom([
				{ label: 'Home', href: '/' },
				{ label: 'A Film', href: '/anime/43', show: true }
			])
		).toBe('/anime/43');
	});
});

describe('goesBack', () => {
	it('goes back for the address of the page behind, and only for it', () => {
		expect(goesBack('/search?q=a', '/search?q=a')).toBe(true);
		expect(goesBack('/', '/search?q=a')).toBe(false);
		expect(goesBack('/search?q=a', null)).toBe(false);
	});
});

describe('yieldingSegment', () => {
	const home = { label: 'Home', href: '/' };
	const title = 'JoJo no Kimyou na Bouken Part 6: Stone Ocean';

	it("gives way with the show's title on the show page and in the player", () => {
		expect(
			yieldingSegment([home, { label: 'Search', href: '/search?q=jojo' }, { label: title }])
		).toBe(2);
		expect(yieldingSegment([home, { label: title, href: '/anime/1' }, { label: 'EP 3' }])).toBe(1);
	});

	it("gives way with the show's title even where another label is longer, as the episode's can be", () => {
		const show = { label: 'K', href: '/anime/1', show: true };
		expect(yieldingSegment([home, show, { label: 'Ep 1024' }])).toBe(1);
		// While the show is read, the word standing in for its title.
		expect(
			yieldingSegment([
				home,
				{ label: 'Anime', href: '/anime/1', show: true },
				{ label: 'Ep 1024' }
			])
		).toBe(1);
	});

	it('property: gives way with the last show title of a trail that has one, and the widest label of one that has none', () => {
		fc.assert(
			fc.property(
				fc.array(fc.record({ label: fc.string({ unit: 'grapheme' }), show: fc.boolean() }), {
					minLength: 1,
					maxLength: 6
				}),
				(trail) => {
					const shows = trail.map((seg, i) => (seg.show ? i : -1)).filter((i) => i !== -1);
					const i = yieldingSegment(trail);
					if (shows.length > 0) expect(i).toBe(shows.at(-1));
					else expect(i).toBe(yieldingSegment(trail.map(({ label }) => ({ label }))));
				}
			)
		);
	});

	it('takes the last of equally long labels, and nothing from an empty trail', () => {
		expect(
			yieldingSegment([{ label: 'Home', href: '/' }, { label: 'Anime' }, { label: 'About' }])
		).toBe(2);
		expect(yieldingSegment([])).toBe(-1);
	});

	it('counts a full-width title by the cells it draws', () => {
		expect(labelCells('Home')).toBe(4);
		expect(labelCells('進撃の巨人')).toBe(10);
		expect(labelCells('ｶﾞﾝﾀﾞﾑ')).toBe(6); // half-width kana and their marks stay narrow
		expect(labelCells('Ｆｕｌｌ')).toBe(8);
		expect(yieldingSegment([home, { label: 'Search', href: '/s' }, { label: '進撃の巨人' }])).toBe(
			2
		);
	});

	it('names a segment no other outlasts, and none after it as long', () => {
		fc.assert(
			fc.property(
				fc.array(fc.record({ label: fc.string({ unit: 'grapheme' }) }), {
					minLength: 1,
					maxLength: 6
				}),
				(trail) => {
					const i = yieldingSegment(trail);
					expect(i).toBeGreaterThanOrEqual(0);
					expect(i).toBeLessThan(trail.length);
					const len = labelCells;
					trail.forEach((seg, j) => {
						expect(len(seg.label)).toBeLessThanOrEqual(len(trail[i].label));
						if (j > i) expect(len(seg.label)).toBeLessThan(len(trail[i].label));
					});
				}
			)
		);
	});
});
