import { describe, it, expect, vi } from 'vitest';
import { openThenRecord } from './record-on-open';

const landed = () => true;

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
			() => {
				log.push('landed?');
				return true;
			},
			() => log.push('record')
		);
		await Promise.resolve();
		expect(log).toEqual(['open']);
		land();
		expect(await pending).toBe(true);
		expect(log).toEqual(['open', 'landed?', 'record']);
	});

	it('records nothing when a later navigation overtook the one to the player', async () => {
		// SvelteKit's goto resolves, too, when a later navigation overtook
		// it: the page is somewhere else, and the player never opened.
		const record = vi.fn();
		expect(
			await openThenRecord(
				async () => {},
				() => false,
				record
			)
		).toBe(false);
		expect(record).not.toHaveBeenCalled();
	});

	it('records nothing when the navigation to the player fails', async () => {
		const record = vi.fn();
		const asked = vi.fn(landed);
		expect(await openThenRecord(() => Promise.reject(new Error('aborted')), asked, record)).toBe(
			false
		);
		expect(record).not.toHaveBeenCalled();
		expect(asked).not.toHaveBeenCalled();
	});

	it('records nothing while the navigation to the player never settles', async () => {
		// SvelteKit leaves a navigation unsettled when the play page throws
		// as it renders: its goto never resolves.
		const record = vi.fn();
		const asked = vi.fn(landed);
		let settled = false;
		void openThenRecord(() => new Promise<void>(() => {}), asked, record).then(() => {
			settled = true;
		});
		await new Promise((r) => setTimeout(r, 0));
		expect(settled).toBe(false);
		expect(asked).not.toHaveBeenCalled();
		expect(record).not.toHaveBeenCalled();
	});

	it('records nothing when opening the player throws', async () => {
		const record = vi.fn();
		const open = () => {
			throw new Error('no router');
		};
		expect(await openThenRecord(open, landed, record)).toBe(false);
		expect(record).not.toHaveBeenCalled();
	});

	it('takes an open that returns nothing as opened', async () => {
		const record = vi.fn();
		expect(await openThenRecord(() => undefined, landed, record)).toBe(true);
		expect(record).toHaveBeenCalledTimes(1);
	});
});
