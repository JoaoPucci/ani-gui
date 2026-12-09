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
 * `./fold-action` is the adapter that writes the steps on the bar and
 * reads the row off the page.
 */

/** The least of the row the show's title keeps, in rem: about twelve
 *  letters, enough to tell one show from another. Where a title is
 *  shorter, it keeps all of itself. */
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

/** What the label that gives way is owed. Until the fold arrives,
 *  its whole width, which the row never promised. */
export function owed(reading: RowReading, minPx: number): number {
	void minPx;
	return reading.titleWhole;
}

/** The row keeps its promise. Until the fold arrives, it promises
 *  nothing, so every row fits. */
export function rowFits(reading: RowReading, minPx: number): boolean {
	void reading;
	void minPx;
	return true;
}

/** The room the label that gives way has: until the fold arrives, what
 *  it shows. */
export function titleRoom({ shown, unused }: { shown: number; unused: number }): number {
	void unused;
	return shown;
}

/** Where a settle stopped. */
export interface Settled {
	/** How many steps of the order are taken (0: none). */
	applied: number;
	/** The reading there. */
	reading: RowReading;
	/** Whether the row keeps its promise there. */
	fits: boolean;
}

/** Until the fold arrives, the row takes no step. */
export function settle(
	read: (applied: number) => RowReading,
	minPx: number,
	limit: number = FOLD_ORDER.length
): Settled {
	void minPx;
	void limit;
	return { applied: 0, reading: read(0), fits: true };
}

/** How many steps the bar keeps after a settle. Not decided yet: what
 *  the settle found. */
export function kept(found: number, taken: number, mayUnfold: boolean): number {
	void taken;
	void mayUnfold;
	return found;
}

/** The `data-fold` value with the first `applied` steps taken: until the
 *  fold arrives, none. */
export function foldAttr(applied: number): string {
	void applied;
	return '';
}

/** Whether `step` is one of the words of a `data-fold` value. */
export function stepApplied(fold: string | undefined, step: FoldStep): boolean {
	void fold;
	void step;
	return false;
}

/** How many rows the bar draws: until the fold arrives, one. */
export function rowsFor(applied: number): 1 | 2 {
	void applied;
	return 1;
}

/** A box's top and bottom, in CSS pixels. */
export interface Span {
	top: number;
	bottom: number;
}

/** Whether an item of the bar has wrapped under its row: until the fold
 *  arrives, nothing reads it. */
export function wrappedUnder(item: Span, row: Span): boolean {
	void item;
	void row;
	return false;
}
