/**
 * How the top bar's row gives way when the window is small.
 *
 * The row holds the trail (Home · the show · the episode), the search
 * pill, then an update badge, the download dock and a signed-in
 * account's chip when there are any, then the window's buttons. The
 * show's title in the trail is owed a minimum of the row, and the rest
 * of the row gives way to it in a set order, one step at a time: the
 * gaps between the items narrow, the search's key hint goes, the
 * account's chip shows its picture without the name, and last the
 * trail moves to a row of its own under the rest. Each step is a word
 * written on the bar (`data-fold`) that the stylesheets draw, and the
 * row is read again after each one: the first count of steps at which
 * the title has its minimum is the one kept.
 *
 * The decisions are here, pure, with the reading handed in;
 * `./fold-action` is the adapter that writes the steps on the bar,
 * `./row-reading` reads the row off the page, and `./row-changes` says
 * which of the bar's changes the adapter hears.
 */

/** The least of the row the show's title keeps, in rem: about twelve
 *  letters, enough to tell one show from another. The title is owed it
 *  whatever its length, so the row is the same before the title lands
 *  and after (`owed`); a label that is not a show's title is owed all
 *  of itself. */
export const TITLE_MIN_REM = 6;

/** The steps, in the order the row takes them. */
export const FOLD_ORDER = ['gap', 'hint', 'chip', 'tworows'] as const;

export type FoldStep = (typeof FOLD_ORDER)[number];

/** One reading of the row, in CSS pixels. */
export interface RowReading {
	/** The room the trail's label that gives way has: what it shows,
	 *  and the room its row leaves unused beside the trail, which the
	 *  label would take if it held more. */
	titleRoom: number;
	/** That label's whole width. 0 with no trail. */
	titleWhole: number;
	/** The label is a show's title, or the word that stands in for the
	 *  title while the show is read. */
	titleSlot: boolean;
	/** A label other than the one that gives way is cut. */
	othersCut: boolean;
	/** An item runs past the bar's end, or has wrapped under its row. */
	overflow: boolean;
}

/** Half a pixel: the layout rounds, and a whole label reads as that
 *  much short of its own width at some scales. */
const SLACK = 0.5;

/**
 * What the label that gives way is owed: a show's title `minPx`, any
 * other label its whole width.
 *
 * A show's title is owed `minPx` whatever it says yet. While the show
 * is read, its place in the trail holds a short word ("Anime"), and the
 * title that replaces it is longer: owed only the word's width, the row
 * would settle short for the title and take another step the moment the
 * show's read landed, moving the search pill, or the whole page by a
 * row, under the reader's eyes. Owed its room from the start, the row
 * is settled once for the page, whatever its title turns out to be.
 *
 * Any other label is a fixed word of the app's (a page's own name, or
 * the search the page was opened from), which is no title to trim: owed the title's minimum, Settings read "Configura…"
 * in Portuguese and Spanish while the row still had steps to take. It
 * is owed all of itself, and the row gives way until it has it.
 */
export function owed(reading: RowReading, minPx: number): number {
	return reading.titleSlot ? minPx : reading.titleWhole;
}

/** The row keeps its promise: the label that gives way has what it is
 *  owed, no other label is cut and nothing is pushed out. */
export function rowFits(reading: RowReading, minPx: number): boolean {
	return (
		!reading.othersCut && !reading.overflow && reading.titleRoom + SLACK >= owed(reading, minPx)
	);
}

/** The room the label that gives way has: what it shows, and what its
 *  row leaves unused beside the trail. A trail that overran its row
 *  has nothing left over. */
export function titleRoom({ shown, unused }: { shown: number; unused: number }): number {
	return shown + Math.max(0, unused);
}

/** Where a settle stopped. */
export interface Settled {
	/** How many steps of the order are taken (0: none). */
	applied: number;
	/** The reading there. */
	reading: RowReading;
	/** Whether the row keeps its promise there. When no count does,
	 *  every step stays taken: the row is as narrow as the order can
	 *  make it. */
	fits: boolean;
}

/**
 * Takes the steps one at a time from none, reading the row after each,
 * and stops at the first count at which the row fits. `read(n)` takes
 * the first `n` steps and reads the row. It takes no more than `limit`
 * steps: a bar without a trail has no trail to give a row of its own.
 */
export function settle(
	read: (applied: number) => RowReading,
	minPx: number,
	limit: number = FOLD_ORDER.length
): Settled {
	let last: RowReading | null = null;
	for (let n = 0; n <= limit; n += 1) {
		last = read(n);
		if (rowFits(last, minPx)) return { applied: n, reading: last, fits: true };
	}
	return { applied: limit, reading: last as RowReading, fits: false };
}

/**
 * How many steps the bar keeps after a settle that found `found`, with
 * `taken` taken until then. Where the row may have room for good (the
 * window changed width, or another page's trail came), it keeps what it
 * found. Anywhere else it may take more steps but gives none back: a
 * download's speed goes between two episodes of a batch and comes back
 * a moment later, the update badge or the account's chip can come and
 * go while a show plays, and the player names the next episode in
 * place. Giving a step back there moved the page under the reader by a
 * whole row, and then back.
 */
export function kept(found: number, taken: number, mayUnfold: boolean): number {
	return mayUnfold ? found : Math.max(found, taken);
}

/** The `data-fold` value with the first `applied` steps taken. */
export function foldAttr(applied: number): string {
	return FOLD_ORDER.slice(0, Math.max(0, applied)).join(' ');
}

/** Whether `step` is one of the words of a `data-fold` value. */
export function stepApplied(fold: string | undefined, step: FoldStep): boolean {
	return (fold ?? '').split(' ').includes(step);
}

/** How many rows the bar draws with the first `applied` steps taken. */
export function rowsFor(applied: number): 1 | 2 {
	return stepApplied(foldAttr(applied), 'tworows') ? 2 : 1;
}

/** A box's top and bottom, in CSS pixels. */
export interface Span {
	top: number;
	bottom: number;
}

/** Whether an item of the bar has wrapped under the row `row` is on:
 *  its middle is off that row. An item stretched past the row, or
 *  pulled up into it (the window's buttons reach the window's top
 *  edge), still has its middle on it. */
export function wrappedUnder(item: Span, row: Span): boolean {
	if (item.bottom - item.top <= 0) return false;
	const off = Math.abs((item.top + item.bottom) / 2 - (row.top + row.bottom) / 2);
	return off > (row.bottom - row.top) / 2;
}
