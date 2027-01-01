/**
 * The show page's Play, once pressed and past the settings it may wait
 * for ($lib/play/settings-press): the order of its checks, the episode
 * it asks for, and what it does with the answer. Split from the
 * component so the order is tested on its own; the page hands in what
 * it reads and what it acts through.
 */

/** What Play reads and acts through. */
export interface PlayPressDeps<S extends { resume: { episode: number } }> {
	/** Whether Play has nothing to act on: nothing of the show has aired,
	 *  or what has aired is still being read. */
	held: () => boolean;
	/** Whether the row Play goes on from is being read, first or again. */
	refreshing: () => boolean;
	/** Waits for that, busy; whether the press may go on: it still
	 *  holds the page, no other action owns it, and what Play goes on
	 *  from is in by the bound ($lib/detail/row-wait). */
	rowSettled: () => Promise<boolean>;
	/** Whether the page has what Play reads before it names an episode. */
	known: () => boolean;
	/** Whether the source has no such show in the audio played: the
	 *  notice has replaced Play. */
	unlisted: () => boolean;
	/** Asks for the episode Play opens, first when it is not in, and acts
	 *  on it with `from` while the click still holds the page; says so
	 *  when it could not be asked. */
	ask: (from: (episode: number) => void) => void | Promise<void>;
	/** Whether the episode is one the sources do not offer now: a hole
	 *  Play names, checked again as its tile does. */
	beyond: (episode: number) => boolean;
	/** Checks the episode again, and plays it if it is back. */
	recheck: (episode: number) => void;
	/** The steps answered for the page, if in. */
	steps: () => S | undefined;
	/** Where in the file of Continue's episode to open, for a place kept
	 *  inside a file that holds several ($lib/play/opened-inside). */
	openedInside: (steps: S) => number | null;
	/** Plays the episode, from the place given. */
	start: (episode: number, place?: number) => void;
}

/** Play pressed: nothing while it has nothing to act on, nor when the
 *  row being read, first or again, is not in by the wait's bound or the
 *  press no longer holds the page; once it has settled,
 *  nothing either when the settings the press waited for have turned
 *  the audio to one the source does not list, or the page lacks what
 *  Play reads; else the episode is asked for and played
 *  ({@link playFrom}). */
export async function pressPlay<S extends { resume: { episode: number } }>(
	deps: PlayPressDeps<S>
): Promise<void> {
	if (deps.held()) return;
	if (deps.refreshing() && !(await deps.rowSettled())) return;
	if (deps.held() || !deps.known() || deps.unlisted()) return;
	await deps.ask((episode) => playFrom(episode, deps));
}

/** Play's click once it knows the episode it opens: a hole is checked
 *  again, as its tile does; else the episode plays, from where the
 *  episode begins inside a file that holds several when it is the one
 *  Continue's answer names. */
export function playFrom<S extends { resume: { episode: number } }>(
	episode: number,
	deps: PlayPressDeps<S>
): void {
	if (deps.held()) return;
	if (deps.beyond(episode)) return void deps.recheck(episode);
	const steps = deps.steps();
	const place = steps?.resume.episode === episode ? deps.openedInside(steps) : null;
	deps.start(episode, place ?? undefined);
}

/** Whether the episode Play's label names cannot be played right now,
 *  drawn on the button as its tile draws it: with the video sources on,
 *  a show already aired, and an episode named that the sources do not
 *  offer now (`beyond`). A label that names no episode marks none. */
export function playHeldOf(
	sourcesOn: boolean,
	unaired: boolean,
	named: number | null,
	beyond: (episode: number) => boolean
): boolean {
	return sourcesOn && !unaired && named !== null && beyond(named);
}
