import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { guardedWrite, type WriteRun, type WriteToast } from './editor-guard';

afterEach(() => vi.restoreAllMocks());

const FAILED: WriteToast = { kind: 'error', message: 'failed' };
const SAVED: WriteToast = { kind: 'success', message: 'saved' };

function settle() {
	const pushed: WriteToast[] = [];
	const end = vi.fn();
	return {
		pushed,
		end,
		deps: {
			end: end as () => void,
			toastFor: (res: 'saved' | null) => (res === 'saved' ? SAVED : FAILED),
			push: (t: WriteToast) => pushed.push(t)
		}
	};
}

describe('guardedWrite', () => {
	it('does nothing more for a write that does not throw', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const s = settle();
		const run: WriteRun<'saved'> = { result: null, told: false };
		await guardedWrite('w', run, async () => {}, s.deps);
		expect(s.end).not.toHaveBeenCalled();
		expect(s.pushed).toEqual([]);
		expect(logged).not.toHaveBeenCalled();
	});

	it('ends the flight and says the write failed when it throws before it answered', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const s = settle();
		const run: WriteRun<'saved'> = { result: null, told: false };
		await guardedWrite(
			'w',
			run,
			async () => {
				throw new Error('before the answer');
			},
			s.deps
		);
		expect(s.end).toHaveBeenCalledTimes(1);
		expect(s.pushed).toEqual([FAILED]);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('says how the write ended when it throws after it answered, before its toast', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const s = settle();
		const run: WriteRun<'saved'> = { result: null, told: false };
		await guardedWrite(
			'w',
			run,
			async () => {
				run.result = 'saved';
				throw new Error('after the answer');
			},
			s.deps
		);
		expect(s.pushed).toEqual([SAVED]);
	});

	it('says nothing more when it throws after its toast', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const s = settle();
		const run: WriteRun<'saved'> = { result: null, told: false };
		await guardedWrite(
			'w',
			run,
			async () => {
				run.result = 'saved';
				run.told = true;
				throw new Error('after the toast');
			},
			s.deps
		);
		expect(s.pushed).toEqual([]);
	});

	it('never rejects and pushes at most one toast, wherever the write throws (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom<'none' | 'before' | 'answered' | 'told'>(
					'none',
					'before',
					'answered',
					'told'
				),
				fc.boolean(),
				async (stage, endThrows) => {
					const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
					try {
						const s = settle();
						if (endThrows)
							s.deps.end = () => {
								throw new Error('end threw');
							};
						const run: WriteRun<'saved'> = { result: null, told: false };
						await expect(
							guardedWrite(
								'w',
								run,
								async () => {
									if (stage === 'none') return;
									if (stage !== 'before') run.result = 'saved';
									if (stage === 'told') run.told = true;
									throw new Error(stage);
								},
								s.deps
							)
						).resolves.toBeUndefined();
						const expected =
							stage === 'none' || stage === 'told' ? [] : stage === 'before' ? [FAILED] : [SAVED];
						expect(s.pushed).toEqual(expected);
						expect(logged).toHaveBeenCalledTimes(stage === 'none' ? 0 : 1);
					} finally {
						logged.mockRestore();
					}
				}
			)
		);
	});
});
