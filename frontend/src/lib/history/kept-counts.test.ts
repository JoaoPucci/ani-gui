import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { AvailabilityBatchResponse } from '$lib/api';
import { createKeptCounts, type KeptBatch } from './kept-counts';

// The source counts the backend kept for Home's Continue rows, read
// beside each row's check, asking no site: a row whose count is kept is
// checked from it at once, whatever the site is doing.

/** A scheduler the test flushes by hand. */
function flusher() {
	const due: (() => void)[] = [];
	return {
		schedule: (fn: () => void) => void due.push(fn),
		flush: () => due.splice(0).forEach((f) => f())
	};
}

const answer = (
	cached: Record<string, boolean>,
	counts: Record<string, number> = {}
): AvailabilityBatchResponse => ({ cached, playable_episode_counts: counts });

describe('createKeptCounts', () => {
	it('reads the rows asked in one turn in one batch per audio', async () => {
		const batch = vi.fn<KeptBatch>(async (ids) =>
			answer(Object.fromEntries(ids.map((id) => [id, true])), { a: 10, b: 24, c: 3 })
		);
		const f = flusher();
		const read = createKeptCounts(batch, undefined, f.schedule);
		const reads = [read('a', 'sub'), read('b', 'sub'), read('c', 'dub'), read('a', 'sub')];
		expect(batch).not.toHaveBeenCalled();
		f.flush();
		expect(await Promise.all(reads)).toEqual([
			{ count: 10 },
			{ count: 24 },
			{ count: 3 },
			{ count: 10 }
		]);
		expect(batch).toHaveBeenCalledTimes(2);
		expect(batch.mock.calls.map((c) => [c[0], c[1]])).toEqual([
			[['a', 'b'], 'sub'],
			[['c'], 'dub']
		]);
	});

	it('a kept miss is a count of none; a show with nothing kept, or kept with no count, is nothing', async () => {
		const batch: KeptBatch = async () => answer({ miss: false, bare: true });
		const f = flusher();
		const read = createKeptCounts(batch, undefined, f.schedule);
		const reads = [read('miss', 'sub'), read('bare', 'sub'), read('none', 'sub')];
		f.flush();
		expect(await Promise.all(reads)).toEqual([{ count: null }, null, null]);
	});

	it('a batch that fails, or answers no object, reads as nothing kept', async () => {
		const f = flusher();
		const failing = createKeptCounts(
			async () => {
				throw new Error('down');
			},
			undefined,
			f.schedule
		);
		const odd = createKeptCounts(
			async () => null as unknown as AvailabilityBatchResponse,
			undefined,
			f.schedule
		);
		const reads = [failing('a', 'sub'), odd('a', 'sub')];
		f.flush();
		expect(await Promise.all(reads)).toEqual([null, null]);
	});

	it("reads a row's id as its own key, whatever it reads as", async () => {
		const f = flusher();
		const read = createKeptCounts(async () => answer({}, {}), undefined, f.schedule);
		const r = read('constructor', 'sub');
		f.flush();
		expect(await r).toBeNull();
	});

	it('passes the signal it was made with', async () => {
		const signal = new AbortController().signal;
		const batch = vi.fn<KeptBatch>(async () => answer({}));
		const f = flusher();
		const read = createKeptCounts(batch, signal, f.schedule);
		const r = read('a', 'sub');
		f.flush();
		await r;
		expect(batch.mock.calls[0]?.[2]).toBe(signal);
	});

	it('with no scheduler given, flushes the reads asked in one turn on the next task', async () => {
		const batch = vi.fn<KeptBatch>(async () => answer({ a: true, b: true }, { a: 4, b: 9 }));
		const read = createKeptCounts(batch);
		const reads = Promise.all([read('a', 'sub'), read('b', 'sub')]);
		expect(batch).not.toHaveBeenCalled();
		expect(await reads).toEqual([{ count: 4 }, { count: 9 }]);
		expect(batch).toHaveBeenCalledTimes(1);
		expect(batch.mock.calls[0][0]).toEqual(['a', 'b']);
	});

	it('a read after a flush goes in the next batch', async () => {
		const batch = vi.fn<KeptBatch>(async () => answer({}));
		const f = flusher();
		const read = createKeptCounts(batch, undefined, f.schedule);
		const first = read('a', 'sub');
		f.flush();
		await first;
		const second = read('b', 'sub');
		f.flush();
		await second;
		expect(batch.mock.calls.map((c) => c[0])).toEqual([['a'], ['b']]);
	});

	it('answers every read with what the batch kept for its show, and nothing else', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.constantFrom('a', 'b', 'c', 'd'), { minLength: 1, maxLength: 8 }),
				fc.dictionary(fc.constantFrom('a', 'b', 'c', 'd'), fc.boolean()),
				fc.dictionary(fc.constantFrom('a', 'b', 'c', 'd'), fc.integer({ min: 0, max: 200 })),
				async (ids, cached, counts) => {
					const f = flusher();
					const read = createKeptCounts(async () => answer(cached, counts), undefined, f.schedule);
					const reads = ids.map((id) => read(id, 'sub'));
					f.flush();
					const got = await Promise.all(reads);
					ids.forEach((id, i) => {
						const count = Object.hasOwn(counts, id) ? counts[id] : undefined;
						const kept = Object.hasOwn(cached, id) ? cached[id] : undefined;
						const want =
							typeof count === 'number' ? { count } : kept === false ? { count: null } : null;
						expect(got[i]).toEqual(want);
					});
				}
			)
		);
	});
});
