// The hold of a guessed card's slip while its quiet settle reads.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { GuessSettle } from '$lib/api';
import {
	HOLD_MS,
	__resetGuessSettlesForTests,
	followSession,
	followSettle,
	guessSettleOf,
	noteGuessSettle,
	type Quiet,
	type QuietDeps
} from './guess-hold';

beforeEach(() => __resetGuessSettlesForTests());

/** A wait the test answers, a clock the test moves, and what was said. */
function harness() {
	let answer: (landed: boolean) => void = () => {};
	let fire: (() => void) | null = null;
	const changes: Quiet[] = [];
	const asked: { tickets: number[]; signal: AbortSignal }[] = [];
	const deps: QuietDeps = {
		landed: (tickets, signal) => {
			asked.push({ tickets, signal });
			return new Promise((resolve) => {
				answer = resolve;
			});
		},
		after: vi.fn((ms: number, fn: () => void) => {
			expect(ms).toBe(HOLD_MS);
			fire = fn;
			return () => {
				fire = null;
			};
		}),
		change: (quiet) => changes.push(quiet),
		settled: vi.fn()
	};
	return {
		deps,
		changes,
		asked,
		land: async (landed: boolean) => {
			answer(landed);
			await Promise.resolve();
			await Promise.resolve();
		},
		pass: () => fire?.(),
		timing: () => fire !== null
	};
}

const reading: GuessSettle = { state: 'settling', ticket: 7 };

describe('followSettle', () => {
	it('follows nothing for a play that carries no settle: the released slip', () => {
		const h = harness();
		expect(followSettle(undefined, h.deps, new AbortController().signal)).toBeUndefined();
		expect(h.asked).toEqual([]);
		expect(h.deps.after).not.toHaveBeenCalled();
	});

	it('starts settled or asking when the play already knew, waiting on nothing', () => {
		const h = harness();
		const signal = new AbortController().signal;
		expect(followSettle({ state: 'settled' }, h.deps, signal)).toBe('settled');
		expect(followSettle({ state: 'ask' }, h.deps, signal)).toBe('asks');
		// A read the backend could hold no ticket for is never heard of.
		expect(followSettle({ state: 'settling' }, h.deps, signal)).toBe('asks');
		expect(h.asked).toEqual([]);
		expect(h.deps.after).not.toHaveBeenCalled();
		// The play's own answer recorded what a settled play records.
		expect(h.deps.settled).not.toHaveBeenCalled();
	});

	it('holds while the read runs, and settles when it lands within the hold', async () => {
		const h = harness();
		expect(followSettle(reading, h.deps, new AbortController().signal)).toBe('holding');
		expect(h.asked.map((a) => a.tickets)).toEqual([[7]]);
		await h.land(true);
		expect(h.changes).toEqual(['settled']);
		expect(h.deps.settled).toHaveBeenCalledTimes(1);
		// The hold's clock stopped with it.
		expect(h.timing()).toBe(false);
	});

	it('asks at once when the read ends without settling', async () => {
		const h = harness();
		followSettle(reading, h.deps, new AbortController().signal);
		await h.land(false);
		expect(h.changes).toEqual(['asks']);
		expect(h.deps.settled).not.toHaveBeenCalled();
		expect(h.timing()).toBe(false);
	});

	it('asks once the hold passes, and still settles when the read lands late', async () => {
		const h = harness();
		followSettle(reading, h.deps, new AbortController().signal);
		h.pass();
		expect(h.changes).toEqual(['asks']);
		await h.land(true);
		expect(h.changes).toEqual(['asks', 'settled']);
		expect(h.deps.settled).toHaveBeenCalledTimes(1);
	});

	it('says nothing more once the hold passed and the read ends unsettled', async () => {
		const h = harness();
		followSettle(reading, h.deps, new AbortController().signal);
		h.pass();
		await h.land(false);
		expect(h.changes).toEqual(['asks']);
	});

	it('hears nothing once the page left: the wait and the hold end with it', async () => {
		const h = harness();
		const page = new AbortController();
		followSettle(reading, h.deps, page.signal);
		page.abort();
		expect(h.asked[0].signal.aborted).toBe(true);
		expect(h.timing()).toBe(false);
		await h.land(true);
		expect(h.changes).toEqual([]);
		expect(h.deps.settled).not.toHaveBeenCalled();
	});

	it('never goes back once settled, and settles at most once', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.constantFrom('pass', 'land', 'miss'), { maxLength: 4 }),
				async (steps) => {
					const h = harness();
					followSettle(reading, h.deps, new AbortController().signal);
					let answered = false;
					for (const step of steps) {
						if (step === 'pass') h.pass();
						else if (!answered) {
							answered = true;
							await h.land(step === 'land');
						}
					}
					const settledAt = h.changes.indexOf('settled');
					if (settledAt >= 0) expect(h.changes.slice(settledAt)).toEqual(['settled']);
					expect(vi.mocked(h.deps.settled).mock.calls.length).toBe(settledAt >= 0 ? 1 : 0);
					// Each move is a change: nothing is said twice in a row.
					h.changes.forEach((c, i) => expect(c).not.toBe(h.changes[i - 1]));
				}
			)
		);
	});
});

describe('the hold on the wall clock', () => {
	it('asks once the hold passes with no clock given, and not before', async () => {
		vi.useFakeTimers();
		try {
			const changes: Quiet[] = [];
			const deps: QuietDeps = {
				landed: () => new Promise(() => {}),
				change: (quiet) => changes.push(quiet),
				settled: vi.fn()
			};
			expect(followSettle(reading, deps, new AbortController().signal)).toBe('holding');
			await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
			expect(changes).toEqual([]);
			await vi.advanceTimersByTimeAsync(1);
			expect(changes).toEqual(['asks']);
		} finally {
			vi.useRealTimers();
		}
	});

	it('lets the timer go when the visit ends before the hold passes', async () => {
		vi.useFakeTimers();
		try {
			const changes: Quiet[] = [];
			const visit = new AbortController();
			followSettle(
				reading,
				{ landed: () => new Promise(() => {}), change: (q) => changes.push(q), settled: vi.fn() },
				visit.signal
			);
			visit.abort();
			expect(vi.getTimerCount()).toBe(0);
			await vi.advanceTimersByTimeAsync(HOLD_MS);
			expect(changes).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('the settle a session was opened with', () => {
	it('is read by the session it was noted for, and none for any other', () => {
		noteGuessSettle({ session_id: 's-1', guess_settle: reading });
		noteGuessSettle({ session_id: 's-2' });
		expect(guessSettleOf('s-1')).toEqual(reading);
		expect(guessSettleOf('s-2')).toBeUndefined();
		expect(guessSettleOf('s-3')).toBeUndefined();
	});

	it('keeps the latest sessions only', () => {
		for (let i = 0; i < 100; i++) {
			noteGuessSettle({ session_id: `s-${i}`, guess_settle: { state: 'ask' } });
		}
		expect(guessSettleOf('s-0')).toBeUndefined();
		expect(guessSettleOf('s-99')).toEqual({ state: 'ask' });
	});
});

describe('following the session a play opened', () => {
	it('follows the settle the session was opened with, and nothing for another', async () => {
		noteGuessSettle({ session_id: 's-1', guess_settle: reading });
		const h = harness();
		const settled = vi.fn();
		const deps = { ...h.deps, settled };
		expect(followSession('s-2', deps, new AbortController().signal)).toBeUndefined();
		expect(followSession('s-1', deps, new AbortController().signal)).toBe('holding');
		expect(h.asked.map((a) => a.tickets)).toEqual([[7]]);
		await h.land(true);
		expect(h.changes).toEqual(['settled']);
		expect(settled).toHaveBeenCalledExactlyOnceWith(false);
	});

	it('tells whether the episode the session opened on is one it could not verify', async () => {
		noteGuessSettle({ session_id: 's-1', guess_settle: reading, episode_unverified: true });
		const h = harness();
		const settled = vi.fn();
		followSession('s-1', { ...h.deps, settled }, new AbortController().signal);
		await h.land(true);
		expect(settled).toHaveBeenCalledExactlyOnceWith(true);
	});

	it('a session whose settle landed is settled when followed again, and records nothing again', async () => {
		noteGuessSettle({ session_id: 's-1', guess_settle: reading });
		const first = harness();
		followSession('s-1', { ...first.deps, settled: vi.fn() }, new AbortController().signal);
		await first.land(true);

		const again = harness();
		const settled = vi.fn();
		expect(followSession('s-1', { ...again.deps, settled }, new AbortController().signal)).toBe(
			'settled'
		);
		expect(again.asked).toEqual([]);
		expect(settled).not.toHaveBeenCalled();
		expect(guessSettleOf('s-1')).toEqual({ state: 'settled' });
	});

	it('a session whose read ended unsettled is followed again as it was', async () => {
		noteGuessSettle({ session_id: 's-1', guess_settle: reading });
		const first = harness();
		followSession('s-1', { ...first.deps, settled: vi.fn() }, new AbortController().signal);
		await first.land(false);
		expect(guessSettleOf('s-1')).toEqual(reading);
	});
});
