/**
 * What a guessed Continue card's "Not what you watched?" pill waits
 * for before its picker opens: the card's lines, and where its Continue
 * goes. That is asked only once the card's check has landed
 * ($lib/history/checked-rows.svelte), and is in the book once the page
 * has handed it the asks it reads now, a turn later.
 *
 * The wait is bounded as the card's check is: a row whose check has no
 * bound running yet has one started at the press (one already running,
 * as a card's is from when it began to wait, is kept), which the
 * check's own replaces once it starts. Past the bound the row is given
 * up, the card saying it could not check and the picker opening on
 * what it has, naming no episode.
 */

import type { Steps } from '$lib/availability/steps';
import type { CheckedRows } from './checked-rows.svelte';

export interface PillReadDeps {
	/** Settles once the card's lines are read. */
	linesSettled: () => Promise<unknown>;
	/** The rows whose check has landed, and the bounds on those out. */
	rows: Pick<CheckedRows, 'pressed' | 'when'>;
	/** Settles once the page has handed its asks over (Svelte's `tick`). */
	tick: () => Promise<void>;
	/** Where the card `row`'s Continue goes, once its question is in. */
	steps: (row: string) => Promise<Steps | undefined>;
}

/** The episode where `row`'s Continue goes once the card's lines are
 *  read and its check has landed, or undefined when its question could
 *  not be answered or its check was given up. */
export async function pillRead(row: string, deps: PillReadDeps): Promise<number | undefined> {
	deps.rows.pressed(row);
	const [, steps] = await Promise.all([
		deps.linesSettled(),
		deps.rows
			.when(row)
			.then(deps.tick)
			.then(() => deps.steps(row))
	]);
	return steps?.resume.episode;
}
