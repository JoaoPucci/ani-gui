// A click that acts on where the steps go: at once when the answer is
// in, else once it lands, busy meanwhile, and only while the click
// still holds the page. When the answer cannot be had the click says
// so instead of doing nothing.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { actOnAnswer, answerForClick, clickTarget, NOT_ANSWERED } from './steps-click';

/** A wait the case watches: how many began, and how many ended. */
function watched() {
	const log: string[] = [];
	const waiting = vi.fn(() => {
		log.push('begin');
		return () => log.push('end');
	});
	return { waiting, log };
}

describe('answerForClick', () => {
	it('is the answer at once when it is in, waiting for nothing', () => {
		const { waiting, log } = watched();
		const later = vi.fn(async () => 9);
		expect(answerForClick(6, later, () => true, waiting)).toBe(6);
		expect(later).not.toHaveBeenCalled();
		expect(log).toEqual([]);
	});

	it('waits, busy, for the answer, and is it once it lands', async () => {
		const { waiting, log } = watched();
		let land!: (v: number) => void;
		const answer = answerForClick<number>(
			undefined,
			() => new Promise((r) => (land = r)),
			() => true,
			waiting
		);
		expect(answer).toBeInstanceOf(Promise);
		expect(log).toEqual(['begin']);
		land(7);
		expect(await answer).toBe(7);
		expect(log).toEqual(['begin', 'end']);
	});

	it('says the answer could not be had when none lands, or the ask fails', async () => {
		const { waiting, log } = watched();
		expect(
			await answerForClick(
				undefined,
				async () => undefined,
				() => true,
				waiting
			)
		).toBe(NOT_ANSWERED);
		expect(
			await answerForClick(
				undefined,
				() => Promise.reject(new Error('down')),
				() => true,
				waiting
			)
		).toBe(NOT_ANSWERED);
		expect(log).toEqual(['begin', 'end', 'begin', 'end']);
	});

	it('is nothing once the click no longer holds the page, answered or not, and ends its wait', async () => {
		const { waiting, log } = watched();
		expect(
			await answerForClick(
				undefined,
				async () => 3,
				() => false,
				waiting
			)
		).toBeNull();
		expect(
			await answerForClick(
				undefined,
				async () => undefined,
				() => false,
				waiting
			)
		).toBeNull();
		expect(log).toEqual(['begin', 'end', 'begin', 'end']);
	});

	it('ends its wait before the click acts on what it gave', async () => {
		const { waiting, log } = watched();
		await actOnAnswer(
			answerForClick(
				undefined,
				async () => 4,
				() => true,
				waiting
			),
			() => log.push('act'),
			() => log.push('unanswered')
		);
		expect(log).toEqual(['begin', 'end', 'act']);
	});

	it('gives, for any answer, what lands while the click holds, and nothing after', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.option(fc.integer({ min: 0, max: 500 }), { nil: undefined }),
				fc.option(fc.integer({ min: 0, max: 500 }), { nil: undefined }),
				fc.boolean(),
				async (known, landed, holds) => {
					const got = await answerForClick(
						known,
						async () => landed,
						() => holds
					);
					if (known !== undefined) expect(got).toBe(known);
					else if (!holds) expect(got).toBeNull();
					else expect(got).toBe(landed ?? NOT_ANSWERED);
				}
			)
		);
	});
});

describe('actOnAnswer', () => {
	it('acts in the same turn on an answer that was in', () => {
		const act = vi.fn();
		const unanswered = vi.fn();
		expect(actOnAnswer(5, act, unanswered)).toBeUndefined();
		expect(act).toHaveBeenCalledWith(5);
		expect(unanswered).not.toHaveBeenCalled();
	});

	it('says so in the same turn when the answer could not be had', () => {
		const act = vi.fn();
		const unanswered = vi.fn();
		actOnAnswer(NOT_ANSWERED, act, unanswered);
		expect(unanswered).toHaveBeenCalledTimes(1);
		expect(act).not.toHaveBeenCalled();
	});

	it('acts once a waited answer lands, says so when it could not be had, and does nothing for a click that moved on', async () => {
		const act = vi.fn();
		const unanswered = vi.fn();
		await actOnAnswer(Promise.resolve(8), act, unanswered);
		await actOnAnswer(Promise.resolve(NOT_ANSWERED), act, unanswered);
		await actOnAnswer(Promise.resolve(null), act, unanswered);
		expect(act.mock.calls).toEqual([[8]]);
		expect(unanswered).toHaveBeenCalledTimes(1);
	});
});

describe('a click whose callbacks throw', () => {
	// Home's pill and the show page's Change start these with `void`, and
	// Play and Download from a click handler: nothing may escape. A click
	// whose action throws is said to be unanswered instead, and each
	// throw is logged once.
	const boom = () => {
		throw new Error('the page could not take it');
	};
	async function logs(run: () => unknown): Promise<unknown[][]> {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await run();
			return logged.mock.calls;
		} finally {
			logged.mockRestore();
		}
	}

	it('says it is unanswered when acting on an answer throws, in its turn or once it lands', async () => {
		for (const answer of [4, Promise.resolve(4)]) {
			const unanswered = vi.fn();
			const calls = await logs(async () => {
				await expect(
					Promise.resolve(actOnAnswer(answer, boom, unanswered))
				).resolves.toBeUndefined();
			});
			expect(unanswered).toHaveBeenCalledTimes(1);
			expect(calls).toHaveLength(1);
		}
	});

	it('says every throw on one line when saying it is unanswered throws too', async () => {
		const calls = await logs(() => actOnAnswer(4, boom, boom));
		expect(calls).toHaveLength(1);
		expect(calls[0]).toHaveLength(3);
	});

	it('settles, said once, when saying it is unanswered throws', async () => {
		for (const answer of [NOT_ANSWERED, Promise.resolve(NOT_ANSWERED)] as const) {
			const act = vi.fn();
			const calls = await logs(async () => {
				await expect(
					Promise.resolve(actOnAnswer<number>(answer, act, boom))
				).resolves.toBeUndefined();
			});
			expect(act).not.toHaveBeenCalled();
			expect(calls).toHaveLength(1);
		}
	});

	it('acts on nothing, said once, for an answer that rejects', async () => {
		const act = vi.fn();
		const unanswered = vi.fn();
		const calls = await logs(async () => {
			await expect(
				actOnAnswer<number>(Promise.reject(new Error('lost')), act, unanswered)
			).resolves.toBeUndefined();
		});
		expect(act).not.toHaveBeenCalled();
		expect(unanswered).not.toHaveBeenCalled();
		expect(calls).toHaveLength(1);
	});

	it('still answers, said once, when marking the click busy throws', async () => {
		let answer: unknown;
		const calls = await logs(async () => {
			answer = await answerForClick<number>(
				undefined,
				async () => 7,
				() => true,
				boom
			);
		});
		expect(answer).toBe(7);
		expect(calls).toHaveLength(1);
	});

	it('still answers, said once, when ending the busy look throws', async () => {
		let answer: unknown;
		const calls = await logs(async () => {
			answer = await answerForClick<number>(
				undefined,
				async () => 7,
				() => true,
				() => boom
			);
		});
		expect(answer).toBe(7);
		expect(calls).toHaveLength(1);
	});

	it('gives nothing, said once, when asking whether the click still holds the page throws', async () => {
		let answer: unknown = 'unset';
		const calls = await logs(async () => {
			answer = await answerForClick<number>(undefined, async () => 7, boom);
		});
		expect(answer).toBeNull();
		expect(calls).toHaveLength(1);
	});

	it('reads an ask that throws before it is sent as one that failed, said once', async () => {
		let answer: unknown;
		const calls = await logs(async () => {
			answer = await answerForClick<number>(undefined, boom, () => true);
		});
		expect(answer).toBe(NOT_ANSWERED);
		expect(calls).toHaveLength(1);
	});
});

describe('clickTarget', () => {
	// The show page works out what Play, Download and Change act on from
	// the page (the steps book handed its asks) before answerForClick's
	// own guards: a throw there is the click going unanswered.
	it('is what the page worked out', async () => {
		expect(clickTarget(() => 4)).toBe(4);
		await expect(clickTarget(() => Promise.resolve(5))).resolves.toBe(5);
	});

	it('is unanswered, said once, when working it out throws', () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			expect(
				clickTarget<number>(() => {
					throw new Error('the page could not take it');
				})
			).toBe(NOT_ANSWERED);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});
});
