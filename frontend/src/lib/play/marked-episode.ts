/**
 * The episode a play's watch is marked as (mark-watched): the key the
 * backend kept the play's resolution under, which the mark reads the
 * watch back by.
 *
 * The backend keeps the row under the request's episode when the tag
 * the play landed on names the same number, and under that tag, as the
 * session writes it, otherwise (play.rs, `kept_under`). Read back as a
 * number, a tag written another way ("12.50") or naming none ("SP1")
 * would name a row that does not exist, and the watch would be lost.
 */

/** A tag written as a decimal number. The backend's `f64` parse also
 *  reads "inf" and "nan", and tells -0 from 0; neither matters here, as
 *  the pages ask by `String(number)` and the backend writes tags it
 *  normalised from the provider's numbers. */
const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Whether `tag` names the episode `requested` names: the same text, or
 *  the same number. */
function namesSame(tag: string, requested: string): boolean {
	if (tag === requested) return true;
	return DECIMAL.test(tag) && DECIMAL.test(requested) && Number(tag) === Number(requested);
}

/** The episode the mark names, for a play asked as `requested` whose
 *  session names the episode it plays as `tag`. */
export function markedEpisode(requested: string, tag: string | undefined): string {
	// `requested` is always `String(number)`, so JavaScript's trim and
	// the backend's (`resolve_episode`) cannot differ on it.
	if (tag === undefined || namesSame(tag, requested.trim())) return requested;
	return tag;
}
