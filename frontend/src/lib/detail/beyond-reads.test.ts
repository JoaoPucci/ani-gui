import { describe, expect, it, vi } from 'vitest';
import { BeyondReads, MOST_READS } from './beyond-reads';

const settled = async () => {
	for (let i = 0; i < 60; i++) await Promise.resolve();
};
const now = Promise.resolve();

/** Reads of a list with always one more page to read. Each waits until it
 *  is answered. */
function endless() {
	let next = 0;
	const out: { page: number; signal: AbortSignal; land: () => void; fail: () => void }[] = [];
	const read = (page: number, signal: AbortSignal) =>
		new Promise<void>((resolve, reject) => {
			const land = () => {
				next += 1;
				resolve();
			};
			out.push({ page, signal, land, fail: () => reject(new Error('down')) });
		});
	return { out, reads: new BeyondReads(() => next, read) };
}

describe('BeyondReads', () => {
	it('asks one page at a time, each by what the one before brought', async () => {
		const { out, reads } = endless();
		reads.open(now);
		await settled();
		expect(out.map((r) => r.page)).toEqual([0]);
		out[0].land();
		await settled();
		expect(out.map((r) => r.page)).toEqual([0, 1]);
	});

	it('stops at the most reads, for that opening', async () => {
		const read = vi.fn(async () => {});
		const reads = new BeyondReads(() => 3, read);
		reads.open(now);
		await settled();
		reads.again();
		await settled();
		expect(read).toHaveBeenCalledTimes(MOST_READS);
		reads.open(now);
		await settled();
		expect(read).toHaveBeenCalledTimes(2 * MOST_READS);
	});

	it('waits for the reads beside the page, failed ones too', async () => {
		let fail!: () => void;
		const read = vi.fn(async () => {});
		const reads = new BeyondReads(() => 1, read);
		reads.open(new Promise((_, reject) => (fail = () => reject(new Error('down')))));
		reads.again();
		await settled();
		expect(read).not.toHaveBeenCalled();
		fail();
		await settled();
		expect(read).toHaveBeenCalled();
	});

	it('goes on when more is known, and not while a read is out', async () => {
		let next: number | null = null;
		const read = vi.fn<(page: number) => Promise<void>>(() => new Promise(() => {}));
		const reads = new BeyondReads(() => next, read);
		reads.again();
		reads.open(now);
		await settled();
		expect(read).not.toHaveBeenCalled();
		next = 4;
		reads.again();
		await settled();
		reads.again();
		await settled();
		expect(read.mock.calls.map(([page]) => page)).toEqual([4]);
	});

	it('asks no more after one that failed, until the page is opened again', async () => {
		const { out, reads } = endless();
		reads.open(now);
		await settled();
		out[0].fail();
		await settled();
		reads.again();
		await settled();
		expect(out).toHaveLength(1);
		reads.open(now);
		await settled();
		expect(out.map((r) => r.page)).toEqual([0, 0]);
	});

	it('keeps the next page its reads when one it stopped fails after', async () => {
		const { out, reads } = endless();
		reads.open(now);
		await settled();
		reads.open(now);
		out[0].fail();
		await settled();
		expect(out).toHaveLength(2);
	});

	it('stops a read that is out when the viewer leaves, and asks no more', async () => {
		const { out, reads } = endless();
		reads.open(now);
		await settled();
		reads.end();
		expect(out[0].signal.aborted).toBe(true);
		out[0].land();
		await settled();
		reads.again();
		await settled();
		expect(out).toHaveLength(1);
	});
});
