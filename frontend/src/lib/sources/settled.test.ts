import { describe, expect, it } from 'vitest';
import { readEnds } from './settled';

describe('what ends a read of the rows', () => {
	const signals = () => ({ page: new AbortController(), stop: new AbortController() });

	it('is the page going or its bound', () => {
		const left = signals();
		const ends = readEnds(left.page.signal, false, left.stop.signal);
		expect(ends.aborted).toBe(false);
		left.page.abort();
		expect(ends.aborted).toBe(true);

		const late = signals();
		const bound = readEnds(late.page.signal, false, late.stop.signal);
		late.stop.abort();
		expect(bound.aborted).toBe(true);
	});

	it('is its bound alone, read for the switches still queued as the page goes', () => {
		const { page, stop } = signals();
		const ends = readEnds(page.signal, true, stop.signal);
		page.abort();
		expect(ends.aborted).toBe(false);
		stop.abort();
		expect(ends.aborted).toBe(true);
	});

	it('is the page alone for the first read, which has no bound here', () => {
		const { page } = signals();
		const ends = readEnds(page.signal);
		page.abort();
		expect(ends.aborted).toBe(true);
	});
});
