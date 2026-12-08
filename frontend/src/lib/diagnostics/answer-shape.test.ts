import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { isListOf, isRecord } from './answer-shape';

describe('isRecord', () => {
	it('is a plain object, not null and not a list', () => {
		expect(isRecord({})).toBe(true);
		expect(isRecord({ a: 1 })).toBe(true);
		for (const v of [null, undefined, [], [{}], 'x', 0, true]) expect(isRecord(v)).toBe(false);
	});

	it('agrees with the definition for any value', () => {
		fc.assert(
			fc.property(fc.anything(), (v) => {
				expect(isRecord(v)).toBe(typeof v === 'object' && v !== null && !Array.isArray(v));
			})
		);
	});
});

describe('isListOf', () => {
	it('is a list whose every item passes', () => {
		expect(isListOf([], isRecord)).toBe(true);
		expect(isListOf([{}, { a: 1 }], isRecord)).toBe(true);
		expect(isListOf([{}, null], isRecord)).toBe(false);
		expect(isListOf({ 0: {} }, isRecord)).toBe(false);
		expect(isListOf(null, isRecord)).toBe(false);
	});
});
