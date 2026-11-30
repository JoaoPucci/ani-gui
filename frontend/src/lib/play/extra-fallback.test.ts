import { describe, expect, it } from 'vitest';

import { playableWhileHidden, withoutHiddenExtra } from './extra-fallback';

describe('withoutHiddenExtra', () => {
	it('keeps every episode while extras can play', () => {
		expect(withoutHiddenExtra(12.5, 24, false)).toBe(12.5);
		expect(withoutHiddenExtra(13, 24, false)).toBe(13);
	});

	it('goes on from a hidden extra to the regular episode after it', () => {
		expect(withoutHiddenExtra(12.5, 24, true)).toBe(13);
		expect(withoutHiddenExtra(0.5, 24, true)).toBe(1);
		expect(withoutHiddenExtra(24.5, null, true)).toBe(25);
	});

	it('plays the last regular episode when no regular one follows the extra', () => {
		expect(withoutHiddenExtra(12.5, 12, true)).toBe(12);
		expect(withoutHiddenExtra(12.1, 12, true)).toBe(12);
	});

	it('takes a prologue numbered 0 on to episode 1', () => {
		expect(withoutHiddenExtra(0, 24, true)).toBe(1);
	});

	it('leaves regular episodes alone while extras are hidden', () => {
		expect(withoutHiddenExtra(1, 24, true)).toBe(1);
		expect(withoutHiddenExtra(13, 24, true)).toBe(13);
	});

	it('takes a whole episode past the count back to the last regular one', () => {
		expect(withoutHiddenExtra(13, 12, true)).toBe(12);
		expect(withoutHiddenExtra(14, 12, true)).toBe(12);
		expect(withoutHiddenExtra(13, 12, false)).toBe(13);
	});

	it('leaves a whole episode alone when the count is unknown', () => {
		expect(withoutHiddenExtra(13, null, true)).toBe(13);
	});

	it("holds an extra to Continue's cap and the route's count, a whole episode to the route's count alone", () => {
		expect(withoutHiddenExtra(12.5, 12, true, null)).toBe(12);
		expect(withoutHiddenExtra(13, 12, true, null)).toBe(13);
		expect(withoutHiddenExtra(20, 12, true, 24)).toBe(20);
		expect(withoutHiddenExtra(25, 30, true, 24)).toBe(24);
		expect(withoutHiddenExtra(12.5, null, true, 12)).toBe(12);
		// Held to the route's count below Continue's cap too.
		expect(withoutHiddenExtra(12.5, 14, true, 12)).toBe(12);
		expect(withoutHiddenExtra(10.5, 14, true, 12)).toBe(11);
	});
});

describe('playableWhileHidden', () => {
	it("holds the provider's count to the route's while extras cannot play", () => {
		expect(playableWhileHidden(14, 12, true)).toBe(12);
		expect(playableWhileHidden(10, 12, true)).toBe(10);
	});

	it('leaves the count alone while extras can play, or with the route count unknown', () => {
		expect(playableWhileHidden(14, 12, false)).toBe(14);
		expect(playableWhileHidden(14, null, true)).toBe(14);
		expect(playableWhileHidden(null, 12, true)).toBeNull();
	});
});
