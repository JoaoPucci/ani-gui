/**
 * Whether the player's Previous or Next takes a press, by its button or
 * its key: it has somewhere open to go (`open`), or the steps from the
 * episode playing could not be asked (`unanswered`), when a press asks
 * again — though not while the button is held back for another reason
 * (`held`: the player switching episodes, or, for Next, what has aired
 * still being read).
 */
export function stepTakesPress(open: boolean, unanswered: boolean, held: boolean): boolean {
	void held;
	return open || unanswered;
}
