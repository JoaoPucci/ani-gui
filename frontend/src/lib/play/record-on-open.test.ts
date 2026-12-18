import { describe, it, expect, vi } from 'vitest';
import { openThenRecord } from './record-on-open';

describe('openThenRecord', () => {
	it('records once the player opened, and says it did', async () => {
		const log: string[] = [];
		let land!: () => void;
		const pending = openThenRecord(
			() =>
				new Promise<void>((r) => {
					log.push('open');
					land = r;
				}),
			() => log.push('record')
		);
		await Promise.resolve();
		expect(log).toEqual(['open']);
		land();
		expect(await pending).toBe(true);
		expect(log).toEqual(['open', 'record']);
	});

	it('records nothing when the navigation to the player fails', async () => {
		const record = vi.fn();
		expect(await openThenRecord(() => Promise.reject(new Error('aborted')), record)).toBe(false);
		expect(record).not.toHaveBeenCalled();
	});

	it('records nothing when opening the player throws', async () => {
		const record = vi.fn();
		const open = () => {
			throw new Error('no router');
		};
		expect(await openThenRecord(open, record)).toBe(false);
		expect(record).not.toHaveBeenCalled();
	});

	it('takes an open that returns nothing as opened', async () => {
		const record = vi.fn();
		expect(await openThenRecord(() => undefined, record)).toBe(true);
		expect(record).toHaveBeenCalledTimes(1);
	});
});
