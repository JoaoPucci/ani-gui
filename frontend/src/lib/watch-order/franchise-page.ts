/**
 * The franchise page's topbar trail. Everything else the page draws is
 * the backend's answer (`$lib/api` `FranchiseWire`).
 */
import type { FranchiseView, FranchiseWire } from '$lib/api';
import type { BreadcrumbSegment } from '$lib/breadcrumb';
import { m } from '$lib/paraglide/messages';
import type { WatchOrderAnswer } from './loader';

/** The answer of a read made again for a page that is drawn. Not yet:
 *  the answer as it came. */
export function keepDrawnBand(
	shown: WatchOrderAnswer<FranchiseView> | null,
	fresh: WatchOrderAnswer<FranchiseView> | null
): WatchOrderAnswer<FranchiseView> | null {
	void shown;
	return fresh;
}

/**
 * The topbar trail for the franchise page: Home, the show it was
 * opened from (a link back to it), where the page lists it, then
 * "Franchise".
 */
export function franchiseTrail(page: Pick<FranchiseWire, 'opened_from'>): BreadcrumbSegment[] {
	const from = page.opened_from;
	return [
		{ label: m.breadcrumb_home(), href: '/' },
		...(from ? [{ label: from.title, href: `/anime/${from.id}` }] : []),
		{ label: m.watchorder_franchise_eyebrow() }
	];
}
