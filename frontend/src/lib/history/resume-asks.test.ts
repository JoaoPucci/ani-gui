import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { clickMode, stepsCapOf } from './resume-asks';

const audio = fc.constantFrom<'sub' | 'dub'>('sub', 'dub');

describe('clickMode', () => {
	it('plays in the audio the viewer took for the click, whatever the show and settings say', () => {
		fc.assert(
			fc.property(audio, audio, audio, (asked, show, settings) => {
				expect(clickMode(asked, () => show, 'k1', settings)).toBe(asked);
			})
		);
	});

	it("otherwise plays in the show's audio, else the settings'", () => {
		expect(
			clickMode(undefined, (_, fallback) => (fallback === 'sub' ? 'dub' : 'sub'), 'k1', 'sub')
		).toBe('dub');
		expect(clickMode(undefined, undefined, 'k1', 'dub')).toBe('dub');
	});

	it("hands the show's choice the show and the settings' audio", () => {
		const seen: unknown[] = [];
		clickMode(undefined, (id, fallback) => (seen.push(id, fallback), fallback), 'k9', 'dub');
		expect(seen).toEqual(['k9', 'dub']);
	});
});

describe('stepsCapOf', () => {
	it("asks with stepsCap's answer from the settled cap", () => {
		expect(stepsCapOf((id, cap) => (id === 'k1' && cap === 4 ? 12 : null), 'k1', 4)).toBe(12);
	});

	it('keeps the settled cap without one', () => {
		fc.assert(
			fc.property(fc.option(fc.integer({ min: 0, max: 5000 }), { nil: null }), (cap) => {
				expect(stepsCapOf(undefined, 'k1', cap)).toBe(cap);
			})
		);
	});
});
