import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import * as countWait from './count-wait';

const { countStillOut, namesNothingYet } = countWait;
const { allOffReason, checkCouldNotTell } = countWait as unknown as {
	allOffReason: (dialog: {
		countPending: boolean;
		countAwaited: boolean;
		countUnchecked: boolean;
	}) => 'checking' | 'unchecked' | 'uncounted';
	checkCouldNotTell: (check: { settled: boolean; listed: boolean | null }) => boolean;
};

describe('countStillOut', () => {
	const landed = { landed: true, failed: false, loading: false };
	const first = { landed: false, failed: false, loading: true };

	it("waits on the show's answer whatever is known", () => {
		expect(countStillOut({ settled: false, count: null, list: landed })).toBe(true);
		expect(countStillOut({ settled: false, count: 24, list: landed })).toBe(true);
	});

	it("waits on Kitsu's list only while nothing counts the show", () => {
		expect(countStillOut({ settled: true, count: null, list: first })).toBe(true);
		expect(countStillOut({ settled: true, count: 24, list: first })).toBe(false);
	});

	it("waits on the list read again after it failed, and on no turn of the grid's pages", () => {
		const again = { landed: true, failed: true, loading: true };
		expect(countStillOut({ settled: true, count: null, list: again })).toBe(true);
		expect(countStillOut({ settled: true, count: null, list: { ...again, failed: false } })).toBe(
			false
		);
		expect(countStillOut({ settled: true, count: null, list: { ...again, loading: false } })).toBe(
			false
		);
	});

	it('is over once the answer is in and no read of the list is out', () => {
		fc.assert(
			fc.property(fc.option(fc.nat(50), { nil: null }), fc.boolean(), (count, failed) => {
				const list = { landed: true, failed, loading: false };
				expect(countStillOut({ settled: true, count, list })).toBe(false);
			})
		);
	});
});

describe('namesNothingYet', () => {
	const count = fc.option(fc.nat(50), { nil: null });
	const state = fc.record({
		countPending: fc.boolean(),
		countAwaited: fc.boolean(),
		rangeAsking: fc.boolean(),
		maxEpisode: count
	});

	it('never holds the episode the dialog opened for', () => {
		fc.assert(
			fc.property(state, (s) => {
				expect(namesNothingYet({ ...s, mode: 'this' })).toBe(false);
			})
		);
	});

	it('holds All and Range while the episodes are checked again', () => {
		fc.assert(
			fc.property(state, fc.constantFrom('all' as const, 'range' as const), (s, mode) => {
				expect(namesNothingYet({ ...s, mode, countPending: true })).toBe(true);
			})
		);
	});

	it('holds Range for its own question, and All for a count it lacks and that can come', () => {
		fc.assert(
			fc.property(state, (s) => {
				const checked = { ...s, countPending: false };
				expect(namesNothingYet({ ...checked, mode: 'range' })).toBe(s.rangeAsking);
				const counted = s.maxEpisode !== null && s.maxEpisode > 0;
				expect(namesNothingYet({ ...checked, mode: 'all' })).toBe(s.countAwaited && !counted);
			})
		);
	});
});

describe('checkCouldNotTell', () => {
	it('is a check that is over and gave no verdict on the show', () => {
		expect(checkCouldNotTell({ settled: true, listed: null })).toBe(true);
		expect(checkCouldNotTell({ settled: false, listed: null })).toBe(false);
	});

	it('is never one that gave a verdict', () => {
		fc.assert(
			fc.property(fc.boolean(), fc.boolean(), (settled, listed) => {
				expect(checkCouldNotTell({ settled, listed })).toBe(false);
			})
		);
	});
});

describe('allOffReason', () => {
	const state = fc.record({
		countPending: fc.boolean(),
		countAwaited: fc.boolean(),
		countUnchecked: fc.boolean()
	});

	it('says it is checking while a count can still come, whatever failed before', () => {
		fc.assert(
			fc.property(state, (s) => {
				expect(allOffReason(s) === 'checking').toBe(s.countPending || s.countAwaited);
			})
		);
	});

	it('tells a check that failed from a show without a count', () => {
		const over = { countPending: false, countAwaited: false };
		expect(allOffReason({ ...over, countUnchecked: true })).toBe('unchecked');
		expect(allOffReason({ ...over, countUnchecked: false })).toBe('uncounted');
	});
});
