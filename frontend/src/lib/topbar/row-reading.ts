/**
 * The top bar's row, read off the page as it is laid out now, for
 * `./fold` to decide on: what the label that gives way shows and could
 * show, the room its row leaves unused beside it, whether another label
 * is cut, and whether an item runs past the bar or wraps under its row.
 * Either direction of row: a right-to-left row is read from its right.
 */
import { titleRoom, wrappedUnder, type RowReading } from './fold';

const LABELS = '.crumbs li:not(.sep) > :is(a, span)';

/** A box's start and end along the row, whichever way the row runs:
 *  negated for a right-to-left row, so "end" is always the larger. */
function along(r: DOMRect, rtl: boolean) {
	return rtl ? { start: -r.right, end: -r.left } : { start: r.left, end: r.right };
}

/** A length of a computed style, in px; 0 when it has none. */
function px(value: string): number {
	return Number.parseFloat(value) || 0;
}

/** Reads the row as it is laid out now. */
export function readRow(bar: HTMLElement): RowReading {
	const barStyle = getComputedStyle(bar);
	const rtl = barStyle.direction === 'rtl';
	let shown = 0;
	let titleWhole = 0;
	let titleSlot = false;
	let othersCut = false;
	for (const el of bar.querySelectorAll<HTMLElement>(LABELS)) {
		const li = el.parentElement;
		if (!li || el.getClientRects().length === 0) continue;
		if (li.classList.contains('yields')) {
			shown = el.getBoundingClientRect().width;
			titleWhole = Math.max(el.scrollWidth, shown);
			titleSlot = li.classList.contains('title-slot');
		} else if (el.scrollWidth > el.clientWidth + 0.5) {
			othersCut = true;
		}
	}

	const items = [...bar.children].filter(
		(el): el is HTMLElement => el instanceof HTMLElement && !el.classList.contains('topbar-measure')
	);
	const barBox = along(bar.getBoundingClientRect(), rtl);
	const contentEnd = barBox.end - px(barStyle.paddingInlineEnd);
	const search = bar.querySelector('.topbar-search')?.getBoundingClientRect();

	// The room the trail's row leaves unused beside it: inside the trail,
	// past its labels (a trail on its own row spans it), and between the
	// trail and what follows it on its row (an auto margin takes it).
	let unused = 0;
	const crumbs = bar.querySelector<HTMLElement>('.crumbs');
	const ol = crumbs?.querySelector('ol');
	if (crumbs && ol && crumbs.getClientRects().length > 0) {
		const box = crumbs.getBoundingClientRect();
		const trail = along(box, rtl);
		const inside =
			trail.end -
			px(getComputedStyle(crumbs).paddingInlineEnd) -
			along(ol.getBoundingClientRect(), rtl).end;
		const next = items
			.slice(items.indexOf(crumbs) + 1)
			.map((el) => el.getBoundingClientRect())
			.find((r) => r.width > 0 && !wrappedUnder(r, box) && !wrappedUnder(box, r));
		const limit = next ? along(next, rtl).start - px(barStyle.columnGap) : contentEnd;
		unused = Math.max(0, inside) + (limit - trail.end);
	}

	// An item past the bar's end, or wrapped under the row it belongs to
	// (the trail's own row is meant to be under it).
	const drawn = items.filter((el) => el.getClientRects().length > 0);
	const last = drawn.at(-1);
	const wrapped =
		!!search &&
		drawn.some(
			(el) => !el.classList.contains('crumbs') && wrappedUnder(el.getBoundingClientRect(), search)
		);
	const overflow =
		wrapped ||
		bar.scrollWidth > bar.clientWidth + 1 ||
		(!!last && along(last.getBoundingClientRect(), rtl).end > barBox.end + 1);

	return {
		titleRoom: titleWhole > 0 ? titleRoom({ shown, unused }) : 0,
		titleWhole,
		titleSlot,
		othersCut,
		overflow
	};
}
