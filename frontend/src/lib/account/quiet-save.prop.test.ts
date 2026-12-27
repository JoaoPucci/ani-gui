import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

import { NewestSaves, saveQuietly, type QuietWaitDeps } from './quiet-save';

/** A wait that never waits: each gap passes at once. */
const instant: QuietWaitDeps = {
	after: (_ms, tick) => {
		queueMicrotask(tick);
		return () => {};
	},
	now: (() => {
		let t = 0;
		return () => (t += 1_000_000);
	})()
};

beforeEach(() => {
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});

describe('saveQuietly, by property', () => {
	it('lands on the first try that does, if one is within the gaps, and sends nothing after it', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.integer({ min: 0, max: 30 }), { minLength: 0, maxLength: 8 }),
				fc.integer({ min: 0, max: 12 }),
				async (gaps, failures) => {
					const send = vi.fn(async () => {
						if (send.mock.calls.length <= failures) throw new TypeError('Failed to fetch');
					});
					const save = saveQuietly('a save', send, { wait: { ...instant, gaps } });
					const landed = await save.settled;
					expect(landed).toBe(failures <= gaps.length);
					expect(send).toHaveBeenCalledTimes(Math.min(failures, gaps.length) + 1);
					expect(await save.first).toBe(failures === 0);
				}
			)
		);
	});
});

describe('NewestSaves, by property', () => {
	it('keeps exactly the last save begun of each key', () => {
		fc.assert(
			fc.property(fc.array(fc.constantFrom('a', 'b', 'c'), { maxLength: 20 }), (keys) => {
				const saves = new NewestSaves();
				const begun = keys.map((key) => ({ key, wanted: saves.begin(key) }));
				begun.forEach(({ key, wanted }, i) => {
					const last = keys.lastIndexOf(key) === i;
					expect(wanted()).toBe(last);
				});
			})
		);
	});
});
