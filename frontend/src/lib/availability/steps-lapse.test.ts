// An answer drawn lapses when its steps say when to ask again, and only
// the answer drawn last does.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Steps } from './steps';
import { Lapse } from './steps-lapse';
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
