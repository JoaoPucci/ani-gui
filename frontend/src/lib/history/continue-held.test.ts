import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECK_BOUND_MS } from '$lib/availability/check-bound';
import {
	backAfterCheck,
	cardHeld,
	cardUnitLast,
	checkHeldAgain,
	continueCap,
	withOffer,
	type HeldAnswer,
	type ShowOffers
} from './continue-held';
import type { OfferedEpisodes } from '$lib/availability/episode-offer';

const none: OfferedEpisodes = { alsoPlayable: [], withheld: [], joined: [] };
/** 1–4 play, 5 is held back, 6–10 play past it, 11 just aired. */
const holed: OfferedEpisodes = {
	alsoPlayable: [{ from: 6, to: 10 }],
	withheld: [
		{ from: 5, to: 5 },
		{ from: 11, to: 11 }
	],
	joined: []
};
const answer = (over: Partial<HeldAnswer> = {}): HeldAnswer => ({
	available: true,
	episode_count: 4,
	extra_episodes: [],
	offered: holed,
	...over
});

describe('withOffer', () => {
	it('keeps what a check said past its count, by show', () => {
		const book = withOffer({}, 'k1', answer({ extra_episodes: ['7.5'] }));
		expect(book).toEqual({ k1: { offered: holed, extras: ['7.5'] } });
	});

	it('keeps what it had when a check settles nothing', () => {
		const book = withOffer({}, 'k1', answer());
		expect(withOffer(book, 'k1', answer({ offered: none, unsettled: 'unanswered' }))).toBe(book);
		// A refusal by name settles the show, and is kept as any answer.
		expect(withOffer(book, 'k1', answer({ offered: none, unsettled: 'refused' }))).toEqual({
			k1: { offered: none, extras: [] }
		});
	});

	it('keeps nothing from an answer that says nothing past its count', () => {
		const book: ShowOffers = { k1: { offered: holed, extras: [] } };
		expect(withOffer(book, 'k1', { available: true, episode_count: 4 })).toBe(book);
		expect(withOffer(book, 'k2', null)).toBe(book);
	});
});

describe('continueCap', () => {
	const book: ShowOffers = { k1: { offered: holed, extras: [] } };

	it('reaches past a gap and through the episodes held back', () => {
		expect(continueCap(book, 'k1', 4)).toBe(11);
	});

	it('is the cap as it was for a show nothing was said about', () => {
		expect(continueCap(book, 'k2', 4)).toBe(4);
		expect(continueCap(book, 'k1', null)).toBeNull();
	});
});

describe('cardHeld', () => {
	const book: ShowOffers = { k1: { offered: holed, extras: [] } };

	it('holds a card whose episode is held back, and no other', () => {
		expect(cardHeld(book, 'k1', 5)).toBe(true);
		expect(cardHeld(book, 'k1', 11)).toBe(true);
		expect(cardHeld(book, 'k1', 4)).toBe(false);
		expect(cardHeld(book, 'k1', 7)).toBe(false);
		expect(cardHeld(book, 'k2', 5)).toBe(false);
		expect(cardHeld(book, 'k1', null)).toBe(false);
	});
});

describe('cardUnitLast', () => {
	const joined: OfferedEpisodes = {
		alsoPlayable: [],
		withheld: [],
		joined: [{ first: 1, last: 2, secs: 2866 }]
	};
	const book: ShowOffers = { k1: { offered: joined, extras: [] } };

	it("is the last episode of a file the check lists as beginning at the card's episode", () => {
		expect(cardUnitLast(book, 'k1', 1, null)).toBe(2);
		expect(cardUnitLast(book, 'k1', 1, 'standard')).toBe(2);
	});

	it('is none for another episode, another copy, another show, or no check that said', () => {
		expect(cardUnitLast(book, 'k1', 2, null)).toBeNull();
		expect(cardUnitLast(book, 'k1', 3, null)).toBeNull();
		expect(cardUnitLast(book, 'k1', 1, 'uncensored')).toBeNull();
		expect(cardUnitLast(book, 'k2', 1, null)).toBeNull();
		expect(cardUnitLast(book, 'k1', null, null)).toBeNull();
		expect(cardUnitLast({}, 'k1', 1, null)).toBeNull();
	});
});

describe('backAfterCheck', () => {
	it('has the episode back once the check plays it, in the run from 1 or past a gap', () => {
		expect(backAfterCheck(answer({ episode_count: 10, offered: none }), 5)).toBe(true);
		expect(
			backAfterCheck(answer({ offered: { ...holed, alsoPlayable: [{ from: 5, to: 10 }] } }), 5)
		).toBe(false);
		expect(
			backAfterCheck(
				answer({ offered: { ...none, alsoPlayable: [{ from: 5, to: 10 }], withheld: [] } }),
				5
			)
		).toBe(true);
	});

	it('does not have it back while held, past what plays, or the show not carried', () => {
		expect(backAfterCheck(answer(), 5)).toBe(false);
		expect(backAfterCheck(answer({ offered: none }), 12)).toBe(false);
		expect(backAfterCheck(answer({ available: false, episode_count: null }), 3)).toBe(false);
	});
});

describe('checkHeldAgain', () => {
	function deps(ask: () => Promise<HeldAnswer>) {
		const log: string[] = [];
		return {
			log,
			deps: {
				ask,
				record: vi.fn((a: HeldAnswer) => log.push(`record:${a.episode_count}`)),
				play: () => log.push('play'),
				stillHeld: () => log.push('still'),
				couldNotCheck: () => log.push('unchecked'),
				onBusy: (busy: boolean) => log.push(busy ? 'busy' : 'idle')
			}
		};
	}

	it('plays at once when the episode is back, the answer kept first', async () => {
		const h = deps(async () => answer({ episode_count: 10, offered: none }));
		expect(await checkHeldAgain(5, h.deps)).toBe(true);
		expect(h.log).toEqual(['busy', 'idle', 'record:10', 'play']);
	});

	it('says it still cannot be played when it is not', async () => {
		const h = deps(async () => answer());
		expect(await checkHeldAgain(5, h.deps)).toBe(false);
		expect(h.log).toEqual(['busy', 'idle', 'record:4', 'still']);
	});

	it('says it could not be checked when the check fails, and keeps nothing', async () => {
		const h = deps(async () => {
			throw new Error('down');
		});
		expect(await checkHeldAgain(5, h.deps)).toBe(false);
		expect(h.log).toEqual(['busy', 'idle', 'unchecked']);
	});

	it('says it could not be checked when the check settles nothing, and keeps nothing', async () => {
		const h = deps(async () =>
			answer({ episode_count: 10, offered: none, unsettled: 'unanswered' })
		);
		expect(await checkHeldAgain(5, h.deps)).toBe(false);
		expect(h.log).toEqual(['busy', 'idle', 'unchecked']);
	});

	it('says it could not be checked when only a source that did not answer holds the episode', async () => {
		// Other sources answered, so the show is settled; the one that has
		// episode 5 did not, and nobody said whether it can be played.
		const h = deps(async () => answer({ unreachable: [{ from: 5, to: 5 }] }));
		expect(await checkHeldAgain(5, h.deps)).toBe(false);
		expect(h.log).toEqual(['busy', 'idle', 'record:4', 'unchecked']);
	});

	it('says it still cannot be played when the source that did not answer holds another episode', async () => {
		const h = deps(async () => answer({ unreachable: [{ from: 8, to: 9 }] }));
		expect(await checkHeldAgain(5, h.deps)).toBe(false);
		expect(h.log).toEqual(['busy', 'idle', 'record:4', 'still']);
	});

	it('does nothing once the viewer has moved on', async () => {
		const h = deps(async () => answer({ episode_count: 10, offered: none }));
		expect(await checkHeldAgain(5, { ...h.deps, isCurrent: () => false })).toBe(false);
		expect(h.log).toEqual(['busy', 'idle']);
	});

	describe('a check that never answers', () => {
		beforeEach(() => void vi.useFakeTimers());
		afterEach(() => void vi.useRealTimers());

		it('could not be checked past the bound, and what it says after is not taken', async () => {
			let land!: (a: HeldAnswer) => void;
			const h = deps(() => new Promise((resolve) => (land = resolve)));
			const checked = checkHeldAgain(5, h.deps);
			await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS - 1);
			expect(h.log).toEqual(['busy']);
			await vi.advanceTimersByTimeAsync(1);
			expect(h.log).toEqual(['busy', 'idle', 'unchecked']);
			await expect(checked).resolves.toBe(false);
			land(answer({ episode_count: 10, offered: none }));
			await vi.advanceTimersByTimeAsync(0);
			expect(h.log).toEqual(['busy', 'idle', 'unchecked']);
		});

		it('is stopped past the bound, and one that answers never is', async () => {
			const signals: (AbortSignal | undefined)[] = [];
			const h = deps(async () => answer());
			const ask = vi.fn((signal?: AbortSignal) => {
				signals.push(signal);
				return new Promise<HeldAnswer>(() => {});
			});
			void checkHeldAgain(5, { ...h.deps, ask });
			await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS - 1);
			expect(signals.map((s) => s?.aborted)).toEqual([false]);
			await vi.advanceTimersByTimeAsync(1);
			expect(signals.map((s) => s?.aborted)).toEqual([true]);
			ask.mockImplementationOnce(async (signal) => {
				signals.push(signal);
				return answer();
			});
			await checkHeldAgain(5, { ...h.deps, ask });
			await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS);
			expect(signals[1]?.aborted).toBe(false);
		});

		it('says nothing past the bound to a viewer who moved on', async () => {
			const h = deps(() => new Promise(() => {}));
			void checkHeldAgain(5, { ...h.deps, isCurrent: () => false });
			await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS);
			expect(h.log).toEqual(['busy', 'idle']);
		});
	});

	describe('a callback that throws', () => {
		// Home starts the check with `void`: nothing may escape it. The card
		// leaves its busy look, the viewer is told it could not be checked,
		// and the throw is said once.
		const boom = () => {
			throw new Error('the page could not take it');
		};
		async function settles(
			deps: Parameters<typeof checkHeldAgain>[1],
			episode = 5
		): Promise<{ result: boolean; logged: number }> {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			try {
				const result = await checkHeldAgain(episode, deps);
				return { result, logged: logged.mock.calls.length };
			} finally {
				logged.mockRestore();
			}
		}

		it('says it could not be checked when keeping the answer throws', async () => {
			const h = deps(async () => answer({ episode_count: 10, offered: none }));
			const play = vi.fn();
			expect(await settles({ ...h.deps, record: boom, play })).toEqual({
				result: false,
				logged: 1
			});
			expect(play).not.toHaveBeenCalled();
			expect(h.log).toEqual(['busy', 'idle', 'unchecked']);
		});

		it('says it could not be checked when playing the card throws', async () => {
			const h = deps(async () => answer({ episode_count: 10, offered: none }));
			expect(await settles({ ...h.deps, play: boom })).toEqual({ result: false, logged: 1 });
			expect(h.log).toEqual(['busy', 'idle', 'record:10', 'unchecked']);
		});

		it('says it could not be checked when saying it is still held throws', async () => {
			const h = deps(async () => answer());
			expect(await settles({ ...h.deps, stillHeld: boom })).toEqual({
				result: false,
				logged: 1
			});
			expect(h.log).toEqual(['busy', 'idle', 'record:4', 'unchecked']);
		});

		it('says nothing more when saying it could not be checked throws', async () => {
			const h = deps(async () => {
				throw new Error('down');
			});
			const couldNotCheck = vi.fn(boom);
			expect(await settles({ ...h.deps, couldNotCheck })).toEqual({
				result: false,
				logged: 1
			});
			expect(couldNotCheck).toHaveBeenCalledTimes(1);
			expect(h.log).toEqual(['busy', 'idle']);
		});

		it('asks nothing, and leaves the busy look, when marking the card busy throws', async () => {
			const ask = vi.fn(async () => answer());
			const h = deps(ask);
			const onBusy = (busy: boolean) => {
				if (busy) boom();
				h.log.push('idle');
			};
			expect(await settles({ ...h.deps, onBusy })).toEqual({ result: false, logged: 1 });
			expect(ask).not.toHaveBeenCalled();
			expect(h.log).toEqual(['idle', 'unchecked']);
		});

		it('says it could not be checked when leaving the busy look throws', async () => {
			const h = deps(async () => answer({ episode_count: 10, offered: none }));
			const onBusy = vi.fn((busy: boolean) => {
				if (!busy) boom();
				h.log.push('busy');
			});
			expect(await settles({ ...h.deps, onBusy })).toEqual({ result: false, logged: 1 });
			// Asked to leave it once: a second try would throw again.
			expect(onBusy.mock.calls).toEqual([[true], [false]]);
			expect(h.log).toEqual(['busy', 'unchecked']);
		});

		it('says nothing to a viewer who left once the check came back, when leaving the busy look throws', async () => {
			// The notice is the page's global toast: it would land on the page
			// they went to.
			for (const isCurrent of [() => false, boom]) {
				const h = deps(async () => answer({ episode_count: 10, offered: none }));
				const onBusy = (busy: boolean) => {
					if (!busy) boom();
					h.log.push('busy');
				};
				expect(await settles({ ...h.deps, onBusy, isCurrent })).toEqual({
					result: false,
					logged: 1
				});
				expect(h.log).toEqual(['busy']);
			}
		});

		it('takes the viewer as gone when asking whether they are still there throws', async () => {
			// The notice would land on whatever page they moved to.
			const h = deps(async () => answer({ episode_count: 10, offered: none }));
			expect(await settles({ ...h.deps, isCurrent: boom })).toEqual({
				result: false,
				logged: 1
			});
			expect(h.log).toEqual(['busy', 'idle']);
		});

		it('reads a check that throws before it is sent as a check that failed, said once', async () => {
			const h = deps(boom);
			expect(await settles(h.deps)).toEqual({ result: false, logged: 1 });
			expect(h.log).toEqual(['busy', 'idle', 'unchecked']);
		});

		it('logs every throw on the one line when settling throws too', async () => {
			const h = deps(async () => answer());
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			try {
				await expect(
					checkHeldAgain(5, {
						...h.deps,
						stillHeld: boom,
						couldNotCheck: () => {
							throw new Error('the notice could not be shown');
						}
					})
				).resolves.toBe(false);
				expect(logged).toHaveBeenCalledTimes(1);
				expect(logged.mock.calls[0]).toHaveLength(3);
			} finally {
				logged.mockRestore();
			}
		});
	});
});
