// A late settle in a session whose file was watched to its end: the
// file's last episode is what reaches the trackers, never its first.

import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	__resetFileEndsForTests,
	fileEndOf,
	noteFileEnd,
	recordSettled,
	type SettledFinishDeps
} from './settled-finish';

function deps() {
	return { record: vi.fn(() => {}), finishAgain: vi.fn(() => {}) } satisfies SettledFinishDeps;
}

describe('recordSettled', () => {
	it('records the play in a session whose file was not watched to its end', async () => {
		const d = deps();
		await recordSettled(undefined, d);
		expect(d.record).toHaveBeenCalledTimes(1);
		expect(d.finishAgain).not.toHaveBeenCalled();
	});

	it("finishes the file again, recording nothing of the play's first episode, once its end recorded one", async () => {
		const d = deps();
		await recordSettled(Promise.resolve(2), d);
		expect(d.finishAgain).toHaveBeenCalledTimes(1);
		expect(d.record).not.toHaveBeenCalled();
	});

	it("waits for the file's end while its answer is on its way", async () => {
		const d = deps();
		let answer!: (marked: number | null) => void;
		const done = recordSettled(new Promise((r) => (answer = r)), d);
		await new Promise((r) => setTimeout(r, 0));
		expect(d.record).not.toHaveBeenCalled();
		expect(d.finishAgain).not.toHaveBeenCalled();
		answer(2);
		await done;
		expect(d.finishAgain).toHaveBeenCalledTimes(1);
		expect(d.record).not.toHaveBeenCalled();
	});

	it("records the play when the file's end recorded nothing, or failed", async () => {
		// Nothing was recorded past the play's own episode: its record
		// sends no earlier one than the watch holds.
		for (const ended of [Promise.resolve(null), Promise.reject(new Error('down'))]) {
			const d = deps();
			await recordSettled(ended, d);
			expect(d.record).toHaveBeenCalledTimes(1);
			expect(d.finishAgain).not.toHaveBeenCalled();
		}
	});

	it('does one of the two, by whether the end recorded an episode (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.option(fc.integer({ min: 2, max: 2000 }), { nil: null }),
				async (marked) => {
					const d = deps();
					await recordSettled(Promise.resolve(marked), d);
					expect(d.finishAgain).toHaveBeenCalledTimes(marked === null ? 0 : 1);
					expect(d.record).toHaveBeenCalledTimes(marked === null ? 1 : 0);
				}
			)
		);
	});

	it('logs a callback that throws, and never rejects', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const boom = () => {
				throw new Error('boom');
			};
			await expect(
				recordSettled(undefined, { record: boom, finishAgain: vi.fn() })
			).resolves.toBeUndefined();
			await expect(
				recordSettled(Promise.resolve(2), { record: vi.fn(), finishAgain: boom })
			).resolves.toBeUndefined();
			expect(logged).toHaveBeenCalledTimes(2);
		} finally {
			logged.mockRestore();
		}
	});
});

describe('the file ends kept by session', () => {
	afterEach(() => __resetFileEndsForTests());

	it("keeps each session's latest end, apart from another session's", async () => {
		const first = Promise.resolve(2);
		const again = Promise.resolve(4);
		noteFileEnd('s-1', first);
		noteFileEnd('s-2', Promise.resolve(null));
		expect(fileEndOf('s-1')).toBe(first);
		noteFileEnd('s-1', again);
		expect(fileEndOf('s-1')).toBe(again);
		expect(await fileEndOf('s-2')).toBeNull();
		expect(fileEndOf('s-3')).toBeUndefined();
	});

	it('lets the oldest go past 64 sessions', () => {
		for (let i = 0; i <= 64; i++) noteFileEnd(`s-${i}`, Promise.resolve(2));
		expect(fileEndOf('s-0')).toBeUndefined();
		expect(fileEndOf('s-1')).toBeDefined();
		expect(fileEndOf('s-64')).toBeDefined();
	});

	it('forgets every end on reset', () => {
		noteFileEnd('s-1', Promise.resolve(2));
		__resetFileEndsForTests();
		expect(fileEndOf('s-1')).toBeUndefined();
	});
});
