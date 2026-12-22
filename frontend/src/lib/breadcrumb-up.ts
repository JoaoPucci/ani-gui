/**
 * Where the topbar trail's chevron goes ($lib/components/Breadcrumb).
 * Split from $lib/breadcrumb so each file stays inside the complexity
 * ratchet's per-file bar.
 */

import type { BreadcrumbSegment } from '$lib/breadcrumb';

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
