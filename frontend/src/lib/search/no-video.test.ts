import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { cardLine, liveHitLine, noVideo } from './no-video';

describe('noVideo', () => {
	const finished = { id: 'a', status: 'finished' };

	it('marks a finished show only on a "no" verdict', () => {
		expect(noVideo({ a: false }, finished)).toBe(true);
		expect(noVideo({ a: true }, finished)).toBe(false);
		expect(noVideo({}, finished)).toBe(false);
	});

	it('never marks a show on air, still to come, or of no known status', () => {
		for (const status of ['current', 'upcoming', 'unreleased', 'tba', null, undefined]) {
			expect(noVideo({ a: false }, { id: 'a', status }), String(status)).toBe(false);
		}
	});

	it('marks exactly the finished shows with a "no"', () => {
		fc.assert(
			fc.property(
				fc.option(fc.boolean(), { nil: undefined }),
				fc.option(fc.constantFrom('finished', 'current', 'upcoming', 'unreleased', 'tba'), {
					nil: null
				}),
				(verdict, status) => {
					const verdicts: Record<string, boolean> = verdict === undefined ? {} : { a: verdict };
					expect(noVideo(verdicts, { id: 'a', status })).toBe(
						verdict === false && status === 'finished'
					);
				}
			)
		);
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
