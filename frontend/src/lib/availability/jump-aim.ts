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

/** The aim a jump to episode `n` keeps once the strip turned to `page`
 *  for it: only while the show's answer is still out (`settled` false),
 *  since only that answer can move the episode's card. */
export function jumpAimOf(n: number, page: number, settled: boolean): JumpAim | null {
	return settled ? null : { episode: n, page };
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

/** What a page reads as its aim runs again. */
export interface AimReading {
	aim: JumpAim;
	/** The row's audio key the aim was made, or last waited, in. */
	aimKey: string | null;
	/** The row's audio key now. */
	key: string | null;
	/** Whether an answer for the audio is in, as the page last said:
	 *  read when the key has changed, for the audio left behind. */
	answered: boolean;
	/** The page of the episode's card, as the row on screen draws it. */
	tilePage: number;
	/** The page the strip is on, where the page says; else null. */
	onPage: number | null;
	/** Whether the row on screen holds an answer for its audio. */
	known: boolean;
	/** Whether the lookup is over: answered and read once more, or failed. */
	settled: boolean;
}

/**
 * What a jump's aim does as the page reads it again. It belongs to the
 * audio it was made in: picking the other one with an answer in ends
 * it; with none in, it waits on the new one. While the row holds no
 * answer it waits where it is, unless the lookup is over without one,
 * when it turns to where the drawn row puts the episode. Once the
 * lookup is over it ends.
 */
export function followAim(r: AimReading): {
	aim: JumpAim | null;
	aimKey: string | null;
	turnTo: number | null;
} {
	if (r.key !== r.aimKey && r.answered) return { aim: null, aimKey: r.key, turnTo: null };
	const next = reaim(r.aim, r.tilePage, r.onPage);
	return {
		aim: r.settled ? null : r.known ? next.aim : r.aim,
		aimKey: r.key,
		turnTo: r.known || r.settled ? next.turnTo : null
	};
}
