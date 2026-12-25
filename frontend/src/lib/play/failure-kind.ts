/**
 * The play failures `describePlayFailure` (./error-copy) recognizes
 * by their kind alone, never by the free-text detail beside it.
 * Split from ./error-copy for the per-file complexity bar.
 */

/** Whether a play failure is the resolver failing to read an answer
 *  the source did send. Read from the kind alone: the detail is free
 *  text for the log and may contain any word. */
export function isUnreadableAnswer(e: unknown): boolean {
	return typeof e === 'object' && e !== null && (e as { kind?: unknown }).kind === 'parse_failed';
}

/** Whether a play failure is an episode with no dub: every file served
 *  as the dub was the original audio. Read from the kind alone, like
 *  the unreadable answer. */
export function isNoDub(e: unknown): boolean {
	return typeof e === 'object' && e !== null && (e as { kind?: unknown }).kind === 'no_dub';
}

/** Whether a play failure is a host whose name did not resolve. Read
 *  from the kind alone, like the unreadable answer. */
export function isLookupFailure(e: unknown): boolean {
	return typeof e === 'object' && e !== null && (e as { kind?: unknown }).kind === 'dns_failed';
}
