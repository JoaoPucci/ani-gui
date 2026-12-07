/**
 * Whether an answer the Debug page reads has the shape the backend
 * sends, as far as the page reads fields out of it: every object it
 * dereferences is one. The values inside (a tip's kind, a verdict's
 * reason) are the backend's contract (backend/wire-contract.json) and
 * are not checked here.
 */

/** A plain object: not null, not a list. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A list whose every item passes `item`. */
export function isListOf(value: unknown, item: (v: unknown) => boolean): value is unknown[] {
	return Array.isArray(value) && value.every(item);
}
