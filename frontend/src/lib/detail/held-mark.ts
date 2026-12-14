/**
 * The held mark on a show page's Play button: whether the episode Play
 * names cannot be played right now, drawn on the button as its tile
 * draws it.
 *
 * The page asks where Play goes again whenever the audio's row is read
 * anew, and while the row for the audio now asked is out the label it
 * shows is the one it had. The mark stays with those words: it is kept
 * for the show it was worked out for, and read again once the row is
 * in. A show the page turns to starts from nothing kept, so no mark
 * crosses from one show to the next. The page is the adapter: it hands
 * in the show, whether the row is in, and how to work the mark out, and
 * keeps what comes back for the next read.
 */

/** A mark worked out for a show. */
export interface KeptMark {
	readonly show: string;
	readonly held: boolean;
}

/** The mark to draw, and the mark to keep for the next read. */
export interface HeldMark {
	readonly held: boolean;
	readonly kept: KeptMark | null;
}

/**
 * The mark for `show` (null before the page knows it): the one `kept`
 * for that show while its audio's row is not in (`rowIn` false), else
 * `heldNow()`, which is then kept for it.
 */
export function heldMark(
	kept: KeptMark | null,
	show: string | null,
	rowIn: boolean,
	heldNow: () => boolean
): HeldMark {
	if (!rowIn && show !== null && kept?.show === show) return { held: kept.held, kept };
	const held = heldNow();
	return { held, kept: show === null ? null : { show, held } };
}
