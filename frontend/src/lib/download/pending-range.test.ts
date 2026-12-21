import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { followPending } from './pending-range';

function recorded(initial = false) {
	const acts: string[] = [];
	const follow = followPending(initial, {
		ask: () => acts.push('ask'),
		letGo: () => acts.push('letGo')
	});
	return { acts, follow };
}

describe('followPending', () => {
	it('lets go when the check goes out in Range, and asks once it is in', () => {
		const { acts, follow } = recorded();
		follow(true, true);
		follow(false, true);
		expect(acts).toEqual(['letGo', 'ask']);
	});

	it('does nothing for a state it already saw', () => {
		const { acts, follow } = recorded();
		follow(false, true);
		follow(true, true);
		follow(true, true);
		expect(acts).toEqual(['letGo']);
	});

	it('acts only for a dialog open in Range, but remembers every change', () => {
		const { acts, follow } = recorded();
		// The check goes out on All: nothing to let go of.
		follow(true, false);
		// It comes back in Range: Range asks.
		follow(false, true);
		// It goes out and comes back on All: nothing.
		follow(true, false);
		follow(false, false);
		expect(acts).toEqual(['ask']);
	});

	it('starts from the state it is given', () => {
		const { acts, follow } = recorded(true);
		follow(true, true);
		follow(false, true);
		expect(acts).toEqual(['ask']);
	});

	it('acts once for each change seen open in Range, in the direction of the change', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.array(fc.tuple(fc.boolean(), fc.boolean()), { maxLength: 30 }),
				(initial, seen) => {
					const { acts, follow } = recorded(initial);
					const expected: string[] = [];
					let before = initial;
					for (const [pending, openInRange] of seen) {
						follow(pending, openInRange);
						if (pending !== before && openInRange) expected.push(pending ? 'letGo' : 'ask');
						before = pending;
					}
					expect(acts).toEqual(expected);
				}
			)
		);
	});
});

describe('followPending with the count the range is asked for', () => {
	type Follow = (pending: boolean, openInRange: boolean, count: number | null) => void;
	const counted = (initial = false) => {
		const { acts, follow } = recorded(initial);
		return { acts, follow: follow as Follow };
	};

	it('asks afresh for another count, whichever way it moved', () => {
		const { acts, follow } = counted();
		follow(false, true, null);
		expect(acts).toEqual([]);
		follow(false, true, 24);
		follow(false, true, 24);
		follow(false, true, 12);
		expect(acts).toEqual(['ask', 'ask']);
	});

	it('asks once for a count that moved with the check that brought it', () => {
		const { acts, follow } = counted();
		follow(false, true, 24);
		follow(true, true, null);
		follow(true, true, 12);
		follow(false, true, 12);
		expect(acts).toEqual(['letGo', 'ask']);
	});

	it('asks nothing for a count that moved out of Range', () => {
		const { acts, follow } = counted();
		follow(false, false, 24);
		follow(false, false, 12);
		follow(false, true, 12);
		expect(acts).toEqual([]);
	});

	it('acts on each change seen open in Range, and on a count only while nothing is pending', () => {
		const count = fc.constantFrom<number | null>(null, 12, 24);
		fc.assert(
			fc.property(
				fc.array(fc.tuple(fc.boolean(), fc.boolean(), count), { maxLength: 30 }),
				(seen) => {
					const { acts, follow } = counted();
					const expected: string[] = [];
					let pendingBefore = false;
					let countBefore: number | null | undefined;
					for (const [pending, openInRange, max] of seen) {
						follow(pending, openInRange, max);
						const moved = countBefore !== undefined && max !== countBefore;
						if (openInRange) {
							if (pending && !pendingBefore) expected.push('letGo');
							if (!pending && (pendingBefore || moved)) expected.push('ask');
						}
						pendingBefore = pending;
						countBefore = max;
					}
					expect(acts).toEqual(expected);
				}
			)
		);
	});
});
