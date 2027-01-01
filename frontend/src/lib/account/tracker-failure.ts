// What the renderer does when a call to a tracker account fails: the
// log line saying why (`failure-note.ts`), and, for a bearer the
// tracker refused, the sign-in's renewal or its end (`bearerRefusedFor`).
//
// A refused bearer is a sign-in problem whichever call met it, and
// `bearerRefusedFor` acts only while that bearer is still the account's
// (`read-refusal.ts`), so a call made with an older one changes nothing.

import type { Provider } from './types';
import { failureNote } from './failure-note';
import { bearerRefusedFor } from './fresh-bearer';
import { isBearerRefused } from './renewal-failure';

/** The account calls a failure is said for. */
export type TrackerCall =
	| 'progress write'
	| 'list save'
	| 'list removal'
	| 'entry read'
	| 'list read';

/** Whether `error` is the page calling its own request off, which is no
 *  failure of the tracker's. */
function calledOff(error: unknown): boolean {
	return error instanceof Error && error.name === 'AbortError';
}

/** Say that `call` to `provider`, sent with `bearer`, ended in `error`.
 *  Settles once the sign-in has taken a refusal, and never rejects: a
 *  refusal the sign-in could not take is said in the log. A call not
 *  sent for want of a bearer (`bearer` none) had nothing refused. */
export async function trackerCallFailed(
	provider: Provider,
	call: TrackerCall,
	error: unknown,
	bearer: string | null
): Promise<void> {
	if (calledOff(error)) return;
	console.warn(failureNote(provider, error, call));
	if (bearer === null || !isBearerRefused(error)) return;
	await bearerRefusedFor(provider, bearer).catch((e: unknown) => {
		console.error(`account: the sign-in on ${provider} could not take a refused bearer:`, e);
	});
}
