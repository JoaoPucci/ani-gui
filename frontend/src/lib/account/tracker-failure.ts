// What the renderer does when a call to a tracker account fails: the
// log line saying why (`failure-note.ts`), and, for a bearer the
// tracker refused, the sign-in's renewal or its end (`bearerRefusedFor`).

import type { Provider } from './types';

/** The account calls a failure is said for. */
export type TrackerCall =
	| 'progress write'
	| 'list save'
	| 'list removal'
	| 'entry read'
	| 'list read';

/** Say that `call` to `provider`, sent with `bearer`, ended in `error`. */
export function trackerCallFailed(
	provider: Provider,
	call: TrackerCall,
	error: unknown,
	bearer: string
): Promise<void> {
	// Not said yet: the signature lands before its behaviour.
	void [provider, call, error, bearer];
	return Promise.resolve();
}
