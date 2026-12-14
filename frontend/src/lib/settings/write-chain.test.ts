import { describe, expect, it, vi } from 'vitest';

import type { Config } from '$lib/api';
import { createWriteChain, saveLanded, sendInTurn } from './write-chain';

const config = (mode: 'sub' | 'dub') => ({ mode }) as Config;

describe("the Settings page's writes", () => {
	it('run one at a time, in the order made, a failed one included', async () => {
		const run = createWriteChain();
		const order: string[] = [];
		let release = () => {};
		const first = run(
			() =>
				new Promise<void>((resolve) => {
					order.push('first starts');
					release = resolve;
				})
		);
		const second = run(async () => {
			order.push('second starts');
			throw new Error('refused');
		});
		const third = run(async () => {
			order.push('third starts');
			return 3;
		});
		await Promise.resolve();
		expect(order).toEqual(['first starts']);
		release();
		await first;
		await expect(second).rejects.toThrow('refused');
		await expect(third).resolves.toBe(3);
		expect(order).toEqual(['first starts', 'second starts', 'third starts']);
	});

	it('send the settings as they stand at their turn, and answer what was sent', async () => {
		const run = createWriteChain();
		let cfg: Config | null = config('sub');
		let release = () => {};
		void run(() => new Promise<void>((resolve) => (release = resolve)));
		const put = vi.fn(async () => {});
		const sent = sendInTurn(run, () => cfg, put);
		await Promise.resolve();
		expect(put).not.toHaveBeenCalled();
		cfg = config('dub');
		release();
		await expect(sent).resolves.toEqual(config('dub'));
		expect(put).toHaveBeenCalledWith(config('dub'));
	});

	it('send nothing before the settings are read', async () => {
		const put = vi.fn(async () => {});
		await expect(sendInTurn(createWriteChain(), () => null, put)).rejects.toThrow();
		expect(put).not.toHaveBeenCalled();
	});
});

describe('a save that lands', () => {
	it('keeps the order saved, its time, and takes down a save failure, not a clear failure', () => {
		const saved = { ...config('sub'), watch_order: 'released' } as Config;
		const fromSave = { action: 'save' as const, detail: 'refused' };
		const fromClear = { action: 'clear_history' as const, detail: 'refused' };
		expect(saveLanded({ savedOrder: 'linked', errorBlock: fromSave }, saved, 5)).toEqual({
			savedOrder: 'released',
			savedAt: 5,
			errorBlock: null
		});
		expect(saveLanded({ savedOrder: null, errorBlock: fromClear }, saved, 6).errorBlock).toBe(
			fromClear
		);
	});
});
