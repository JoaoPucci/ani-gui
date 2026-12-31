/**
 * When the show page's Change opens the change-show picker: once the
 * page has what its Play reads before it names an episode (the audio it
 * plays in, the source's answer, what has aired of a show still airing),
 * and, when the row
 * Play goes on from is being read, first or again, or waits for the audio to be
 * known before it can be put right, or the source is asked again in
 * the audio settings a press waited for have turned, once that has
 * settled.
 * The picker then names the episode Play's rule gives from the page as
 * it is after the wait, so `open` reads it only then. Split from the
 * show page's component so the order is tested on its own.
 */

import { settleOnThrow } from '$lib/settle-on-throw';

export interface ChangeShowDeps {
	/** Whether the page has what Play reads before it names an episode. */
	playKnown: () => boolean;
	/** Whether the row Play goes on from is not right yet: its first
	 *  read or a read again out, or left until the audio is known, or
	 *  the source's answer it is read with is out. */
	refreshing: () => boolean;
	/** Waits, busy, for that; whether the press may go on: no
	 *  navigation away, no other action owning the page, and what Play
	 *  goes on from in by the bound ($lib/detail/row-wait). */
	rowSettled: () => Promise<boolean>;
	/** Opens the picker, reading the episode as the page has it now. */
	open: () => void;
}

/** Open the picker for a press of Change, or nothing when the page is
 *  not ready for it or the press no longer holds the page. The page
 *  holds no promise of the press, so a step that throws is logged and
 *  the press opens nothing; the wait lets go of its own busy look. */
export function openChangeShow(deps: ChangeShowDeps): Promise<void> {
	return settleOnThrow('change show: the picker could not be opened', () => opened(deps));
}

async function opened(deps: ChangeShowDeps): Promise<void> {
	// What Play reads can be out at the press: asked again in the audio
	// settings the press waited for have turned, while the row is read.
	if (deps.refreshing() && !(await deps.rowSettled())) return;
	if (!deps.playKnown()) return;
	deps.open();
}

/** What the picker's opening reads and acts through, once Change may
 *  open it. */
export interface PickerOpenDeps {
	/** The press holds the page; whether it still does. */
	click: () => () => boolean;
	/** Whether the page resumes a row. */
	resumes: () => boolean;
	/** Change's busy look while the picker asks for itself; ends it. */
	wait: () => () => void;
	/** Opens the picker naming `episode` (`null` for none); `undefined`
	 *  lets the picker ask where the card's line goes, `end` told once it
	 *  opens or is given up. */
	start: (episode: number | null | undefined, end?: () => void) => void;
	/** Asks for the episode Play would open, first when it is not in,
	 *  Change busy meanwhile, while the press still `holds` the page:
	 *  `named` gets it, or `null` when the backend cannot say. */
	ask: (holds: () => boolean, named: (episode: number | null) => void) => void;
}

/** The picker opened for Change: naming the episode Play opens when the
 *  page resumes a row (none when that could not be asked, as Play names
 *  none), else leaving the picker to ask where the card's line goes, as
 *  Play asks, Change busy until it opens. */
export function openPicker(deps: PickerOpenDeps): void {
	const holds = deps.click();
	if (!deps.resumes()) return void deps.start(undefined, deps.wait());
	deps.ask(holds, (episode) => deps.start(episode));
}
