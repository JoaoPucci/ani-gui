import { describe, expect, it } from 'vitest';
import type { Steps } from '$lib/availability/steps';
import { CheckedRows } from './checked-rows.svelte';
import { pillRead, type PillReadDeps } from './pill-read';

/** The rows, their bounds run by hand: `fire()` runs every bound still
 *  out, as their time passing would. */
function rowsBoundByHand() {
	const bounds: (() => void)[] = [];
	const rows = new CheckedRows((fn) => {
		bounds.push(fn);
	});
	const fire = () => {
		for (const fn of bounds.splice(0)) fn();
	};
	return { rows, bounds, fire };
}

function steps(episode: number): Steps {
	return { resume: { episode } } as unknown as Steps;
}

function deps(rows: CheckedRows, answer: Steps | undefined): PillReadDeps {
	return {
		linesSettled: () => Promise.resolve(),
		rows,
		tick: () => Promise.resolve(),
		steps: () => Promise.resolve(answer)
	};
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("a guessed card's pill", () => {
	it('opens at the episode its question answers, once its check lands', async () => {
		const { rows } = rowsBoundByHand();
		rows.start('row');
		let read: number | undefined | 'out' = 'out';
		void pillRead('row', deps(rows, steps(10))).then((ep) => (read = ep));
		await settle();
		expect(read).toBe('out');
		rows.mark('row');
		await settle();
		expect(read).toBe(10);
	});

	it('gives up with its card past the bound of a check that was sent', async () => {
		const { rows, fire } = rowsBoundByHand();
		rows.start('row');
		const read = pillRead('row', deps(rows, undefined));
		fire();
		expect(await read).toBeUndefined();
		expect(rows.givenUp('row')).toBe(true);
	});

	it('gives up with its card past the bound, though its check was never sent', async () => {
		// A row the load has not probed yet (queued behind other rows'
		// probes, or never probed): the pill's wait is bounded from the
		// press as the card's check is from when it begins to wait, and
		// gives up the same way, the card saying it could not check.
		const { rows, bounds, fire } = rowsBoundByHand();
		let read: number | undefined | 'out' = 'out';
		void pillRead('row', deps(rows, undefined)).then((ep) => (read = ep));
		await settle();
		expect(bounds).toHaveLength(1);
		fire();
		await settle();
		expect(read).toBeUndefined();
		expect(rows.givenUp('row')).toBe(true);
	});

	it('leaves a check sent after the press its own whole bound', async () => {
		// The press bounds the wait for a check not sent yet; once it is
		// sent, the card's check is bounded from then, as any card's is, so
		// the card does not say it could not check while its check is
		// still within its time.
		const { rows, bounds } = rowsBoundByHand();
		void pillRead('row', deps(rows, undefined));
		await settle();
		expect(bounds).toHaveLength(1);
		rows.start('row');
		expect(bounds).toHaveLength(2);
		// The press's bound passing gives nothing up: it was replaced.
		bounds[0]();
		expect(rows.givenUp('row')).toBe(false);
		bounds[1]();
		expect(rows.givenUp('row')).toBe(true);
	});

	it('keeps the bound of a check already sent, starting none of its own', async () => {
		const { rows, bounds } = rowsBoundByHand();
		rows.start('row');
		void pillRead('row', deps(rows, undefined));
		await settle();
		expect(bounds).toHaveLength(1);
	});

	it('waits on nothing for a row whose check has landed', async () => {
		const { rows, bounds } = rowsBoundByHand();
		rows.mark('row');
		expect(await pillRead('row', deps(rows, steps(4)))).toBe(4);
		expect(bounds).toHaveLength(0);
	});
});
