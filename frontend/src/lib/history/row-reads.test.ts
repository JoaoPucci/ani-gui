import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createRowReads } from './row-reads';

// The reads of Home's Continue rows made again on the page: a row is
// being read while any of its reads is out, and its card is asked
// again once the last ends.

/** A read the test ends by hand, saying whether it moved the row. */
function held() {
	let end!: (moved: boolean) => void;
	let fail!: (e: unknown) => void;
	const p = new Promise<boolean>((resolve, reject) => {
		end = resolve;
		fail = reject;
	});
	return { read: () => p, end, fail };
}

describe('createRowReads', () => {
	it('a row is read while a read of it is out, and settled once', async () => {
		const settled: [string, boolean][] = [];
		const reads = createRowReads((row, again) => settled.push([row, again]));
		const r = held();
		const done = reads.read('a', () => false, r.read);
		expect(reads.reading('a')).toBe(true);
		expect(reads.reading('b')).toBe(false);
		r.end(true);
		await done;
		expect(reads.reading('a')).toBe(false);
		expect(settled).toEqual([['a', true]]);
	});

	it('asks the card again only when a read moved the row, or the card did not ask when the first began', async () => {
		const settled: [string, boolean][] = [];
		const reads = createRowReads((row, again) => settled.push([row, again]));
		for (const [row, asked, moved] of [
			['still', true, false],
			['moved', true, true],
			['waited', false, false]
		] as const) {
			const r = held();
			const done = reads.read(row, () => asked, r.read);
			r.end(moved);
			await done;
		}
		expect(settled).toEqual([
			['still', false],
			['moved', true],
			['waited', true]
		]);
	});

	it('asks whether the card asks once the read is counted, so a card the read holds back is asked again after it', async () => {
		const settled: [string, boolean][] = [];
		const reads = createRowReads((row, again) => settled.push([row, again]));
		const r = held();
		// As a card gates on its row's read: it asks only while none is out.
		const done = reads.read('a', () => !reads.reading('a'), r.read);
		r.end(false);
		await done;
		expect(settled).toEqual([['a', true]]);
	});

	it('of overlapping reads, one that moved the row asks the card again', async () => {
		const settled: [string, boolean][] = [];
		const reads = createRowReads((row, again) => settled.push([row, again]));
		const first = held();
		const second = held();
		const one = reads.read('a', () => true, first.read);
		const two = reads.read('a', () => true, second.read);
		first.end(true);
		await one;
		second.end(false);
		await two;
		expect(settled).toEqual([['a', true]]);
	});

	it('overlapping reads of a row settle it once, when the last ends', async () => {
		const settled: string[] = [];
		const reads = createRowReads((row) => settled.push(row));
		const first = held();
		const second = held();
		const one = reads.read('a', () => true, first.read);
		const two = reads.read('a', () => true, second.read);
		first.end(false);
		await one;
		expect(reads.reading('a')).toBe(true);
		expect(settled).toEqual([]);
		second.end(false);
		await two;
		expect(reads.reading('a')).toBe(false);
		expect(settled).toEqual(['a']);
	});

	it('a read that throws still ends, and the throw goes on to its caller', async () => {
		const settled: string[] = [];
		const reads = createRowReads((row) => settled.push(row));
		const r = held();
		const done = reads.read('a', () => false, r.read);
		const thrown = new Error('read failed');
		r.fail(thrown);
		await expect(done).rejects.toBe(thrown);
		expect(reads.reading('a')).toBe(false);
		expect(settled).toEqual(['a']);
	});

	it('every row settles exactly once per run of overlapping reads, whatever order they end in', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.constantFrom('a', 'b'), { minLength: 1, maxLength: 6 }),
				fc.array(fc.nat(), { minLength: 6, maxLength: 6 }),
				async (rows, order) => {
					const settled: string[] = [];
					const reads = createRowReads((row) => settled.push(row));
					const out = rows.map((row) => {
						const r = held();
						return { row, r, done: reads.read(row, () => false, r.read) };
					});
					// End them in a shuffled order.
					const pending = [...out];
					let i = 0;
					while (pending.length > 0) {
						const [next] = pending.splice(order[i++ % order.length] % pending.length, 1);
						next.r.end(false);
						await next.done;
					}
					for (const row of new Set(rows)) {
						expect(reads.reading(row)).toBe(false);
						expect(settled.filter((s) => s === row)).toHaveLength(1);
					}
				}
			)
		);
	});
});
