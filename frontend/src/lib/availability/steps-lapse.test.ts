// An answer drawn lapses when its steps say when to ask again, and only
// the answer drawn last does.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { Steps } from './steps';
import { factsRevision, keepAll } from './steps-kept';
import { Lapse, lapseAt } from './steps-lapse';
import { fakeSteps } from '../../test/steps-fake';

const steps = (recheck_in?: number): Record<string, Steps> => {
	const [one] = fakeSteps([{ cap: 12, playing: 5 }]);
	return { a: recheck_in === undefined ? one : { ...one, recheck_in } };
};

describe('Lapse', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('lapses an answer once the seconds it says are up', () => {
		const lapsed = vi.fn();
		const lapse = new Lapse(lapsed, new AbortController().signal);
		const drawn = { steps: steps(60) };
		lapse.drawn(drawn);
		vi.advanceTimersByTime(59_999);
		expect(lapsed).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(lapsed).toHaveBeenCalledExactlyOnceWith(drawn);
	});

	it('lapses nothing for an answer that says nothing of asking again', () => {
		const lapsed = vi.fn();
		const lapse = new Lapse(lapsed, new AbortController().signal);
		lapse.drawn({ steps: steps() });
		lapse.drawn({ steps: {} });
		vi.advanceTimersByTime(3_600_000);
		expect(lapsed).not.toHaveBeenCalled();
	});

	it('lapses only the answer drawn last', () => {
		const lapsed = vi.fn();
		const lapse = new Lapse(lapsed, new AbortController().signal);
		lapse.drawn({ steps: steps(60) });
		vi.advanceTimersByTime(30_000);
		const last = { steps: steps(45) };
		lapse.drawn(last);
		vi.advanceTimersByTime(44_999);
		expect(lapsed).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(lapsed).toHaveBeenCalledExactlyOnceWith(last);
		lapse.drawn({ steps: steps() });
		vi.advanceTimersByTime(3_600_000);
		expect(lapsed).toHaveBeenCalledOnce();
	});

	it('lapses an answer held past the longest timer a browser keeps only once it is up', () => {
		// A timer longer than 2^31 - 1 ms (about 24.8 days) fires at
		// once; an answer resting on a row kept for thirty days says so.
		const lapsed = vi.fn();
		const lapse = new Lapse(lapsed, new AbortController().signal);
		const month = 30 * 24 * 60 * 60;
		const drawn = { steps: steps(month) };
		lapse.drawn(drawn);
		vi.advanceTimersByTime(1_000);
		expect(lapsed).not.toHaveBeenCalled();
		vi.advanceTimersByTime(month * 1000 - 1_001);
		expect(lapsed).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(lapsed).toHaveBeenCalledExactlyOnceWith(drawn);
	});

	it('lapses nothing once the page has gone', () => {
		const lapsed = vi.fn();
		const gone = new AbortController();
		const lapse = new Lapse(lapsed, gone.signal);
		lapse.drawn({ steps: steps(60) });
		gone.abort();
		vi.advanceTimersByTime(120_000);
		lapse.drawn({ steps: steps(60) });
		vi.advanceTimersByTime(120_000);
		expect(lapsed).not.toHaveBeenCalled();
	});
});

describe('lapseAt', () => {
	it('is the soonest recheck_in after the draw for answers never kept', () => {
		fc.assert(
			fc.property(
				fc.array(fc.option(fc.integer({ min: 0, max: 86_400 }), { nil: undefined }), {
					maxLength: 5
				}),
				fc.integer({ min: 0, max: 2 ** 40 }),
				(rechecks, now) => {
					const drawn = Object.fromEntries(
						rechecks.map((recheck, i) => [`v${i}`, steps(recheck).a])
					);
					const said = rechecks.filter((n): n is number => n !== undefined);
					expect(lapseAt(drawn, now)).toBe(
						said.length === 0 ? null : now + Math.min(...said) * 1000
					);
				}
			)
		);
	});

	it('is when a kept answer lapses, whenever it is drawn', () => {
		const kept = new Map<string, Steps>();
		const [one] = Object.values(steps(60));
		keepAll(kept, [['a', { cap: 12, playing: 5 }]], [one], 1_000_000, factsRevision());
		expect(lapseAt({ a: one }, 1_000_000 + 50_000)).toBe(1_060_000);
		// Past it: the time it lapsed, which the timer takes as now.
		expect(lapseAt({ a: one }, 1_000_000 + 90_000)).toBe(1_060_000);
	});

	it('takes the soonest of a kept answer and one never kept', () => {
		const kept = new Map<string, Steps>();
		const [one] = Object.values(steps(60));
		keepAll(kept, [['a', { cap: 12, playing: 5 }]], [one], 1_000_000, factsRevision());
		const fresh = steps(30).a;
		expect(lapseAt({ a: one, b: fresh }, 1_040_000)).toBe(1_060_000);
		expect(lapseAt({ a: one, b: fresh }, 1_020_000)).toBe(1_050_000);
	});
});
