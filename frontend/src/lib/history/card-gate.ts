/**
 * Whether a Continue card asks where it goes now, waits for its show's
 * check, or is drawn without a number.
 *
 * A card names the episode its click plays, as the backend answers it
 * from the row's history and a cap: the source's episode count, else
 * the show's as Kitsu has it, stopped at the aired count
 * ($lib/detail/episode-caps `resumeCap`). Only the show's availability
 * check knows the source's count, and the answer can turn on it: a
 * show Kitsu counts 12 episodes of and the source 10, watched to 10,
 * goes on to 11 by the first and replays 10 by the second. So a card
 * whose answer can turn on that count asks nothing until the count is
 * known, and never names an episode it would then change.
 *
 * Some answers cannot turn on it (`independentOfSource`): a row whose
 * episode does not read as one starts at episode 1, and an episode left
 * part-way is played again. With the video sources switch off those ask
 * at once, and without the count (`asks-uncounted`), so that a check
 * landing later asks nothing new and leaves the card as it is — once
 * the row's own read on the page is in (`read`), since that read can
 * renumber the row or move the position it was left at. A row watched
 * to the aired count is not one of them: its card reads the episodes
 * past its own, which can raise what has aired. With the switch on the check also
 * says whether the episode can be played now and which episodes the
 * file it plays holds ($lib/history/continue-held), drawn on the card,
 * so every card waits for it.
 *
 * A card whose check will not be waited for (`givenUp`: it failed,
 * settled nothing, ran past its bound, or the site was found down
 * while it waited, $lib/history/site-wait.svelte) cannot know where it
 * goes: it is drawn with the art it already shows, else its show's
 * poster, and "Next episode", no number (`unsure`), once its row's own
 * read is in. Its click works the episode out then, as any click does.
 *
 * A card keeps the gate it was first drawn by on the page (`latched`,
 * $lib/history/site-wait.svelte `pin`): one that named an episode never
 * goes back to waiting, and one drawn without a number stays so,
 * whatever lands after. One exception: a card asked without the count
 * whose row was read again so that the count can move it now asks with
 * the count if its check has landed, and otherwise names no number for
 * the rest of the page.
 */

/** What a matched card does about where it goes: asks with the count
 *  its check found (`asks`), asks without one (`asks-uncounted`), waits
 *  for its check (`waits`), or names no episode (`unsure`). */
export type CardGate = 'asks' | 'asks-uncounted' | 'waits' | 'unsure';

/** What is known of a matched row that decides its gate. */
export interface GateFacts {
	/** The video sources switch is on. */
	sourcesOn: boolean;
	/** Its answer cannot turn on the source's count ({@link independentOfSource}). */
	independent: boolean;
	/** Its show waits for its first airing answer
	 *  ($lib/history/continue-airing.svelte `held`). */
	held: boolean;
	/** Its check landed with an answer. */
	landed: boolean;
	/** Its check will not be waited for. */
	givenUp: boolean;
	/** The gate it was first drawn by on this page, if kept. */
	latched?: CardGate;
	/** Its row's own reads on this page are in: none can move its
	 *  episode or the position it was left at any more. */
	read: boolean;
}

/** The gate for a row with the facts `f`. */
export function cardGate(f: GateFacts): CardGate {
	// Asked without the count, its row read again so that the count can
	// move it now: asked without it, the card would name an episode its
	// click does not play. It asks with the count if its check landed,
	// else names no number once its row's reads are in (kept so for the
	// page, $lib/history/site-wait.svelte `pin`), waiting until then.
	if (f.latched === 'asks-uncounted' && (f.sourcesOn || !f.independent)) {
		if (f.landed) return 'asks';
		return f.read ? 'unsure' : 'waits';
	}
	if (f.latched !== undefined) return f.latched;
	if (f.held) return 'waits';
	if (!f.sourcesOn && f.independent && f.read) return 'asks-uncounted';
	if (f.landed) return 'asks';
	return f.givenUp && f.read ? 'unsure' : 'waits';
}

/** Whether `gate` asks where the card goes. */
export function gateAsks(gate: CardGate): boolean {
	return gate === 'asks' || gate === 'asks-uncounted';
}

/** Whether the episode Continue plays for a row cannot turn on the
 *  source's episode count: `last`, the row's episode (null when it
 *  reads as none), left part-way or not. The backend's rule
 *  (offer/resume.rs `resume`): no episode → 1; part-way → `last`; else
 *  the next episode unless it passes the cap, then `last`. */
export function independentOfSource(last: number | null, partWay: boolean): boolean {
	return last === null || partWay;
}
