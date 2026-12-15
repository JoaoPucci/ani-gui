import { afterEach, describe, expect, it, vi } from 'vitest';

import { runClear, type ClearHooks } from './clear-action';

function hooks() {
	const said: string[] = [];
	const h: ClearHooks = {
		busy: (on) => said.push(on ? 'busy' : 'idle'),
		done: () => said.push('done'),
		failed: (e) => said.push(`failed: ${(e as Error).message}`),
		flash: (on) => said.push(on ? 'cleared shown' : 'cleared gone')
	};
	return { h, said };
}

afterEach(() => vi.useRealTimers());

describe('a Clear button', () => {
	it('is busy while clearing, then says it cleared for a moment', async () => {
		vi.useFakeTimers();
		const { h, said } = hooks();
		await runClear(async () => {}, h, 100);
		expect(said).toEqual(['busy', 'done', 'cleared shown', 'idle']);
		vi.advanceTimersByTime(100);
		expect(said.at(-1)).toBe('cleared gone');
	});

	it('that fails says why, shows no mark, and is no longer busy', async () => {
		const { h, said } = hooks();
		await runClear(async () => {
			throw new Error('disk');
		}, h);
		expect(said).toEqual(['busy', 'failed: disk', 'idle']);
	});
});
