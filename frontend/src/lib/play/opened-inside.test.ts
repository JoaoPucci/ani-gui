// Continue onto a place kept inside a joined file.

import { beforeEach, describe, expect, it } from 'vitest';
import { openedInside } from './opened-inside';
import { readPosition, savePosition, type PositionStorage } from './watch-position';

let positions: PositionStorage;

beforeEach(() => {
	const data = new Map<string, string>();
	positions = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
});

describe('openedInside', () => {
	it('keeps the place under the file, where its later episode begins', () => {
		savePosition('7', 2, 300, 1440, positions);
		savePosition('7', 1, 900, 2868, positions);
		const steps = { resume: { episode: 1 }, resume_at: 1440 };
		expect(openedInside('7', 2, steps, positions)).toBe(true);
		expect(readPosition('7', 1, positions)).toBe(1440);
		expect(readPosition('7', 2, positions)).toBeNull();
	});

	it('changes nothing when Continue opens where the viewer left it', () => {
		savePosition('7', 2, 300, 1440, positions);
		for (const steps of [{ resume: { episode: 2 } }, undefined]) {
			expect(openedInside('7', 2, steps, positions)).toBe(false);
		}
		expect(readPosition('7', 2, positions)).toBe(300);
		expect(readPosition('7', 1, positions)).toBeNull();
	});

	it('keeps nothing for a place that is not one', () => {
		for (const at of [Number.NaN, -1]) {
			expect(openedInside('7', 2, { resume: { episode: 1 }, resume_at: at }, positions)).toBe(
				false
			);
		}
		expect(readPosition('7', 1, positions)).toBeNull();
	});
});
