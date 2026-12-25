import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { CHECK_BOUND_MS } from '$lib/availability/check-bound';
import { CheckWait } from './check-wait.svelte';

describe('CheckWait', () => {
	/** `run` on a clock the case moves. */
	function onClock(run: () => void) {
		vi.useFakeTimers();
		try {
			run();
		} finally {
			vi.useRealTimers();
		}
	}

	it("gives up once the check has been out for the show page's bound, from its sending", () => {
		onClock(() => {
			const wait = new CheckWait();
			wait.settled(false);
			vi.advanceTimersByTime(5000);
			wait.sent();
			vi.advanceTimersByTime(CHECK_BOUND_MS - 1);
			expect(wait.givenUp).toBe(false);
			vi.advanceTimersByTime(1);
			expect(wait.givenUp).toBe(true);
		});
	});

	it('gives up on a check that is never sent, the bound counted from when it was asked', () => {
		onClock(() => {
			const wait = new CheckWait();
			wait.settled(false);
			vi.advanceTimersByTime(CHECK_BOUND_MS);
			expect(wait.givenUp).toBe(true);
		});
	});

	it('takes back what it gave up on once the check is over', () => {
		onClock(() => {
			const wait = new CheckWait();
			wait.settled(false);
			wait.sent();
			vi.advanceTimersByTime(CHECK_BOUND_MS);
			wait.settled(true);
			expect(wait.givenUp).toBe(false);
			vi.advanceTimersByTime(CHECK_BOUND_MS);
			expect(wait.givenUp).toBe(false);
		});
	});

	it('gives another check its whole wait', () => {
		onClock(() => {
			const wait = new CheckWait();
			wait.settled(false);
			wait.sent();
			vi.advanceTimersByTime(CHECK_BOUND_MS - 1);
			wait.settled(false);
			wait.sent();
			vi.advanceTimersByTime(CHECK_BOUND_MS - 1);
			expect(wait.givenUp).toBe(false);
			vi.advanceTimersByTime(1);
			expect(wait.givenUp).toBe(true);
		});
	});

	it('gives up on nothing once the page has gone', () => {
		onClock(() => {
			const wait = new CheckWait();
			wait.settled(false);
			wait.sent();
			wait.end();
			vi.advanceTimersByTime(CHECK_BOUND_MS);
			expect(wait.givenUp).toBe(false);
		});
	});

	it('gives up exactly when the bound of the last check asked has passed with it still out', () => {
		type Step =
			| { kind: 'ask' }
			| { kind: 'send' }
			| { kind: 'over' }
			| { kind: 'wait'; ms: number };
		const step: fc.Arbitrary<Step> = fc.oneof(
			fc.constantFrom<Step>({ kind: 'ask' }, { kind: 'send' }, { kind: 'over' }),
			fc.integer({ min: 1, max: CHECK_BOUND_MS }).map<Step>((ms) => ({ kind: 'wait', ms }))
		);
		fc.assert(
			fc.property(fc.array(step, { maxLength: 20 }), (steps) => {
				onClock(() => {
					const wait = new CheckWait();
					// The model: the check out, how long is left of its wait, and
					// whether its first sending started that anew.
					let out: { left: number; sent: boolean } | null = null;
					for (const s of steps) {
						if (s.kind === 'ask') {
							wait.settled(false);
							out = { left: CHECK_BOUND_MS, sent: false };
						} else if (s.kind === 'over') {
							wait.settled(true);
							out = null;
						} else if (s.kind === 'send') {
							// The pages hear of a sending only for a check they asked.
							if (out === null) continue;
							wait.sent();
							if (!out.sent && out.left > 0) out = { left: CHECK_BOUND_MS, sent: true };
						} else {
							vi.advanceTimersByTime(s.ms);
							if (out) out.left -= s.ms;
						}
						expect(wait.givenUp).toBe(out !== null && out.left <= 0);
					}
				});
			})
		);
	});
});
