/**
 * Episode numbers as the app carries them: a whole episode (7), or a
 * fractional extra a provider lists beside the whole ones (a 7.5
 * recap — see docs/title-resolution.md). Play URLs and history rows
 * carry either as text, and every reader parses it here so a recap
 * stays the recap instead of turning into the episode below it.
 */

/** Unicode's White_Space, which the backend trims from a tag (Rust's
 *  `str::trim`): U+0085 is among it, the byte-order mark is not, unlike
 *  the space JavaScript's `trim` and `Number` take. */
const UNICODE_SPACE =
	'[\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
const AROUND = new RegExp(`^${UNICODE_SPACE}+|${UNICODE_SPACE}+$`, 'g');

/** A decimal numeral in ASCII digits, as the backend's `f64` parse
 *  reads one. It also reads `inf` and `nan`, which name no episode. */
const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** The episode a listed extra's tag names, as the backend reads it
 *  (offer/resume_number.rs `named_episode`): the decimal numeral left
 *  once Unicode's space is trimmed from either end, past zero. `null`
 *  for a tag that names none. Where `Number` reads a tag otherwise, the
 *  backend's reading is the decided one: `0x10`, `0b1`, `0o7` and a
 *  number in a byte-order mark name no episode, and a number beside
 *  U+0085 names that number. Held to the backend by the shared vectors
 *  in tests/fixtures/tag-numbers. */
export function tagEpisode(tag: string | null | undefined): number | null {
	const text = (tag ?? '').replace(AROUND, '');
	if (!DECIMAL.test(text)) return null;
	const n = Number(text);
	return Number.isFinite(n) && n > 0 ? n : null;
}

/** The episode `raw` names, or `null` when it names none: missing,
 *  blank, not a number, or not positive. */
export function parseEpisodeNumber(raw: string | null | undefined): number | null {
	const n = tagEpisode(raw);
	// Past the safe integers the strip's page math stops counting.
	return n !== null && n <= Number.MAX_SAFE_INTEGER ? n : null;
}

/** The whole episode a fractional extra follows, for placing it in a
 *  paged strip: 5.5 sits beside 5, and a recap before episode 1 (0.5)
 *  sits beside 1. A whole episode is its own anchor. */
export function stripAnchor(episode: number): number {
	return Math.max(1, Math.floor(episode));
}

/** Whether `episode` belongs on 1-based `page` of a strip paged
 *  `pageSize` at a time — an extra on the page of the episode it
 *  follows, never between two pages. */
export function extraOnPage(episode: number, page: number, pageSize: number): boolean {
	const anchor = stripAnchor(episode);
	return anchor >= (page - 1) * pageSize + 1 && anchor <= page * pageSize;
}

/** The episode a history row names, read by the episode it starts
 *  with: a recap's "7.5" is 7.5, and a range-shaped row ("1-12") is
 *  its first episode, as the history resolver reads it. `null` when
 *  the row names no positive episode. */
export function parseHistoryEpisode(raw: string | null | undefined): number | null {
	const lead = /^\s*(\d+(?:\.\d+)?)/.exec(raw ?? '');
	if (!lead) return null;
	const n = Number(lead[1]);
	return n > 0 ? n : null;
}

/** How many whole episodes are among a page's `tiles` — the count a
 *  page's range and "is this the last page" readings are about; the
 *  fractional extras beside them are not episodes of the run. */
export function wholeEpisodeCount(
	tiles: readonly { number: number | null; relative_number: number | null }[]
): number {
	return tiles.filter((t) => {
		const n = t.number ?? t.relative_number;
		return n !== null && Number.isInteger(n);
	}).length;
}

/** How many columns a strip page's single row needs: one per tile, so
 *  a recap beside a full page does not wrap, and never fewer than a
 *  page, so a short last page keeps the tiles' width. */
export function stripColumns(tileCount: number, pageSize: number): number {
	return Math.max(pageSize, tileCount);
}
