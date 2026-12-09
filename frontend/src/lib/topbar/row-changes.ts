/**
 * Which of the DOM's changes in the top bar the fold hears, and which
 * of them may give its steps back.
 */

/** What a batch of the bar's changes means to the fold: until the fold
 *  arrives, nothing. */
export function heard(records: MutationRecord[]): { row: boolean; trail: boolean } {
	void records;
	return { row: false, trail: false };
}
