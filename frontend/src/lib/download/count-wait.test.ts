import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	allOffReason,
	checkCouldNotTell,
	checkStanding,
	countStillOut,
	countUnread,
	listStillOut,
	namesNothingYet
} from './count-wait';

describe('listStillOut', () => {
	const list = fc.record({
		landed: fc.boolean(),
		failed: fc.boolean(),
		loading: fc.boolean(),
		givenUp: fc.boolean()
	});

	it('is out while the first read is, or one again after a failed one, until it is given up', () => {
		const first = { landed: false, failed: false, loading: true, givenUp: false };
		expect(listStillOut(first)).toBe(true);
		expect(listStillOut({ ...first, givenUp: true })).toBe(false);
		expect(listStillOut({ ...first, landed: true })).toBe(false);
		expect(listStillOut({ ...first, landed: true, failed: true })).toBe(true);
		expect(listStillOut({ ...first, failed: true, loading: false })).toBe(false);
	});

	it('is what the count waits on while nothing counts the show', () => {
		fc.assert(
			fc.property(list, (l) => {
				expect(countStillOut({ settled: true, none: false, count: null, list: l })).toBe(
					listStillOut(l)
				);
			})
		);
	});
});

describe('countStillOut', () => {
	const landed = { landed: true, failed: false, loading: false, givenUp: false };
	const first = { landed: false, failed: false, loading: true, givenUp: false };

	it("waits on the show's answer whatever is known", () => {
		expect(countStillOut({ settled: false, none: false, count: null, list: landed })).toBe(true);
		expect(countStillOut({ settled: false, none: false, count: 24, list: landed })).toBe(true);
	});

	it("waits on Kitsu's list only while nothing counts the show", () => {
		expect(countStillOut({ settled: true, none: false, count: null, list: first })).toBe(true);
		expect(countStillOut({ settled: true, none: false, count: 24, list: first })).toBe(false);
	});

	it("waits on the list read again after it failed, and on no turn of the grid's pages", () => {
		const again = { ...landed, failed: true, loading: true };
		expect(countStillOut({ settled: true, none: false, count: null, list: again })).toBe(true);
		expect(
			countStillOut({ settled: true, none: false, count: null, list: { ...again, failed: false } })
		).toBe(false);
		expect(
			countStillOut({ settled: true, none: false, count: null, list: { ...again, loading: false } })
		).toBe(false);
	});

	it('is over once the answer is in and no read of the list is out', () => {
		fc.assert(
			fc.property(fc.option(fc.nat(50), { nil: null }), fc.boolean(), (count, failed) => {
				const list = { ...landed, failed };
				expect(countStillOut({ settled: true, none: false, count, list })).toBe(false);
			})
		);
	});

	it('is over once the page waits on the list no more, whatever became of its reads', () => {
		fc.assert(
			fc.property(fc.boolean(), fc.boolean(), fc.boolean(), (landed, failed, loading) => {
				const list = { landed, failed, loading, givenUp: true };
				expect(countStillOut({ settled: true, none: false, count: null, list })).toBe(false);
			})
		);
	});

	it('waits on no list for a show no source has in the audio', () => {
		expect(countStillOut({ settled: true, none: true, count: null, list: first })).toBe(false);
	});

	it('is over once a read of the list failed, though none ever landed', () => {
		// The player's strip: a page turned while its first read was out,
		// which then failed.
		const never = { ...landed, landed: false, failed: true };
		expect(countStillOut({ settled: true, none: false, count: null, list: never })).toBe(false);
		expect(
			countStillOut({ settled: true, none: false, count: null, list: { ...never, loading: true } })
		).toBe(true);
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

describe('countUnread', () => {
	const list = fc.record({ read: fc.boolean(), failed: fc.boolean(), givenUp: fc.boolean() });

	it('is a check that came to nothing, whatever became of the list', () => {
		fc.assert(
			fc.property(list, (l) => {
				expect(countUnread({ unchecked: true, list: l })).toBe(true);
			})
		);
	});

	it("is, for a show the source has, Kitsu's first page failed or given up on unread", () => {
		fc.assert(
			fc.property(list, (l) => {
				const nothingCame = !l.read && (l.failed || l.givenUp);
				expect(countUnread({ unchecked: false, list: l })).toBe(nothingCame);
			})
		);
	});
});

describe('checkStanding', () => {
	const listed = fc.constantFrom(null, true, false);

	it('waits on nothing and could not check, once the wait on it is given up', () => {
		fc.assert(
			fc.property(fc.boolean(), listed, (answered, l) => {
				expect(checkStanding({ answered, settled: false, givenUp: true, listed: l })).toEqual({
					out: false,
					moving: false,
					unchecked: true,
					none: false
				});
			})
		);
	});

	it('is as the lookup says it while it is waited on', () => {
		fc.assert(
			fc.property(fc.boolean(), fc.boolean(), listed, (answered, settled, l) => {
				expect(checkStanding({ answered, settled, givenUp: false, listed: l })).toEqual({
					// A "no" with a source still being read is no answer yet.
					out: !answered || (!settled && l === false),
					moving: !settled,
					unchecked: checkCouldNotTell({ settled, listed: l }),
					none: settled && l === false
				});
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
