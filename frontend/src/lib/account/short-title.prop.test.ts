import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { SHORT_TITLE_MAX, shortTitle } from './show-name';

const segments = (text: string) =>
	[...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map(
		(s) => s.segment
	);

/** Titles of any length, from graphemes of every kind: CJK, emoji with
 *  joiners and modifiers, flags, combining marks. */
const title = fc.oneof(
	fc.string({ unit: 'grapheme', maxLength: 90 }),
	fc.string({ unit: 'grapheme', minLength: 35, maxLength: 90 }),
	fc
		.array(fc.constantFrom('a', ' ', '葬', 'フ', '👨‍👩‍👧', '👍🏽', '🇯🇵', 'e\u0301', 'ё', ':', '…'), {
			maxLength: 90
		})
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
				expect(kept.at(-1)?.trim()).not.toBe('');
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
