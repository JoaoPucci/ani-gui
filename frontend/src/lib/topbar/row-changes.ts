/**
 * Which of the DOM's changes in the top bar the fold hears, and which
 * of them are the trail's (`./fold-action` lets a trail's change give
 * steps back where it is another page's).
 *
 * Changes inside the search's results are drawn over the page, not in
 * the row, and are not heard. Everything else in the bar is: the
 * trail's text, or the trail itself arriving or going, as a navigation
 * makes it; and the items beside it, the search's own state (a query
 * held, results being read) among them.
 */

const elementOf = (node: Node) => (node instanceof Element ? node : node.parentElement);

const inRow = (record: MutationRecord) => !elementOf(record.target)?.closest('.topbar-dropdown');

const isTrail = (node: Node) => elementOf(node)?.closest('.crumbs') != null;

const inTrail = (record: MutationRecord) =>
	isTrail(record.target) ||
	[...(record.addedNodes ?? []), ...(record.removedNodes ?? [])].some(
		(node) => node instanceof Element && node.classList.contains('crumbs')
	);

/** What a batch of the bar's changes means to the fold: whether the
 *  row changed at all, and whether the trail did. */
export function heard(records: MutationRecord[]): { row: boolean; trail: boolean } {
	const row = records.filter(inRow);
	return { row: row.length > 0, trail: row.some(inTrail) };
}
