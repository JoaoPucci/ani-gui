// A Continue click reads its history row again before it picks an
// episode, with Home's loading overlay up and every card disabled. The
// read has no limit of its own. After five seconds the click goes on
// with the number it has, as after a read that failed.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { settledRow, type SettledRowDeps } from './settled-row';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';

/** How long a click waits for one read of its row. */
const WAIT_MS = 5000;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

type Row = { ep_no: string; former_ep_no?: string } | null;

const PLAY = {
	match: kitsuRefAnswer({ id: 'k1', canonical_title: 'Show', episode_count: 24 }),
	title: 'Show',
	mode: 'sub' as const
};

const never = () => new Promise<never>(() => {});
/** Answers `value` once `ms` have passed. */
const after = <T>(ms: number, value: T) =>
	new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

/** The step for a card on `card`; `now` is what it settled on, once it
 *  has. */
function settle(deps: SettledRowDeps, card: number, unmeasured = false) {
	const seen: { now?: Awaited<ReturnType<typeof settledRow>> } = {};
	void settledRow(deps, 'h1', card, unmeasured, PLAY, () => true).then((now) => (seen.now = now));
	return seen;
}

describe('a Continue click whose row does not answer', () => {
	it('goes on after five seconds with the number the card shows', async () => {
		const seen = settle({ currentNumber: never }, 5);
		await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
		expect(seen.now).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);
		expect(seen.now).toEqual({ last: 5, former: null });
	});

	it('goes on with the number read before the warm when the read after it does not answer', async () => {
		let reads = 0;
		const warm = vi.fn(async () => {});
		const currentNumber = (): Promise<Row> =>
			reads++ === 0 ? Promise.resolve({ ep_no: '12.5' }) : never();
		const seen = settle({ currentNumber, warm }, 24.5, true);
		await vi.advanceTimersByTimeAsync(WAIT_MS);
		expect(warm).toHaveBeenCalledTimes(1);
		expect(seen.now).toEqual({ last: 12.5, former: null });
	});

	it('takes the row’s number when it answers in time, else the card’s, whenever it answers (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc
					.option(fc.integer({ min: 0, max: WAIT_MS * 3 }), { nil: null })
					.filter((ms) => ms !== WAIT_MS),
				fc.integer({ min: 1, max: 100 }),
				fc.integer({ min: 1, max: 100 }),
				async (ms, card, row) => {
					const read = (): Promise<Row> =>
						ms === null ? never() : after(ms, { ep_no: String(row), former_ep_no: String(card) });
					const seen = settle({ currentNumber: read }, card);
					await vi.advanceTimersByTimeAsync(WAIT_MS);
					const expected =
						ms !== null && ms < WAIT_MS
							? { last: row, former: card }
							: { last: card, former: null };
					expect(seen.now).toEqual(expected);
					// An answer that comes later changes nothing.
					await vi.advanceTimersByTimeAsync(WAIT_MS * 3);
					expect(seen.now).toEqual(expected);
				}
			),
			{ numRuns: 60 }
		);
	});
});
