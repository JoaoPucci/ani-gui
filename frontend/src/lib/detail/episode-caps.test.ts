import { describe, expect, it } from 'vitest';
import { heldCap } from './episode-caps';

describe('heldCap — the strip reaches the episodes an answer holds back', () => {
	it('draws as far as the last episode held back, past what plays', () => {
		// Eight play; nine to twelve exist and cannot be played now.
		expect(heldCap(8, 12)).toBe(12);
	});

	it('never draws less than the strip already would', () => {
		expect(heldCap(24, 12)).toBe(24);
		expect(heldCap(12, 12)).toBe(12);
	});

	it('leaves the strip as it was when nothing is held back', () => {
		expect(heldCap(8, null)).toBe(8);
		expect(heldCap(null, null)).toBeNull();
	});

	it('draws the held-back episodes when nothing else bounds the strip', () => {
		expect(heldCap(null, 12)).toBe(12);
	});
});
