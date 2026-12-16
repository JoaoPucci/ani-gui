// A click that acts on where the steps go: at once when the answer is
// in, else once it lands, busy meanwhile, and only while the click
// still holds the page. When the answer cannot be had the click says
// so instead of doing nothing.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { actOnAnswer, answerForClick, NOT_ANSWERED } from './steps-click';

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
