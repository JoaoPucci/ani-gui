/**
 * What a guessed Continue card's "Not what you watched?" pill waits
 * for before its picker opens: the card's lines, and where its Continue
 * goes. That is asked only once the card's check has landed
 * ($lib/history/checked-rows.svelte), and is in the book once the page
 * has handed it the asks it reads now, a turn later.
 */

import type { Steps } from '$lib/availability/steps';
import type { CheckedRows } from './checked-rows.svelte';

export interface PillReadDeps {
	/** Settles once the card's lines are read. */
	linesSettled: () => Promise<unknown>;
	/** The rows whose check has landed. */
	rows: Pick<CheckedRows, 'when'>;
	/** Settles once the page has handed its asks over (Svelte's `tick`). */
	tick: () => Promise<void>;
	/** Where the card `row`'s Continue goes, once its question is in. */
	steps: (row: string) => Promise<Steps | undefined>;
}

/** The episode where `row`'s Continue goes once the card's lines are
 *  read and its check has landed, or undefined when its question could
 *  not be answered. */
export async function pillRead(row: string, deps: PillReadDeps): Promise<number | undefined> {
	const [, steps] = await Promise.all([
		deps.linesSettled(),
		deps.rows
			.when(row)
			.then(deps.tick)
			.then(() => deps.steps(row))
	]);
	return steps?.resume.episode;
}
