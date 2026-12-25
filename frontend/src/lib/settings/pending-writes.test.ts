import { describe, expect, it, vi } from 'vitest';

import { createPendingWrites, type TypedWrite } from './pending-writes';
import { createWriteChain, within, type WriteChain } from './write-chain';

/** Pending writes over a chain of their own, with what the window was told. */
function pending() {
	const told: boolean[] = [];
	let p: ReturnType<typeof createPendingWrites> | null = null;
	const chain: WriteChain = createWriteChain(() => p?.report());
	p = createPendingWrites(
		() => chain,
		(now) => told.push(now)
	);
	return { p, chain, told };
}

function typed(): TypedWrite & { set(waits: boolean): void; sent: number } {
	let waits = false;
	return {
		sent: 0,
		waiting: () => waits,
		set(v: boolean) {
			waits = v;
		},
		close() {
			if (!waits) return;
			waits = false;
			this.sent += 1;
		}
	};
}

describe("the Settings writes' pending state, told to the window", () => {
	it('is told when a typed value waits, and when it no longer does', () => {
		const { p, told } = pending();
		const w = typed();
		const release = p.hold(w);
		expect(told).toEqual([]);
		w.set(true);
		p.report();
		p.report();
		expect(told).toEqual([true]);
		w.set(false);
		p.report();
		expect(told).toEqual([true, false]);
		release();
		expect(told).toEqual([true, false]);
	});

	it('stays pending while a write is out, and is told once it lands', async () => {
		const { p, chain, told } = pending();
		let land = () => {};
		const out = chain(() => new Promise<void>((resolve) => (land = resolve)));
		expect(told).toEqual([true]);
		await Promise.resolve();
		land();
		await out;
		await chain.last();
		expect(told).toEqual([true, false]);
		expect(p).toBeDefined();
	});

	it('a page released with its write still waiting is no longer counted', () => {
		const { p, told } = pending();
		const w = typed();
		const release = p.hold(w);
		w.set(true);
		p.report();
		release();
		expect(told).toEqual([true, false]);
	});

	it('flushes as the window closes: sends the typed value, then waits for every write out', async () => {
		const { p, chain } = pending();
		const order: string[] = [];
		let land = () => {};
		let waits = true;
		const w = {
			waiting: () => waits,
			close: () => {
				waits = false;
				order.push('typed value sent');
				void chain(
					() =>
						new Promise<void>((resolve) => {
							land = () => {
								order.push('write landed');
								resolve();
							};
						})
				);
			}
		};
		p.hold(w);
		const flushed = p.flush().then(() => order.push('flushed'));
		await Promise.resolve();
		await Promise.resolve();
		expect(order).toEqual(['typed value sent']);
		land();
		await flushed;
		expect(order).toEqual(['typed value sent', 'write landed', 'flushed']);
	});

	it("counts every held source of writes: the typed value's and the switches' queue", () => {
		const { p, told } = pending();
		const typedValue = typed();
		const presses = typed();
		p.hold(typedValue);
		const releasePresses = p.hold(presses);
		presses.set(true);
		p.report();
		expect(told).toEqual([true]);
		releasePresses();
		expect(told).toEqual([true, false]);
		typedValue.set(true);
		p.report();
		expect(told).toEqual([true, false, true]);
	});

	it('flushes only once a held source has drained, then waits for the writes it started', async () => {
		const { p, chain } = pending();
		const order: string[] = [];
		let drain = () => {};
		let land = () => {};
		p.hold(typed());
		let waits = true;
		p.hold({
			waiting: () => waits,
			// The switches' queue: its last press enters the chain only
			// once the press before it has landed.
			close: () =>
				new Promise<void>((resolve) => {
					drain = () => {
						waits = false;
						order.push('last press saving');
						void chain(
							() =>
								new Promise<void>((landed) => {
									land = () => {
										order.push('last press landed');
										landed();
									};
								})
						);
						resolve();
					};
				})
		});
		const flushed = p.flush().then(() => order.push('flushed'));
		await new Promise((r) => setTimeout(r, 0));
		expect(order).toEqual([]);
		drain();
		await new Promise((r) => setTimeout(r, 0));
		expect(order).toEqual(['last press saving']);
		land();
		await flushed;
		expect(order).toEqual(['last press saving', 'last press landed', 'flushed']);
	});

	it('flushes only once a write made while it waited has landed too', async () => {
		const { p, chain } = pending();
		let releaseFirst = () => {};
		let releaseSecond = () => {};
		void chain(() => new Promise<void>((r) => (releaseFirst = r)));
		let flushed = false;
		const flushing = p.flush().then(() => (flushed = true));
		await Promise.resolve();
		// Made while the flush waits on the first.
		void chain(() => new Promise<void>((r) => (releaseSecond = r)));
		releaseFirst();
		await new Promise((r) => setTimeout(r, 0));
		expect(flushed).toBe(false);
		releaseSecond();
		await flushing;
	});

	it('lets the page run between passes, so a bound set on the flush can end it', async () => {
		const { p } = pending();
		const order: string[] = [];
		// A holder still waiting after it was closed, for a while.
		let asked = 0;
		p.hold({ waiting: () => (asked += 1) < 50, close: () => {} });
		setTimeout(() => order.push('a timer'), 0);
		await p.flush().then(() => order.push('flushed'));
		await new Promise((r) => setTimeout(r, 0));
		expect(order[0]).toBe('a timer');
	});

	it('ends at the bound set on it, over a holder that waits on after its close', async () => {
		const { p } = pending();
		let waits = true;
		p.hold({ waiting: () => waits, close: () => {} });
		await expect(within(p.flush(), 30)).resolves.toBeUndefined();
		// Let the flush end, rather than outlive the test.
		waits = false;
	});

	it('flushes at once with nothing waiting', async () => {
		const { p } = pending();
		const done = vi.fn();
		await p.flush().then(done);
		expect(done).toHaveBeenCalled();
	});
});

describe("the run's pending Settings writes", () => {
	it("tell the app's window through its bridge as a Settings write goes out and lands", async () => {
		const { pendingWrites } = await import('./pending-writes');
		const { __resetSettingsWritesForTests, settingsWrites } = await import('./write-chain');
		const told = vi.fn();
		const bridge = { settings: { pending: told, onFlush: vi.fn() } };
		vi.stubGlobal('window', { aniGui: bridge });
		try {
			__resetSettingsWritesForTests();
			pendingWrites.report();
			await settingsWrites()(async () => {});
			await settingsWrites().last();
			expect(told.mock.calls).toEqual([[true], [false]]);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe('a window that cannot be told', () => {
	it('stops no flush, no hold and no release, and is told again at the next report', async () => {
		let fails = true;
		const told: boolean[] = [];
		const chain: WriteChain = createWriteChain(() => p.report());
		const p = createPendingWrites(
			() => chain,
			(now) => {
				if (fails) throw new Error('the bridge is gone');
				told.push(now);
			}
		);
		let land = () => {};
		const order: string[] = [];
		let waits = true;
		const w = {
			waiting: () => waits,
			close: () => {
				waits = false;
				void chain(
					() =>
						new Promise<void>((resolve) => {
							land = () => {
								order.push('write landed');
								resolve();
							};
						})
				);
				p.report();
			}
		};
		const release = p.hold(w);
		const flushed = p.flush().then(() => order.push('flushed'));
		await Promise.resolve();
		await Promise.resolve();
		expect(order).toEqual([]);
		land();
		await flushed;
		expect(order).toEqual(['write landed', 'flushed']);
		expect(() => release()).not.toThrow();
		// Told nothing so far: the next report tells what stands now.
		fails = false;
		p.hold({ waiting: () => true, close: () => {} });
		expect(told).toEqual([true]);
	});
});

describe('a tell that failed', () => {
	function bridge() {
		let fails = false;
		const told: boolean[] = [];
		const chain: WriteChain = createWriteChain();
		const p = createPendingWrites(
			() => chain,
			(now) => {
				if (fails) throw new Error('the bridge is gone');
				told.push(now);
			}
		);
		return { p, told, fail: (v: boolean) => (fails = v) };
	}

	it('is tried again at the next report, with nothing changed: writes waiting', () => {
		const { p, told, fail } = bridge();
		fail(true);
		p.hold({ waiting: () => true, close: () => {} });
		fail(false);
		p.report();
		expect(told).toEqual([true]);
	});

	it('is tried again at the next report, with nothing changed: none waiting any more', () => {
		const { p, told, fail } = bridge();
		const release = p.hold({ waiting: () => true, close: () => {} });
		expect(told).toEqual([true]);
		fail(true);
		release();
		fail(false);
		p.report();
		expect(told).toEqual([true, false]);
	});
});

describe('pending writes afresh', () => {
	it('hold nothing and have told nothing, so the next wait is told again', () => {
		const { p, told } = pending();
		const w = typed();
		p.hold(w);
		w.set(true);
		p.report();
		expect(told).toEqual([true]);
		p.reset();
		// What was held is gone, and nothing was told of it.
		p.report();
		expect(told).toEqual([true]);
		const again = typed();
		p.hold(again);
		again.set(true);
		p.report();
		expect(told).toEqual([true, true]);
	});
});

describe("the run's pending writes afresh", () => {
	it('hold nothing, so a flush waits for nothing a scenario before left', async () => {
		const { pendingWrites, __resetPendingWritesForTests } = await import('./pending-writes');
		const left = { waiting: () => true, close: () => new Promise<void>(() => {}) };
		pendingWrites.hold(left);
		__resetPendingWritesForTests();
		await pendingWrites.flush();
	});
});
