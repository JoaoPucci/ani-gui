import { describe, expect, it } from 'vitest';

import { createHeldQueue } from './held-queue';

describe('writes held back before the chain', () => {
	it('run one at a time, and are told as each is made and finishes', async () => {
		let told = 0;
		const q = createHeldQueue(() => (told += 1));
		const order: string[] = [];
		let release = () => {};
		const first = q.enqueue(
			() => new Promise<void>((resolve) => (release = () => (order.push('first'), resolve())))
		);
		const second = q.enqueue(async () => {
			order.push('second');
		});
		expect(q.waiting()).toBe(2);
		expect(told).toBe(2);
		// The first step starts a turn later.
		await new Promise((r) => setTimeout(r, 0));
		release();
		await Promise.all([first, second]);
		expect(order).toEqual(['first', 'second']);
		expect(q.waiting()).toBe(0);
		expect(told).toBe(4);
	});

	it('a failed press stops none after it', async () => {
		const q = createHeldQueue();
		const failed = q.enqueue(async () => {
			throw new Error('refused');
		});
		let ran = false;
		const after = q.enqueue(async () => {
			ran = true;
		});
		await expect(failed).rejects.toThrow('refused');
		await after;
		expect(ran).toBe(true);
		await q.drained();
	});

	it('a failure telling them stops no press', async () => {
		const q = createHeldQueue(() => {
			throw new Error('window gone');
		});
		let ran = false;
		await q.enqueue(async () => {
			ran = true;
		});
		expect(ran).toBe(true);
		expect(q.waiting()).toBe(0);
	});

	it('drain only once a press queued during the drain has finished too', async () => {
		const q = createHeldQueue();
		let release = () => {};
		void q.enqueue(() => new Promise<void>((resolve) => (release = resolve)));
		let drained = false;
		const done = q.drained().then(() => (drained = true));
		// Queued behind the first, as a press that waited is.
		let last = false;
		void q.enqueue(async () => {
			last = true;
		});
		await new Promise((r) => setTimeout(r, 0));
		release();
		await done;
		expect(last).toBe(true);
		expect(drained).toBe(true);
	});
});
