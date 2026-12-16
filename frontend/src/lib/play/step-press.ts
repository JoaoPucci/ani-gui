/**
 * Whether the player's Previous or Next, pressed by its key or its
 * button, goes on to act: it has somewhere open to go (`open`), or the
 * steps from the episode playing could not be asked (`unanswered`),
 * when a press asks again. A press that asks again is taken only when
 * the button would take it, not while the button is held back for
 * another reason (`held`: the player switching episodes, or, for Next,
 * what has aired still being read). A step with somewhere open to go
 * is taken whatever `held` says, by its key, as it was before a failed
 * question could be asked again; the button is disabled meanwhile.
 */
export function stepTakesPress(open: boolean, unanswered: boolean, held: boolean): boolean {
	return open || (unanswered && !held);
}
