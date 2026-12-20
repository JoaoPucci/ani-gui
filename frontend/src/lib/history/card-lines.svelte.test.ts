// Home's cards' lines, as the backend answers them: the cards draw the
// latest answer, and a click acts only on the answer for the rows as
// they are now, asking again for it after a failed one, and on none
// other than the line the card was drawn with. Which line a card stands
// for is the backend's rule (commands/card_line.rs, its own tests).

import { describe, expect, it, vi } from 'vitest';
import type { CardLine, CardLineRow } from '$lib/api';
import { CardLines } from './card-lines.svelte';
import { cardLines } from '../../test/link-rules-fake';

const CARD = 'listing:jojos-bizarre-adventure-2000-5182';
const PLAYED = 'listing:jojos-bizarre-adventure-2012-708';

const rows = (cardShow: string): CardLineRow[] => [
	{ id: PLAYED, guessed_from: CARD, show: '7158', guess: true, named: false },
	{ id: CARD, guessed_from: null, show: cardShow, guess: true, named: false }
];

/** An ask the test answers by hand, in any order. */
function gated() {
	const asks: { rows: CardLineRow[]; answer: (ok: boolean) => void }[] = [];
	const ask = vi.fn(
		(r: CardLineRow[]) =>
			new Promise<Record<string, CardLine>>((resolve, reject) => {
				asks.push({
					rows: r,
					answer: (ok) => (ok ? resolve(cardLines(r)) : reject(new Error('down')))
				});
			})
	);
	return { ask, asks };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('CardLines', () => {
	it('stands each card for its own row, with no correction, until the backend answers', async () => {
		const { ask, asks } = gated();
		const lines = new CardLines(ask);
		lines.update(rows('7158'));
		expect(lines.lineOf(PLAYED)).toBe(PLAYED);
		expect(lines.correctable(PLAYED)).toBe(false);
		asks[0].answer(true);
		await lines.settled();
		expect(lines.lineOf(PLAYED)).toBe(CARD);
		expect(lines.correctable(PLAYED)).toBe(true);
	});

	it('asks once for rows that did not change', async () => {
		const { ask, asks } = gated();
		const lines = new CardLines(ask);
		lines.update(rows('7158'));
		asks[0].answer(true);
		await lines.settled();
		lines.update(rows('7158'));
		expect(ask).toHaveBeenCalledTimes(1);
	});

	it('keeps drawing the last answer while one for changed rows is out, and asks for the rows as they are', async () => {
		const { ask, asks } = gated();
		const lines = new CardLines(ask);
		lines.update(rows('7158'));
		asks[0].answer(true);
		await lines.settled();
		// Another row's match lands: the cards keep their lines and pills
		// until the answer for the rows as they are now.
		lines.update(rows('4013'));
		expect(lines.lineOf(PLAYED)).toBe(CARD);
		expect(lines.correctable(PLAYED)).toBe(true);
		expect(asks[1].rows).toEqual(rows('4013'));
		asks[1].answer(true);
		await lines.settled();
		expect(lines.lineOf(PLAYED)).toBe(PLAYED);
		expect(lines.lineOf(CARD)).toBe(CARD);
	});

	it('asks once for rows that changed while an answer was out, with the latest rows', async () => {
		const { ask, asks } = gated();
		const lines = new CardLines(ask);
		lines.update(rows('7158'));
		lines.update(rows('4013'));
		expect(ask).toHaveBeenCalledTimes(1);
		asks[0].answer(true);
		await tick();
		expect(asks[1].rows).toEqual(rows('4013'));
		asks[1].answer(true);
		await lines.settled();
		expect(lines.lineOf(PLAYED)).toBe(PLAYED);
	});

	it('settles once no ask is out, and at once when none is', async () => {
		const { ask, asks } = gated();
		const lines = new CardLines(ask);
		await lines.settled();
		lines.update(rows('7158'));
		let settled = false;
		void lines.settled().then(() => (settled = true));
		await tick();
		expect(settled).toBe(false);
		asks[0].answer(true);
		await tick();
		expect(settled).toBe(true);
	});

	it('draws the last answer after a failed later one, while a click has no line to act on', async () => {
		// Codex review: acting on each row itself here put a correction on
		// another line than the one the drawn pill stands for.
		const { ask, asks } = gated();
		const lines = new CardLines(ask);
		lines.update(rows('7158'));
		asks[0].answer(true);
		await lines.settled();
		lines.update(rows('4013'));
		asks[1].answer(false);
		await lines.settled();
		expect(lines.lineOf(PLAYED)).toBe(CARD);
		expect(lines.clickLineOf(PLAYED)).toBeNull();
	});

	it('asks again for the rows as they are when a click waits after a failed answer', async () => {
		const { ask, asks } = gated();
		const lines = new CardLines(ask);
		lines.update(rows('7158'));
		asks[0].answer(false);
		await lines.settled();
		expect(lines.clickLineOf(PLAYED)).toBeNull();
		const settled = lines.settled();
		expect(ask).toHaveBeenCalledTimes(2);
		expect(asks[1].rows).toEqual(rows('7158'));
		asks[1].answer(true);
		await settled;
		expect(lines.clickLineOf(PLAYED)).toBe(CARD);
		// Answered: a later wait asks nothing.
		await lines.settled();
		expect(ask).toHaveBeenCalledTimes(2);
	});

	it('settles, and asks again later, when the rows go back to the answered ones after a failed answer', async () => {
		// §16 review: a send started with nothing to ask finished before it
		// was stored, and the stored promise was never cleared: every later
		// wait hung and no row change was asked again.
		const { ask, asks } = gated();
		const lines = new CardLines(ask);
		lines.update(rows('7158'));
		asks[0].answer(true);
		await lines.settled();
		lines.update(rows('4013'));
		asks[1].answer(false);
		await lines.settled();
		lines.update(rows('7158'));
		const settles = () =>
			Promise.race([lines.settled().then(() => true), tick().then(() => false)]);
		expect(await settles()).toBe(true);
		expect(lines.clickLineOf(PLAYED)).toBe(CARD);
		lines.update(rows('4013'));
		expect(ask).toHaveBeenCalledTimes(3);
		asks[2].answer(true);
		expect(await settles()).toBe(true);
		expect(lines.clickLineOf(PLAYED)).toBe(PLAYED);
	});

	it('acts on no line when the answer names another line than the one the card was drawn with', async () => {
		// §16 review: a click while an answer for changed rows was out
		// acted on whatever that answer named, not on the line clicked.
		const { ask, asks } = gated();
		const lines = new CardLines(ask);
		lines.update(rows('7158'));
		asks[0].answer(true);
		await lines.settled();
		expect(lines.clickLineOf(PLAYED, CARD)).toBe(CARD);
		expect(lines.clickLineOf(PLAYED, PLAYED)).toBeNull();
	});

	it('asks again once per wait while the answers keep failing', async () => {
		const { ask, asks } = gated();
		const lines = new CardLines(ask);
		lines.update(rows('7158'));
		asks[0].answer(false);
		await lines.settled();
		const settled = lines.settled();
		asks[1].answer(false);
		await settled;
		expect(ask).toHaveBeenCalledTimes(2);
		expect(lines.clickLineOf(PLAYED)).toBeNull();
	});

	it('acts on the line the answer for the rows as they are names, and on none before it', async () => {
		const { ask, asks } = gated();
		const lines = new CardLines(ask);
		lines.update(rows('7158'));
		expect(lines.clickLineOf(PLAYED)).toBeNull();
		asks[0].answer(true);
		await lines.settled();
		expect(lines.clickLineOf(PLAYED)).toBe(CARD);
	});

	it('stands each card for its own row after a failed first answer, and asks again when the rows change', async () => {
		const { ask, asks } = gated();
		const lines = new CardLines(ask);
		lines.update(rows('7158'));
		asks[0].answer(false);
		await lines.settled();
		expect(lines.lineOf(PLAYED)).toBe(PLAYED);
		expect(lines.correctable(PLAYED)).toBe(false);
		lines.update(rows('7159'));
		expect(ask).toHaveBeenCalledTimes(2);
	});
});

describe('CardLines, an answer not the shape expected', () => {
	it('reads as a failed answer: each card stands for its own row', async () => {
		const lines = new CardLines(async () => null as unknown as Record<string, CardLine>);
		lines.update(rows('7158'));
		await lines.settled();
		expect(lines.lineOf(PLAYED)).toBe(PLAYED);
		expect(lines.correctable(PLAYED)).toBe(false);
		expect(lines.clickLineOf(PLAYED)).toBeNull();
	});
});

describe('CardLines.clickLineSettled', () => {
	// A Continue click hands this promise to a click that may return
	// before reading it (another resume busy): it never rejects. A line
	// that cannot be read is none, as a failed answer gives, said once.
	it('is the line once the answer is in', async () => {
		const { ask, asks } = gated();
		const lines = new CardLines(ask);
		lines.update(rows('7158'));
		const line = lines.clickLineSettled(PLAYED);
		asks[0].answer(true);
		await expect(line).resolves.toBe(CARD);
	});

	it('is none, said once, when reading the line throws', async () => {
		const { ask } = gated();
		const lines = new CardLines(ask);
		vi.spyOn(lines, 'clickLineOf').mockImplementation(() => {
			throw new Error('the rows could not be read');
		});
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await expect(lines.clickLineSettled(PLAYED)).resolves.toBeNull();
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});
});
