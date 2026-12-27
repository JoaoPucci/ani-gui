import { describe, expect, it, vi } from 'vitest';
import { createKeptLands } from './kept-lands';

// What was kept for Home's Continue rows, held with the switch on until
// a row's wait is given up.

describe('createKeptLands', () => {
	it('checks a row given up from what was kept, once, and gives up one with nothing held', () => {
		const given: string[] = [];
		const landed: string[] = [];
		const lands = createKeptLands((row) => given.push(row));
		lands.hold('kept', () => {
			landed.push('kept');
			return true;
		});
		lands.giveUp('kept');
		lands.giveUp('none');
		expect(landed).toEqual(['kept']);
		expect(given).toEqual(['none']);
		// Held once: given up again, it is given up.
		lands.giveUp('kept');
		expect(given).toEqual(['none', 'kept']);
	});

	it('gives up a row whose held land no longer checks it', () => {
		const given: string[] = [];
		const lands = createKeptLands((row) => given.push(row));
		lands.hold('a', () => false);
		lands.giveUp('a');
		expect(given).toEqual(['a']);
	});

	it('gives up a row whose held land throws, logging the throw, and goes on', () => {
		const given: string[] = [];
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const lands = createKeptLands((row) => given.push(row));
			lands.hold('a', () => {
				throw new Error('page');
			});
			expect(() => lands.giveUp('a')).not.toThrow();
			expect(given).toEqual(['a']);
			expect(errors).toHaveBeenCalledTimes(1);
			lands.hold('b', () => {
				throw new Error('page');
			});
			expect(lands.land('b')).toBe(false);
		} finally {
			errors.mockRestore();
		}
	});

	it('says whether a row was landed, without giving it up', () => {
		const given: string[] = [];
		const lands = createKeptLands((row) => given.push(row));
		lands.hold('a', () => true);
		expect(lands.land('a')).toBe(true);
		expect(lands.land('a')).toBe(false);
		expect(lands.land('b')).toBe(false);
		expect(given).toEqual([]);
	});
});
