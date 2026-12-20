import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { settleOnThrow } from './settle-on-throw';

afterEach(() => vi.restoreAllMocks());

describe('settleOnThrow', () => {
	it('runs the flow, and settles and logs nothing when it does not throw', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const settle = vi.fn();
		const run = vi.fn(async () => {});
		await settleOnThrow('flow', run, settle);
		expect(run).toHaveBeenCalledTimes(1);
		expect(settle).not.toHaveBeenCalled();
		expect(logged).not.toHaveBeenCalled();
	});

	it('settles a flow that throws before its first await, logged once, and resolves', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('before the first await');
		const settle = vi.fn();
		await expect(
			settleOnThrow(
				'flow',
				() => {
					throw thrown;
				},
				settle
			)
		).resolves.toBeUndefined();
		expect(settle).toHaveBeenCalledWith(thrown);
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(thrown);
	});

	it('settles a flow that rejects, logged once, and resolves', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('after an await');
		const settle = vi.fn();
		await expect(
			settleOnThrow(
				'flow',
				async () => {
					await Promise.resolve();
					throw thrown;
				},
				settle
			)
		).resolves.toBeUndefined();
		expect(settle).toHaveBeenCalledTimes(1);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('logs a settle that throws in turn on the same line, and still resolves', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const first = new Error('the flow');
		const again = new Error('the settle');
		await expect(
			settleOnThrow(
				'flow',
				async () => {
					throw first;
				},
				() => {
					throw again;
				}
			)
		).resolves.toBeUndefined();
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(first);
		expect(logged.mock.calls[0]).toContain(again);
	});

	it('never rejects, and settles and logs once exactly when the flow threw', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom('resolves', 'throws', 'rejects'),
				fc.boolean(),
				fc.anything(),
				async (flow, settleThrows, value) => {
					const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
					let settled = 0;
					const run = () => {
						if (flow === 'throws') throw value;
						return flow === 'rejects' ? Promise.reject(value) : Promise.resolve(value);
					};
					await settleOnThrow('flow', run, () => {
						settled += 1;
						if (settleThrows) throw value;
					});
					const threw = flow !== 'resolves';
					expect(settled).toBe(threw ? 1 : 0);
					expect(logged).toHaveBeenCalledTimes(threw ? 1 : 0);
					logged.mockRestore();
				}
			)
		);
	});
});
