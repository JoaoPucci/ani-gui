import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { cardLine, liveHitLine, noVideo } from './no-video';

describe('noVideo', () => {
	it('marks a card only on a "no" verdict', () => {
		expect(noVideo({ a: false }, { id: 'a' })).toBe(true);
		expect(noVideo({ a: true }, { id: 'a' })).toBe(false);
		expect(noVideo({}, { id: 'a' })).toBe(false);
	});
});

describe('cardLine', () => {
	const line = { type: 'TV', year: '1997', episodes: 276, rating: '7.4' };

	it('keeps the line as it is when the card is not marked', () => {
		expect(cardLine(false, line)).toEqual({ mark: false, ...line });
	});

	it('leads with the words when marked, keeps the type and year, and drops the count and rating', () => {
		expect(cardLine(true, line)).toEqual({
			mark: true,
			type: 'TV',
			year: '1997',
			episodes: null,
			rating: null
		});
	});

	it('never loses the type or the year, marked or not', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.string(),
				fc.option(fc.string(), { nil: null }),
				fc.option(fc.nat(), { nil: null }),
				fc.option(fc.string(), { nil: null }),
				(marked, type, year, episodes, rating) => {
					const out = cardLine(marked, { type, year, episodes, rating });
					expect(out.type).toBe(type);
					expect(out.year).toBe(year);
					expect(out.mark).toBe(marked);
				}
			)
		);
	});
});

describe('liveHitLine', () => {
	it('puts the words first when marked, then the year and type as released', () => {
		expect(liveHitLine(false, 'No video', '1997', 'TV')).toEqual(['1997', 'TV']);
		expect(liveHitLine(true, 'No video', '1997', 'TV')).toEqual(['No video', '1997', 'TV']);
		expect(liveHitLine(true, 'No video', null, 'TV')).toEqual(['No video', 'TV']);
	});
});
