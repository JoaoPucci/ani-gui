// The hold of a guessed card's slip while its quiet settle reads.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { GuessSettle } from '$lib/api';
import {
	__resetGuessSettlesForTests,
	followSession,
	guessSettleOf,
	noteGuessSettle,
	noteRecorded,
	type SessionDeps
} from './guess-session';
import { HOLD_MS, followSettle, type Quiet, type QuietDeps } from './guess-hold';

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

// The player follows the settle with nothing holding its promise: a
// callback of the page's that throws, or a wait that rejects, is logged
// once, and the guess still settles when it did.
describe('followSettle, a callback that throws', () => {
	const flush = () => new Promise((r) => setTimeout(r, 0));

	it('records the guess as the show when moving the slip to settled throws, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const h = harness();
			h.deps.change = (quiet) => {
				if (quiet === 'settled') throw new Error('cannot draw');
			};
			followSettle(reading, h.deps, new AbortController().signal);
			await h.land(true);
			await flush();
			expect(h.deps.settled).toHaveBeenCalledTimes(1);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('logs a move to asking that throws once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const h = harness();
			h.deps.change = () => {
				throw new Error('cannot draw');
			};
			followSettle(reading, h.deps, new AbortController().signal);
			await h.land(false);
			await flush();
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('logs both when moving the slip to settled and recording the guess each throw', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const h = harness();
			const moving = new Error('cannot draw');
			h.deps.change = (quiet) => {
				if (quiet === 'settled') throw moving;
			};
			h.deps.settled = () => {
				throw new Error('cannot record');
			};
			followSettle(reading, h.deps, new AbortController().signal);
			await h.land(true);
			await flush();
			expect(logged).toHaveBeenCalledTimes(2);
			expect(logged.mock.calls.some((c) => c.includes(moving))).toBe(true);
		} finally {
			logged.mockRestore();
		}
	});

	it('logs a move to asking that throws as the hold passes, once, and nothing escapes', () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const h = harness();
			h.deps.change = () => {
				throw new Error('cannot draw');
			};
			followSettle(reading, h.deps, new AbortController().signal);
			expect(() => h.pass()).not.toThrow();
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('logs a wait that throws before it starts, once, and asks once the hold passes', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const h = harness();
			h.deps.landed = () => {
				throw new Error('no wait');
			};
			let quiet: Quiet | undefined;
			expect(() => {
				quiet = followSettle(reading, h.deps, new AbortController().signal);
			}).not.toThrow();
			expect(quiet).toBe('holding');
			await new Promise((r) => setTimeout(r, 0));
			expect(logged).toHaveBeenCalledTimes(1);
			h.pass();
			expect(h.changes).toEqual(['asks']);
		} finally {
			logged.mockRestore();
		}
	});

	it('logs a wait that rejects once, and asks once the hold passes', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const h = harness();
			h.deps.landed = () => Promise.reject(new Error('the wait broke'));
			followSettle(reading, h.deps, new AbortController().signal);
			await flush();
			expect(logged).toHaveBeenCalledTimes(1);
			h.pass();
			expect(h.changes).toEqual(['asks']);
		} finally {
			logged.mockRestore();
		}
	});
});

describe('a read that ends unlanded, and what is known then', () => {
	/** `harness`, with what is known answered by the test. */
	function knowing() {
		const h = harness();
		let tell: (known: boolean) => void = () => {};
		const known = vi.fn(
			() =>
				new Promise<boolean>((resolve) => {
					tell = resolve;
				})
		);
		return {
			...h,
			deps: { ...h.deps, known },
			known,
			tell: async (k: boolean) => {
				tell(k);
				await Promise.resolve();
				await Promise.resolve();
			}
		};
	}

	it('settles when what is known settles the guess: a ticket the backend forgot', async () => {
		const h = knowing();
		followSettle(reading, h.deps, new AbortController().signal);
		await h.land(false);
		expect(h.known).toHaveBeenCalledOnce();
		expect(h.changes).toEqual([]);
		await h.tell(true);
		expect(h.changes).toEqual(['settled']);
		expect(h.deps.settled).toHaveBeenCalledOnce();
		expect(h.timing()).toBe(false);
	});

	it('asks when what is known says nothing', async () => {
		const h = knowing();
		followSettle(reading, h.deps, new AbortController().signal);
		await h.land(false);
		await h.tell(false);
		expect(h.changes).toEqual(['asks']);
		expect(h.deps.settled).not.toHaveBeenCalled();
	});

	it('withdraws the question when what is known settles it after the hold passed', async () => {
		const h = knowing();
		followSettle(reading, h.deps, new AbortController().signal);
		h.pass();
		await h.land(false);
		await h.tell(true);
		expect(h.changes).toEqual(['asks', 'settled']);
		expect(h.deps.settled).toHaveBeenCalledOnce();
	});

	it('asks when the hold passes while what is known is asked, and withdraws it when that settles', async () => {
		const h = knowing();
		followSettle(reading, h.deps, new AbortController().signal);
		await h.land(false);
		h.pass();
		expect(h.changes).toEqual(['asks']);
		await h.tell(true);
		expect(h.changes).toEqual(['asks', 'settled']);
		expect(h.deps.settled).toHaveBeenCalledOnce();
	});

	it('asks when asking what is known fails', async () => {
		const h = harness();
		const known = vi.fn(() => Promise.reject(new Error('gone')));
		followSettle(reading, { ...h.deps, known }, new AbortController().signal);
		await h.land(false);
		await Promise.resolve();
		expect(h.changes).toEqual(['asks']);
		expect(h.deps.settled).not.toHaveBeenCalled();
		expect(h.timing()).toBe(false);
	});

	it('hears nothing of what is known once the page left', async () => {
		const h = knowing();
		const visit = new AbortController();
		followSettle(reading, h.deps, visit.signal);
		await h.land(false);
		visit.abort();
		await h.tell(true);
		expect(h.changes).toEqual([]);
		expect(h.deps.settled).not.toHaveBeenCalled();
	});

	it('settles a read that landed only once what is known confirms it, the card row read then', async () => {
		const h = knowing();
		followSettle(reading, h.deps, new AbortController().signal);
		await h.land(true);
		expect(h.known).toHaveBeenCalledOnce();
		expect(h.changes).toEqual([]);
		await h.tell(true);
		expect(h.changes).toEqual(['settled']);
		expect(h.deps.settled).toHaveBeenCalledOnce();
	});

	it('asks when a read landed but the card was linked to another show meanwhile', async () => {
		const h = knowing();
		followSettle(reading, h.deps, new AbortController().signal);
		await h.land(true);
		await h.tell(false);
		expect(h.changes).toEqual(['asks']);
		expect(h.deps.settled).not.toHaveBeenCalled();
		expect(h.timing()).toBe(false);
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
		noteRecorded('s-1');

		const again = harness();
		const settled = vi.fn();
		expect(followSession('s-1', { ...again.deps, settled }, new AbortController().signal)).toBe(
			'settled'
		);
		expect(again.asked).toEqual([]);
		expect(settled).not.toHaveBeenCalled();
		expect(guessSettleOf('s-1')).toEqual({ state: 'settled' });
	});

	it('a session whose settle landed but whose record was never made asks for it again', async () => {
		noteGuessSettle({ session_id: 's-1', guess_settle: reading, episode_unverified: true });
		const first = harness();
		followSession('s-1', { ...first.deps, settled: vi.fn() }, new AbortController().signal);
		await first.land(true);
		// The player left before the record could be made.

		const again = harness();
		const settled = vi.fn();
		expect(followSession('s-1', { ...again.deps, settled }, new AbortController().signal)).toBe(
			'settled'
		);
		expect(again.asked).toEqual([]);
		expect(settled).toHaveBeenCalledExactlyOnceWith(true);

		// Once made, a player opened on it again asks for nothing.
		noteRecorded('s-1');
		const third = vi.fn();
		followSession('s-1', { ...harness().deps, settled: third }, new AbortController().signal);
		expect(third).not.toHaveBeenCalled();
	});

	it('logs a due record asked for again whose telling throws once, and nothing escapes', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			noteGuessSettle({ session_id: 's-1', guess_settle: reading });
			const first = harness();
			followSession('s-1', { ...first.deps, settled: vi.fn() }, new AbortController().signal);
			await first.land(true);
			// The player opened on it again, the record still due, and the
			// page's callback throws as it is told.
			followSession(
				's-1',
				{
					...harness().deps,
					known: async () => true,
					settled: () => {
						throw new Error('the page is gone');
					}
				},
				new AbortController().signal
			);
			await new Promise((r) => setTimeout(r, 0));
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('logs a due record asked for again whose ask or telling throws at once, and nothing escapes', async () => {
		const brokenDeps: Partial<SessionDeps>[] = [
			{
				known: () => {
					throw new Error('no row');
				}
			},
			{
				settled: () => {
					throw new Error('the page is gone');
				}
			}
		];
		for (const [i, broken] of brokenDeps.entries()) {
			const id = `s-due-${i}`;
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			try {
				noteGuessSettle({ session_id: id, guess_settle: reading });
				const first = harness();
				followSession(id, { ...first.deps, settled: vi.fn() }, new AbortController().signal);
				await first.land(true);
				// The record still due, the player opened on it again.
				let quiet: Quiet | undefined;
				expect(() => {
					quiet = followSession(
						id,
						{ ...harness().deps, settled: vi.fn(), ...broken },
						new AbortController().signal
					);
				}).not.toThrow();
				expect(quiet).toBe('settled');
				expect(logged).toHaveBeenCalledTimes(1);
			} finally {
				logged.mockRestore();
			}
		}
	});

	it('a due record is asked for again only once what is known still settles the guess', async () => {
		noteGuessSettle({ session_id: 's-1', guess_settle: reading });
		const first = harness();
		followSession('s-1', { ...first.deps, settled: vi.fn() }, new AbortController().signal);
		await first.land(true);

		// The card was linked to another show meanwhile: what is known
		// settles nothing, and no record is asked for.
		const linked = vi.fn();
		followSession(
			's-1',
			{ ...harness().deps, known: async () => false, settled: linked },
			new AbortController().signal
		);
		await Promise.resolve();
		await Promise.resolve();
		expect(linked).not.toHaveBeenCalled();

		// Still settled, the record is asked for; not once the page left.
		const left = vi.fn();
		const visit = new AbortController();
		followSession(
			's-1',
			{ ...harness().deps, known: async () => true, settled: left },
			visit.signal
		);
		visit.abort();
		await Promise.resolve();
		await Promise.resolve();
		expect(left).not.toHaveBeenCalled();
		const settled = vi.fn();
		followSession(
			's-1',
			{ ...harness().deps, known: async () => true, settled },
			new AbortController().signal
		);
		await Promise.resolve();
		await Promise.resolve();
		expect(settled).toHaveBeenCalledExactlyOnceWith(false);
	});

	it('a due record whose ask of what is known fails is not made, and stays due', async () => {
		noteGuessSettle({ session_id: 's-1', guess_settle: reading });
		const first = harness();
		followSession('s-1', { ...first.deps, settled: vi.fn() }, new AbortController().signal);
		await first.land(true);

		const failed = vi.fn();
		followSession(
			's-1',
			{ ...harness().deps, known: () => Promise.reject(new Error('gone')), settled: failed },
			new AbortController().signal
		);
		await Promise.resolve();
		await Promise.resolve();
		expect(failed).not.toHaveBeenCalled();
		const again = vi.fn();
		followSession('s-1', { ...harness().deps, settled: again }, new AbortController().signal);
		expect(again).toHaveBeenCalledExactlyOnceWith(false);
	});

	it('a record noted made for a session that asked for none changes nothing', () => {
		noteGuessSettle({ session_id: 's-1', guess_settle: reading });
		noteRecorded('s-1');
		noteRecorded('s-9');
		expect(guessSettleOf('s-1')).toEqual(reading);
		expect(guessSettleOf('s-9')).toBeUndefined();
	});

	it('a session whose read ended unsettled is followed again as it was', async () => {
		noteGuessSettle({ session_id: 's-1', guess_settle: reading });
		const first = harness();
		followSession('s-1', { ...first.deps, settled: vi.fn() }, new AbortController().signal);
		await first.land(false);
		expect(guessSettleOf('s-1')).toEqual(reading);
	});
});
