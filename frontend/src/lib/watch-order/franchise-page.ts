/**
 * The franchise page's topbar trail, and the band it keeps across a
 * read made again. Everything else the page draws is the backend's
 * answer (`$lib/api` `FranchiseWire`).
 */
import type { FranchiseView, FranchiseWire } from '$lib/api';
import type { BreadcrumbSegment } from '$lib/breadcrumb';
import { m } from '$lib/paraglide/messages';
import type { WatchOrderAnswer } from './loader';

/**
 * The answer of a read made again for a page that is drawn (`fresh`),
 * with the band's artwork the page drew (`shown`'s) in place of its
 * own: a band on screen does not change image under the viewer. The
 * backend may have learnt a banner since the page was answered (the
 * read it leaves running past its cap, `commands::franchise_art`), and
 * the page's next opening is where that banner belongs.
 *
 * The rest is `fresh`'s. So is the band when the page is now named
 * after another title, or when no page was drawn.
 */
export function keepDrawnBand(
	shown: WatchOrderAnswer<FranchiseView> | null,
	fresh: WatchOrderAnswer<FranchiseView> | null
): WatchOrderAnswer<FranchiseView> | null {
	const drawn = shown?.view?.page ?? null;
	const read = fresh?.view?.page ?? null;
	if (!fresh?.view || !drawn || !read || drawn.art.id !== read.art.id) return fresh;
	return { view: { ...fresh.view, page: { ...read, hero: drawn.hero } } };
}

/**
 * The topbar trail for the franchise page: Home, the show it was
 * opened from (a link back to it), then "Franchise". Where the page
 * does not list the show, the word that stood in for it while the page
 * was read stays, linked back to `showHref`, the page it was opened
 * at: the title's place is held either way, so the page landing leaves
 * the top bar as it was.
 */
export function franchiseTrail(
	page: Pick<FranchiseWire, 'opened_from'>,
	showHref?: string
): BreadcrumbSegment[] {
	const from = page.opened_from;
	const show = from
		? { label: from.title, href: `/anime/${from.id}` }
		: { label: m.breadcrumb_anime(), ...(showHref ? { href: showHref } : {}) };
	return [
		{ label: m.breadcrumb_home(), href: '/' },
		{ ...show, show: true },
		{ label: m.watchorder_franchise_eyebrow() }
	];
}
