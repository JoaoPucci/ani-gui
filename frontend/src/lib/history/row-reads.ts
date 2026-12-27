/**
 * The reads of Home's Continue rows made again on the page
 * ($lib/history/row-number, through Home's `readRowAgain`): which rows
 * have a read out (`reading`), and what to do once a row's last read
 * is in (`settled`).
 *
 * A row's reads can overlap — its match and its probe each set one off
 * — so they are counted: the first to end does not say the row is read
 * while another is still out. While any is out, a card neither asks
 * without the count nor is drawn without a number
 * ($lib/history/card-gate `read`), since a read can renumber the row or
 * move the position it was left at. Once the last ends, Home re-asks
 * where the card goes (`settled`) when a read moved the row, or when
 * the card did not ask as the first began, so a card that may ask only
 * now reads its episode's details too; a read that moved nothing of a
 * card already asking asks nothing again.
 */

import { SvelteMap } from 'svelte/reactivity';

/** What the reads of one row, out together, have seen. */
interface RowReading {
	/** Reads out. */
	out: number;
	/** Whether the card asked where it goes when the first began. */
	asked: boolean;
	/** Whether any of them moved the row or its position. */
	moved: boolean;
}

/** The rows' reads, `settled` told each time a row's last read ends,
 *  with whether its card is to be asked again. */
export function createRowReads(settled: (row: string, again: boolean) => void) {
	const reading = new SvelteMap<string, RowReading>();
	return {
		/** Whether a read of `row` is out. */
		reading: (row: string): boolean => reading.has(row),
		/** A read of `row`, made by `read`, which says whether it moved
		 *  the row; `asks`, whether the card asks where it goes, read
		 *  once the read is counted. A read that throws moved nothing. */
		async read(row: string, asks: () => boolean, read: () => Promise<boolean>): Promise<void> {
			const before = reading.get(row);
			if (before) reading.set(row, { ...before, out: before.out + 1 });
			else {
				// Asked once the read is counted: a card its row's read holds
				// back does not ask now, and is asked again after it.
				const first = { out: 1, asked: false, moved: false };
				reading.set(row, first);
				first.asked = asks();
			}
			let moved = false;
			try {
				moved = await read();
			} finally {
				const was = reading.get(row) ?? { out: 1, asked: false, moved: false };
				const left = { ...was, out: was.out - 1, moved: was.moved || moved };
				if (left.out > 0) reading.set(row, left);
				else {
					reading.delete(row);
					settled(row, left.moved || !left.asked);
				}
			}
		}
	};
}
