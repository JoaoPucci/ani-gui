import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { showNameOf } from './show-name';
import { isSingleVideo } from '$lib/detail/play-label';

const show = fc.record(
	{
		canonical_title: fc.option(fc.string(), { nil: null }),
		subtype: fc.option(fc.constantFrom('TV', 'movie', 'OVA', 'ONA', 'special'), { nil: null }),
		episode_count: fc.option(fc.integer({ min: 0, max: 2000 }), { nil: null }),
		status: fc.option(fc.constantFrom('finished', 'current', 'upcoming'), { nil: null })
	},
	{ requiredKeys: [] }
);

describe('showNameOf, by property', () => {
	it("names the show by its title, or by the play's when it has none", () => {
		fc.assert(
			fc.property(fc.option(show, { nil: null }), fc.string(), (s, title) => {
				const name = showNameOf(s, title);
				expect(name.title).toBe(s?.canonical_title ? s.canonical_title : title);
			})
		);
	});

	it('calls it one video exactly when the rest of the app does', () => {
		fc.assert(
			fc.property(fc.option(show, { nil: null }), fc.string(), (s, title) => {
				expect(showNameOf(s, title).single).toBe(
					isSingleVideo(s?.subtype, s?.episode_count, s?.status)
				);
			})
		);
	});

	it('is a series whenever there is no record of the show', () => {
		fc.assert(
			fc.property(fc.string(), (title) => {
				expect(showNameOf(null, title)).toEqual({ title, single: false });
			})
		);
	});
});
