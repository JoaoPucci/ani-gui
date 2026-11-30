import { describe, expect, it } from 'vitest';

import { withoutHiddenExtra } from './extra-fallback';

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

	it("holds an extra to Continue's cap and a whole episode to the route's count, each alone", () => {
		expect(withoutHiddenExtra(12.5, 12, true, null)).toBe(12);
		expect(withoutHiddenExtra(13, 12, true, null)).toBe(13);
		expect(withoutHiddenExtra(20, 12, true, 24)).toBe(20);
		expect(withoutHiddenExtra(25, 30, true, 24)).toBe(24);
		expect(withoutHiddenExtra(12.5, null, true, 12)).toBe(13);
	});
});
