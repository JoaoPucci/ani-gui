/**
 * Whether the player's Previous or Next, pressed by its key or its
 * button, goes on to act: it has somewhere open to go (`open`), or the
 * steps from the episode playing are not in (`unanswered`): they could
 * not be asked, when a press asks again, or their answer is out
 * ({@link stepsWaiting}), when a press waits for it. Such a press is
 * taken only when the button would take it, not while the button is
 * held back for another reason (`held`: the player switching episodes,
 * or, for Next, what has aired still being read). A step with somewhere open to go
 * is taken whatever `held` says, by its key, as it was before a failed
 * question could be asked again; the button is disabled meanwhile.
 */
export function stepTakesPress(open: boolean, unanswered: boolean, held: boolean): boolean {
	return open || (unanswered && !held);
}

/** Whether the answer to the player's question about the steps from the
 *  episode playing is out: the question is asked (`asked`), it has not
 *  failed for good (`unanswered`), and no answer to it is drawn yet
 *  (`drawn`). The buttons then name no episode and read dimmed, as a
 *  shut step does, and a press waits for the answer rather than going
 *  nowhere. */
export function stepsWaiting(asked: boolean, unanswered: boolean, drawn: boolean): boolean {
	return asked && !unanswered && !drawn;
}
