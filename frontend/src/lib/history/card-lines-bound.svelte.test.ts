// A click on a Continue card waits for the card's line (CardLines
// `settled`): the resume click with its loading overlay up and every
// card disabled, the pill before its picker. An answer that never
// came held both for good, and every later click behind them. The wait
// is bounded by Home's history wait (HISTORY_WAIT_MS, how long the rows
// wait for the history read): past it the ask counts as failed, its
// request is cancelled, and a click goes on with no line, as after a
// failed ask.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { CardLine, CardLineRow } from '$lib/api';
import { HISTORY_WAIT_MS } from '$lib/home/rows';
import { CardLines } from './card-lines.svelte';
import { cardLines } from '../../test/link-rules-fake';

const ROW: CardLineRow = { id: 'row-1', guessed_from: null, show: 's1', guess: true, named: false };
const OTHER: CardLineRow = { ...ROW, id: 'row-2' };

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

/** An ask that never answers, noting the signal it was handed. */
function hung() {
	const signals: (AbortSignal | undefined)[] = [];
	const ask = vi.fn((_rows: CardLineRow[], signal?: AbortSignal) => {
		signals.push(signal);
		return new Promise<Record<string, CardLine>>(() => {});
	});
	return { ask, signals };
}

describe('a card line that never answers', () => {
	it('lets a click go on with no line once Home’s history wait has passed', async () => {
		const { ask } = hung();
		const lines = new CardLines(ask);
		lines.update([ROW]);
		let settled = false;
		void lines.settled().then(() => (settled = true));
		await vi.advanceTimersByTimeAsync(HISTORY_WAIT_MS - 1);
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(settled).toBe(true);
		expect(lines.clickLineOf(ROW.id)).toBeNull();
	});

	it('cancels the request it gave up on', async () => {
		const { ask, signals } = hung();
		const lines = new CardLines(ask);
		lines.update([ROW]);
		expect(signals[0]?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(HISTORY_WAIT_MS);
		expect(signals[0]?.aborted).toBe(true);
	});

	it('asks again on the next click, and acts on an answer that comes', async () => {
		let answer = false;
		const ask = vi.fn((rows: CardLineRow[]) =>
			answer ? Promise.resolve(cardLines(rows)) : new Promise<Record<string, CardLine>>(() => {})
		);
		const lines = new CardLines(ask);
		lines.update([ROW]);
		await vi.advanceTimersByTimeAsync(HISTORY_WAIT_MS);
		answer = true;
		await lines.settled();
		expect(ask).toHaveBeenCalledTimes(2);
		expect(lines.clickLineOf(ROW.id)).toBe(ROW.id);
	});

	it('draws nothing from an answer that lands after it gave up', async () => {
		let late!: (l: Record<string, CardLine>) => void;
		const ask = vi
			.fn<(rows: CardLineRow[], signal?: AbortSignal) => Promise<Record<string, CardLine>>>()
			.mockImplementationOnce(() => new Promise((r) => (late = r)))
			.mockImplementation((rows) => Promise.resolve(cardLines(rows)));
		const lines = new CardLines(ask);
		lines.update([ROW]);
		await vi.advanceTimersByTimeAsync(HISTORY_WAIT_MS);
		lines.update([OTHER]);
		await lines.settled();
		late({ [ROW.id]: { line: 'stale', correctable: true } });
		await vi.advanceTimersByTimeAsync(0);
		expect(lines.lineOf(ROW.id)).toBe(ROW.id);
		expect(lines.clickLineOf(OTHER.id)).toBe(OTHER.id);
	});

	it('settles a click, logged once, when the ask throws as it starts', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the ask threw');
		const lines = new CardLines(() => {
			throw thrown;
		});
		lines.update([ROW]);
		await expect(lines.settled()).resolves.toBeUndefined();
		expect(lines.clickLineOf(ROW.id)).toBeNull();
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
	});

	it('never holds a click past the wait, however the asks answer (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.constantFrom<'answer' | 'fail' | 'hang'>('answer', 'fail', 'hang'), {
					minLength: 1,
					maxLength: 4
				}),
				async (answers) => {
					let n = 0;
					const ask = (rows: CardLineRow[]) => {
						const how = answers[Math.min(n++, answers.length - 1)];
						if (how === 'answer') return Promise.resolve(cardLines(rows));
						if (how === 'fail') return Promise.reject(new Error('down'));
						return new Promise<Record<string, CardLine>>(() => {});
					};
					const lines = new CardLines(ask);
					lines.update([ROW]);
					let settled = false;
					void lines.settled().then(() => (settled = true));
					await vi.advanceTimersByTimeAsync(HISTORY_WAIT_MS);
					expect(settled).toBe(true);
				}
			),
			{ numRuns: 40 }
		);
	});
});
