// A click that waits for an answer acts on it only while it still
// holds the page.

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { whileHeld } from './held';

describe('whileHeld', () => {
	it('hands back what is known at once, in the same turn, held or not', () => {
		expect(whileHeld(7, () => false)).toBe(7);
		expect(whileHeld(null, () => true)).toBeNull();
	});

	it('hands back what lands while the action still holds the page', async () => {
		await expect(whileHeld(Promise.resolve(7), () => true)).resolves.toBe(7);
	});

	it('drops what lands once the action no longer holds the page', async () => {
		let held = true;
		const landed = whileHeld(Promise.resolve(7), () => held);
		held = false;
		await expect(landed).resolves.toBeNull();
	});

	it('asks whether the action holds the page when the answer lands, not before', async () => {
		await fc.assert(
			fc.asyncProperty(fc.integer(), fc.boolean(), fc.boolean(), async (value, before, after) => {
				let held = before;
				const landed = whileHeld(Promise.resolve(value), () => held);
				held = after;
				expect(await landed).toBe(after ? value : null);
			})
		);
	});
});
