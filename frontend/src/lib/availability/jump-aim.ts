/**
 * A jump to an episode turns the episode strip to the page of the card
 * that stands for it ($lib/availability/episode-joins `tileOf`). The
 * show's answer may land after the jump and put that card on another
 * page (a joined file's first episode): the jump's aim follows it
 * there, as long as the strip is still where the jump left it. A
 * viewer who paged on, or a strip that moved with playback, keeps
 * where they are, and the aim is dropped.
 */

/** A jump's aim: the episode jumped to, and the page the strip turned
 *  to for it. */
export interface JumpAim {
	episode: number;
	page: number;
}

/** What `aim` does once the episode's card is on `tilePage`, with the
 *  strip on `onPage` (null where the page does not say): the aim it
 *  becomes, and the page to turn to, if any. */
export function reaim(
	aim: JumpAim | null,
	tilePage: number,
	onPage: number | null
): { aim: JumpAim | null; turnTo: number | null } {
	if (aim === null || tilePage === aim.page) return { aim, turnTo: null };
	if (onPage !== null && onPage !== aim.page) return { aim: null, turnTo: null };
	return { aim: { episode: aim.episode, page: tilePage }, turnTo: tilePage };
}
