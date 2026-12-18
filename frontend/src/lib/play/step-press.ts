/**
 * Whether the answer to where the player's Previous and Next go is
 * out. A press then waits for it; whether a press is taken at all is
 * the step rule's ($lib/play/step-enabled), which reads this as its
 * `unanswered` fact beside a question that failed.
 */

/** Whether the answer to the player's question about the steps from the
 *  episode playing is out: the question is asked (`asked`), it has not
 *  failed for good (`unanswered`), and no answer to it is drawn yet
 *  (`drawn`). The buttons then name no episode and read dimmed, as a
 *  shut step does, and a press waits for the answer rather than going
 *  nowhere. */
export function stepsWaiting(asked: boolean, unanswered: boolean, drawn: boolean): boolean {
	return asked && !unanswered && !drawn;
}
