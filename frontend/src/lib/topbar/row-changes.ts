/**
 * Which of the DOM's changes in the top bar the fold hears.
 *
 * Changes inside the search's results are drawn over the page, not in
 * the row, and are not heard. Everything else in the bar is: the
 * trail's text, or the trail itself arriving or going, as a navigation
 * makes it; and the items beside it, the search's own state (a query
 * held, results being read) among them.
 */

const elementOf = (node: Node) => (node instanceof Element ? node : node.parentElement);

const inRow = (record: MutationRecord) => !elementOf(record.target)?.closest('.topbar-dropdown');

/** What a batch of the bar's changes means to the fold: whether the
 *  row changed at all. */
export function heard(records: MutationRecord[]): { row: boolean } {
	return { row: records.some(inRow) };
}
