import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

import { createTypedWrite } from './typed-write';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a typed value's write", () => {
	it('is sent once, 300 ms after the last keystroke', () => {
		const send = vi.fn();
		const w = createTypedWrite(send);
		w.typed();
		vi.advanceTimersByTime(200);
		w.typed();
		vi.advanceTimersByTime(299);
		expect(send).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(send).toHaveBeenCalledTimes(1);
	});

	it('is sent at once when the page closes, and not again after', () => {
		const send = vi.fn();
		const w = createTypedWrite(send);
		w.typed();
		w.close();
		expect(send).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(1_000);
		expect(send).toHaveBeenCalledTimes(1);
	});

	it('sends nothing as the page closes when no write waits', () => {
		const send = vi.fn();
		const w = createTypedWrite(send);
		w.close();
		w.typed();
		vi.advanceTimersByTime(300);
		w.close();
		expect(send).toHaveBeenCalledTimes(1);
	});

	it('property: one write per pause of 300 ms or more, and one for typing the page closes on', () => {
		fc.assert(
			fc.property(
				fc.array(fc.integer({ min: 0, max: 600 }), { minLength: 1, maxLength: 12 }),
				fc.boolean(),
				(gaps, closes) => {
					vi.clearAllTimers();
					const send = vi.fn();
					const w = createTypedWrite(send);
					// Keystrokes `gaps` apart; after the last, the page
					// closes at once or is left open.
					for (const [i, gap] of gaps.entries()) {
						if (i > 0) vi.advanceTimersByTime(gap);
						w.typed();
					}
					const pauses = gaps.slice(1).filter((g) => g >= 300).length;
					if (closes) {
						w.close();
						expect(send).toHaveBeenCalledTimes(pauses + 1);
					}
					vi.advanceTimersByTime(1_000);
					expect(send).toHaveBeenCalledTimes(pauses + 1);
				}
			)
		);
	});
});
