/**
 * The top bar's row, read off the page as it is laid out now, for
 * `./fold` to decide on.
 */
import type { RowReading } from './fold';

/** Reads the row as it is laid out now: until the fold arrives, an
 *  empty reading. */
export function readRow(bar: HTMLElement): RowReading {
	void bar;
	return { titleRoom: 0, titleWhole: 0, titleSlot: false, othersCut: false, overflow: false };
}
