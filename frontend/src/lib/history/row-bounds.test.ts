import { describe, expect, it, vi } from 'vitest';
import { RowBounds, type AfterBound } from './row-bounds';

// Bounds run by hand: `fire(i)` passes the i-th bound started, and
// `cancelled[i]` says whether its canceller was called.
function byHand(cancels = true) {
	const fires: (() => void)[] = [];
	const cancelled: boolean[] = [];
	const after: AfterBound = (fn) => {
		const i = fires.push(fn) - 1;
		cancelled[i] = false;
		return cancels
			? () => {
					cancelled[i] = true;
				}
			: undefined;
	};
	return { bounds: new RowBounds(after), fires, cancelled };
}

describe('RowBounds', () => {
	it('runs a bound once for each row, passing once', () => {
		const { bounds, fires } = byHand();
		const passed = vi.fn();
		bounds.run('a', passed);
		bounds.run('a', passed);
		expect(fires).toHaveLength(1);
		fires[0]();
		expect(passed).toHaveBeenCalledTimes(1);
		bounds.run('a', passed);
		expect(fires).toHaveLength(1);
	});

	it("marks a press's bound until it passes", () => {
		const { bounds, fires } = byHand();
		bounds.run('a', () => {}, true);
		bounds.run('b', () => {});
		expect(bounds.pressedOnly('a')).toBe(true);
		expect(bounds.pressedOnly('b')).toBe(false);
		fires[0]();
		expect(bounds.pressedOnly('a')).toBe(false);
	});

	it('leaves no press marked when its bound runs at once', () => {
		const bounds = new RowBounds((fn) => fn());
		const passed = vi.fn();
		bounds.run('a', passed, true);
		expect(passed).toHaveBeenCalledTimes(1);
		expect(bounds.pressedOnly('a')).toBe(false);
	});

	it('stops a bound, which counts as run', () => {
		const { bounds, fires, cancelled } = byHand();
		bounds.run('a', () => {}, true);
		bounds.stop('a');
		expect(cancelled[0]).toBe(true);
		expect(bounds.pressedOnly('a')).toBe(false);
		bounds.run('a', () => {});
		expect(fires).toHaveLength(1);
	});

	it('still passes a stopped bound whose `after` gave no canceller', () => {
		// The caller's `passed` checks for itself.
		const { bounds, fires } = byHand(false);
		const passed = vi.fn();
		bounds.run('a', passed);
		bounds.stop('a');
		fires[0]();
		expect(passed).toHaveBeenCalledTimes(1);
	});

	it('drops a bound: it never passes, and another may run', () => {
		const { bounds, fires } = byHand(false);
		const first = vi.fn();
		const second = vi.fn();
		bounds.run('a', first, true);
		bounds.drop('a');
		expect(bounds.pressedOnly('a')).toBe(false);
		bounds.run('a', second);
		fires[0]();
		expect(first).not.toHaveBeenCalled();
		fires[1]();
		expect(second).toHaveBeenCalledTimes(1);
	});

	it('cancels every bound at the end, and runs none after', () => {
		const { bounds, fires, cancelled } = byHand();
		bounds.run('a', () => {});
		bounds.run('b', () => {});
		expect(bounds.ended).toBe(false);
		bounds.end();
		expect(bounds.ended).toBe(true);
		expect(cancelled).toEqual([true, true]);
		bounds.run('c', () => {});
		expect(fires).toHaveLength(2);
	});
});
