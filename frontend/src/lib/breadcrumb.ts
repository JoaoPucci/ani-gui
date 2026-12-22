/**
 * Breadcrumb path store — drives the Home › Anime › Episode trail
 * shown in the topbar. Replaces the bare BackButton: each segment is
 * a clickable hop to that level of the hierarchy, and the current
 * page renders as plain text.
 *
 * Default contributors:
 *  - The layout resets to a generic two-segment trail based on URL
 *    alone (so a hard-load lands with something visible) on every
 *    navigation to another address; on the page's own address it
 *    keeps the trail the page named. See `pageTrail.reset`
 *    ($lib/page-trail).
 *  - Routes that have richer labels (anime title, episode number)
 *    name themselves through `pageTrail.name` once their data loads,
 *    before or after that reset ($lib/page-trail).
 *
 * On navigation away the layout resets to defaults; this avoids a
 * stale "Naruto Shippuuden" segment lingering on /search after the
 * user navigated away.
 */

import { writable } from 'svelte/store';
import { m } from '$lib/paraglide/messages';
import { searchOrigin } from '$lib/search-origin';

export interface BreadcrumbSegment {
	label: string;
	/** When omitted, the segment renders as the current page (plain
	 *  text, non-clickable). The last segment in a trail must always
	 *  be `href`-less. */
	href?: string;
	/** The show's title, or the word that stands in for it while the
	 *  show is read ("Anime"). This is the label that gives way when the
	 *  top bar runs short, and the bar keeps it its room whatever it
	 *  says yet ($lib/topbar/fold), so the title landing in its place
	 *  moves nothing. */
	show?: boolean;
}

export const breadcrumb = writable<BreadcrumbSegment[]>([]);

/** Build the default trail from a route id, and the address the
 *  navigation landed on where the trail links to the page's show. Used
 *  by the layout on every navigation so a page with no breadcrumb hook
 *  still shows something meaningful. Routes with richer labels (anime
 *  title, episode number) name themselves through `pageTrail.name`
 *  ($lib/page-trail), before or after that reset. Labels resolve through
 *  Paraglide so the trail re-renders in the active locale.
 *
 *  A page that names itself with a show's title holds the title's place
 *  from the start, and every other label it will name: the trail it
 *  lands with has the same labels, the title in the place "Anime"
 *  held, and the top bar has nothing to settle again when it does.
 *  The player is the exception: it names its whole trail, the episode
 *  with it, as it mounts, before the layout's reset (`pageTrail`), and
 *  the trail here is its fallback only. For a film it can tell only
 *  once the show's entry lands, so a film's trail names "Ep 1" until
 *  then and ends at the title after ($lib/play/play-trail). */
export function defaultTrailFor(routeId: string | null, path?: string): BreadcrumbSegment[] {
	if (!routeId || routeId === '/') {
		return [{ label: m.breadcrumb_home() }];
	}
	const home: BreadcrumbSegment = { label: m.breadcrumb_home(), href: '/' };
	if (routeId.startsWith('/search')) return [home, { label: m.breadcrumb_search() }];
	if (routeId.startsWith('/account')) return [home, { label: m.breadcrumb_account() }];
	if (routeId.startsWith('/settings')) return [home, { label: m.breadcrumb_settings() }];
	if (routeId.startsWith('/diagnostics')) return [home, { label: m.breadcrumb_diagnostics() }];
	if (routeId.startsWith('/about')) return [home, { label: m.breadcrumb_about() }];
	if (routeId === '/anime/[id]/franchise') {
		// The franchise page names the show it was opened from, linked,
		// then itself (`franchiseTrail`, $lib/watch-order/franchise-page).
		const show = path?.replace(/\/franchise\/?$/, '');
		return [
			home,
			{ label: m.breadcrumb_anime(), ...(show ? { href: show } : {}), show: true },
			{ label: m.watchorder_franchise_eyebrow() }
		];
	}
	if (routeId.startsWith('/anime')) return [home, { label: m.breadcrumb_anime(), show: true }];
	if (routeId.startsWith('/play')) return [home, { label: m.breadcrumb_watching() }];
	return [home];
}

/**
 * The trail with the search the page was opened from named between
 * Home and the page, so the reader can see where back leads and get
 * there from the topbar. `origin` is the address of the page behind
 * the current one ($lib/history/nav-depth); a trail that already names
 * it, the search page's own trail, and a trail with no parent are left
 * as they are.
 */
export function withSearchOrigin(
	trail: BreadcrumbSegment[],
	origin: string | null,
	routeId: string | null
): BreadcrumbSegment[] {
	const search = searchOrigin(origin);
	if (!search || trail.length < 2 || routeId?.startsWith('/search')) return trail;
	if (trail.some((s) => s.href === search)) return trail;
	return [trail[0], { label: m.breadcrumb_search(), href: search }, ...trail.slice(1)];
}

/** Where the trail's chevron walks "up" one level: the second-to-last
 *  segment, the one above the page the trail ends on. A trail that ends
 *  on a link names no current page (the player's for a film ends at
 *  the show), so up is that link. When there's only one segment (the
 *  current page), home, as a safe default. */
export function upFrom(segments: BreadcrumbSegment[]): string {
	const last = segments.at(-1);
	if (last?.href !== undefined) return last.href;
	return segments.length >= 2 ? (segments[segments.length - 2].href ?? '/') : '/';
}

/** Whether following `href` is stepping back to the page behind: it
 *  is that page's address. Stepping back returns to the history entry
 *  as it was left, where opening the address would start it afresh. */
export function goesBack(href: string, back: string | null): boolean {
	return back !== null && href === back;
}

/** Characters that draw two cells wide in a monospace face: the East
 *  Asian wide and full-width blocks (Hangul jamo, CJK and its
 *  punctuation, kana, Hangul syllables, compatibility ideographs,
 *  full-width forms, and the supplementary ideograph planes). */
const WIDE =
	/[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}]/u;

/** How many monospace cells `label` takes: one per code point, two
 *  for a wide one. */
export function labelCells(label: string): number {
	let cells = 0;
	for (const ch of label) cells += WIDE.test(ch) ? 2 : 1;
	return cells;
}

/** The segment that gives way when the topbar runs short of room: the
 *  show's title where the trail has one (`show`), whatever it says yet,
 *  so the word standing in for it while the show is read holds the
 *  place the title takes, and the other labels (Home, Search, the
 *  episode) stay readable while it ellipsises. Otherwise the one whose
 *  label is widest (labelCells). Of two, the last, nearest the page.
 *  -1 for an empty trail. */
export function yieldingSegment(trail: BreadcrumbSegment[]): number {
	const show = trail.findLastIndex((seg) => seg.show === true);
	if (show !== -1) return show;
	let at = -1;
	let widest = -1;
	trail.forEach((seg, i) => {
		const cells = labelCells(seg.label);
		if (cells >= widest) {
			widest = cells;
			at = i;
		}
	});
	return at;
}
