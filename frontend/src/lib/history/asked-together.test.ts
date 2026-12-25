// The Continue cards' failed questions, asked again together: a throw
// asking one, or reading its answer, is a question that failed — said
// once, never left unanswered, and asked again on the pauses.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { Steps, StepsAsk } from '$lib/availability/steps';
import { askedTogether } from './asked-together';

const ask: StepsAsk = { cap: 12, last_watched: 5 };

describe('askedTogether', () => {
	it('answers no episode, saying nothing, when the backend could not answer', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const together = askedTogether(
				() => Promise.reject(new Error('sidecar gone')),
				() => []
			);
			await expect(together.send(ask)).resolves.toBeUndefined();
			expect(logged).not.toHaveBeenCalled();
		} finally {
			logged.mockRestore();
		}
	});

	it('answers no episode, and says why once, when asking throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const together = askedTogether(
				() => {
					throw new Error('unreadable');
				},
				() => []
			);
			await expect(together.send(ask)).resolves.toBeUndefined();
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('answers no episode, saying nothing, for an answer that names none', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			for (const answer of [
				null,
				'x',
				[null],
				[{}],
				[{ resume: null }],
				[{ resume: { episode: '6' } }]
			]) {
				const together = askedTogether(
					() => Promise.resolve(answer as unknown as Steps[]),
					() => []
				);
				await expect(together.send(ask)).resolves.toBeUndefined();
			}
			expect(logged).not.toHaveBeenCalled();
		} finally {
			logged.mockRestore();
		}
	});

	it('answers a number or no episode for any answer a response can carry, saying nothing', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await fc.assert(
				fc.asyncProperty(fc.jsonValue(), async (answer) => {
					const together = askedTogether(
						() => Promise.resolve(answer as unknown as Steps[]),
						() => []
					);
					const episode = await together.send(ask);
					expect(episode === undefined || typeof episode === 'number').toBe(true);
				})
			);
			expect(logged).not.toHaveBeenCalled();
		} finally {
			logged.mockRestore();
		}
	});

	it('answers no episode, and says why once, when reading an answer throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const unreadable = {
				get resume(): never {
					throw new Error('unreadable');
				}
			};
			const together = askedTogether(
				() => Promise.resolve([unreadable] as unknown as Steps[]),
				() => []
			);
			await expect(together.send(ask)).resolves.toBeUndefined();
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('answers every card a pause asked, and goes on pausing, when asking them throws', async () => {
		vi.useFakeTimers();
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			let throwing = false;
			let asked = 0;
			const answered: (number | undefined)[] = [];
			const steps = (): Promise<Steps[]> => {
				asked += 1;
				if (throwing) throw new Error('unreadable');
				return Promise.reject(new Error('sidecar gone'));
			};
			const card = () =>
				void together.send(ask).then((episode) => {
					answered.push(episode);
					together.settled(episode === undefined);
				});
			const together = askedTogether(steps, () => [card], new AbortController().signal);
			card();
			await vi.advanceTimersByTimeAsync(0);
			expect(answered).toEqual([undefined]);
			// At the pause, asking the card throws: it is answered as failed.
			throwing = true;
			await vi.advanceTimersByTimeAsync(5_000);
			expect(asked).toBe(2);
			expect(answered).toEqual([undefined, undefined]);
			expect(logged).toHaveBeenCalledTimes(1);
			// And asked again at the next.
			await vi.advanceTimersByTimeAsync(15_000);
			expect(asked).toBe(3);
		} finally {
			logged.mockRestore();
			vi.useRealTimers();
		}
	});
});
