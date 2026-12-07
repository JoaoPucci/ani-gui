/**
 * Whether an answer the Debug page reads has the shape the backend
 * sends, as far as the page reads fields out of it: every object it
 * dereferences is one, and every list item carries the key the page's
 * list is keyed by. The values inside (a tip's kind, a verdict's
 * reason) are the backend's to keep, and are not checked here, nor is
 * a key's being unique; the labels name a value they do not know as it
 * was sent. backend/wire-contract.json records the tips view and the
 * hero walk; the flag overrides, a route only some builds have, are
 * not in it.
 */

/** An object that is not null and not a list. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A list whose every item passes `item`. */
export function isListOf(value: unknown, item: (v: unknown) => boolean): value is unknown[] {
	return Array.isArray(value) && value.every(item);
}
