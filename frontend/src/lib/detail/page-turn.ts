/**
 * The show page's episode grid turning page through the address
 * (`?page=`): which page a turn goes to, the address it writes, and
 * whether an address read anew is the viewer opening the show again
 * rather than the page's own turn.
 */

/** What a turn is measured against: the page drawn, or for a jump's
 *  re-aim the page the address asks for, which a turn still loading has
 *  moved past the page drawn. */
export interface TurnFrom {
	against: 'drawn' | 'asked';
	drawn: number;
	/** The page the address asks for; read only when measured against it. */
	asked: () => number;
}

/** What a jump's turn is measured against: while a page loads, the one
 *  the address asks for is what the grid lands on. */
export function turnMeasure(loading: boolean): TurnFrom['against'] {
	return loading ? 'asked' : 'drawn';
}

/** A turn to page `p` (at least 1): the page, and the address's query
 *  with its other parameters kept in order and `page` replaced; null
 *  when the grid is on that page already. */
export function pageTurn(
	p: number,
	from: TurnFrom,
	params: Iterable<[string, string]>
): { page: number; query: string } | null {
	const next = Math.max(1, p);
	const on = from.against === 'asked' ? from.asked() : from.drawn;
	if (next === on) return null;
	// Built by hand, keeping the order the address had; the component
	// this came from could not hold a mutable URLSearchParams
	// (svelte/prefer-svelte-reactivity).
	const parts: string[] = [];
	for (const [k, v] of params) {
		if (k === 'page') continue;
		parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
	}
	parts.push(`page=${next}`);
	return { page: next, query: parts.join('&') };
}

/** The page last put in the address by the grid, and the one last read
 *  from it: a change to any other is the viewer opening the show again. */
export class PageVisits {
	#turned: number | null = null;
	#read: number | null = null;

	/** The grid put `page` in the address. */
	turned(page: number): void {
		this.#turned = page;
	}

	/** The address names `page`: whether that is a page read anew that
	 *  the grid did not turn to. */
	read(page: number): boolean {
		if (page === this.#read) return false;
		this.#read = page;
		return page !== this.#turned;
	}
}
