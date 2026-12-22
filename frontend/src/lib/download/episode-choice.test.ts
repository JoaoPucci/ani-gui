import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { episodeChoice, opensOn } from './episode-choice';

const count = fc.option(fc.integer({ min: 0, max: 50 }), { nil: null });

describe('opensOn', () => {
	it('is the episode playing on the player, whatever the count', () => {
		fc.assert(
			fc.property(count, (maxEpisode) => {
				expect(opensOn({ showThisEpisode: true, maxEpisode })).toBe('this');
			})
		);
	});

	it('is the video itself for a show of one video, on either page, whatever the count', () => {
		fc.assert(
			fc.property(count, fc.boolean(), (maxEpisode, showThisEpisode) => {
				expect(opensOn({ showThisEpisode, maxEpisode, single: true })).toBe('this');
			})
		);
	});

	it('is All on the show page once a count is known, and Range until then', () => {
		fc.assert(
			fc.property(count, (maxEpisode) => {
				expect(opensOn({ showThisEpisode: false, maxEpisode })).toBe(
					maxEpisode !== null && maxEpisode > 0 ? 'all' : 'range'
				);
			})
		);
	});
});

describe('episodeChoice', () => {
	it('takes every press but All of a show without a count', () => {
		const choice = episodeChoice();
		expect(choice.press('all', null)).toBe(false);
		expect(choice.press('all', 12)).toBe(true);
		expect(choice.press('range', null)).toBe(true);
		expect(choice.press('this', null)).toBe(true);
	});

	it('keeps a Range that was pressed or typed in, and no other', () => {
		const choice = episodeChoice();
		expect(choice.keepsRange(false)).toBe(false);
		expect(choice.keepsRange(true)).toBe(true);
		choice.press('range', null);
		expect(choice.keepsRange(false)).toBe(true);
		choice.closed();
		expect(choice.keepsRange(false)).toBe(false);
	});

	it('is still Range after a press of All that did nothing', () => {
		const choice = episodeChoice();
		choice.press('range', null);
		choice.press('all', null);
		expect(choice.keepsRange(false)).toBe(true);
	});

	it('keeps Range exactly when it was the last press taken since the dialog opened', () => {
		type Step =
			| { kind: 'press'; mode: 'this' | 'range' | 'all'; max: number | null }
			| { kind: 'close' };
		const step: fc.Arbitrary<Step> = fc.oneof(
			fc
				.tuple(fc.constantFrom('this' as const, 'range' as const, 'all' as const), count)
				.map<Step>(([mode, max]) => ({ kind: 'press', mode, max })),
			fc.constant<Step>({ kind: 'close' })
		);
		fc.assert(
			fc.property(fc.array(step, { maxLength: 20 }), fc.boolean(), (steps, typed) => {
				const choice = episodeChoice();
				let last: string | null = null;
				for (const s of steps) {
					if (s.kind === 'close') {
						choice.closed();
						last = null;
					} else {
						const taken = s.mode !== 'all' || (s.max !== null && s.max > 0);
						expect(choice.press(s.mode, s.max)).toBe(taken);
						if (taken) last = s.mode;
					}
					expect(choice.keepsRange(typed)).toBe(typed || last === 'range');
				}
			})
		);
	});
});
