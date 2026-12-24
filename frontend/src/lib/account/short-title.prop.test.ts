import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { SHORT_TITLE_MAX, shortTitle } from './show-name';

const segments = (text: string) =>
	[...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map(
		(s) => s.segment
	);

/** Titles up to ninety characters, most of them past forty: random
 *  graphemes, and words of letters, CJK, Arabic, emoji with joiners and
 *  modifiers, flags and combining marks between spaces of several kinds,
 *  dashes and colons. */
const title = fc.oneof(
	fc.string({ unit: 'grapheme', maxLength: 90, size: 'max' }),
	fc.string({ unit: 'grapheme', minLength: 35, maxLength: 90 }),
	fc
		.array(
			fc.constantFrom(
				'a',
				'b',
				' ',
				' ',
				' ',
				'\u3000',
				'\u00a0',
				'\n',
				'-',
				'–',
				':',
				',',
				';',
				'葬',
				'フ',
				'ش',
				'👨‍👩‍👧',
				'👍🏽',
				'🇯🇵',
				'e\u0301',
				'ё',
				'…'
			),
			{ minLength: 20, maxLength: 90, size: 'max' }
		)
		.map((parts) => parts.join(''))
);

describe('shortTitle, by property', () => {
	it('leaves a title that fits as it is', () => {
		fc.assert(
			fc.property(title, (t) => {
				if (segments(t).length <= SHORT_TITLE_MAX) expect(shortTitle(t)).toBe(t);
			})
		);
	});

	it('cuts a longer one to whole characters of it and a "…", forty at most', () => {
		fc.assert(
			fc.property(title, (t) => {
				const whole = segments(t);
				if (whole.length <= SHORT_TITLE_MAX) return;
				const short = shortTitle(t);
				expect(short.endsWith('…')).toBe(true);
				const kept = segments(short.slice(0, -1));
				expect(kept).toEqual(whole.slice(0, kept.length));
				expect(kept.length + 1).toBeLessThanOrEqual(SHORT_TITLE_MAX);
				// No space, dash or colon left before the "…".
				expect(kept.at(-1)?.trim()).not.toBe('');
				expect(kept.at(-1) ?? '').not.toMatch(/^[\p{Pd}:;,]$/u);
			})
		);
	});

	it('is the same when cut again', () => {
		fc.assert(
			fc.property(title, (t) => {
				const once = shortTitle(t);
				expect(shortTitle(once)).toBe(once);
			})
		);
	});
});

describe('shortTitle with any limit, by property', () => {
	it('is never longer than the limit, the "…" at least', () => {
		fc.assert(
			fc.property(title, fc.integer({ min: -3, max: 60 }), (t, max) => {
				expect(segments(shortTitle(t, max)).length).toBeLessThanOrEqual(Math.max(max, 1));
			})
		);
	});
});
