// The renderer's log line for an account call that failed: a write
// that could not be saved, or a read (`tracker-failure.ts`).
//
// A failed write is told to the viewer in a toast, a failed read in what
// the page shows; the log is the only record anyone can read afterwards,
// and a call that failed before the backend answered left the backend's
// log empty. The line names the call, the tracker and what
// failed: the backend's HTTP status and error key when it answered, or
// the error thrown when it did not. It is built from those alone — the
// bearer never reaches it, and neither does a response body beyond its
// error key.

import type { Provider } from './types';
import type { TrackerCall } from './tracker-failure';

/** The error key an account route's error body names, or `null`. */
function errorKey(detail: unknown): string | null {
	if (typeof detail !== 'string') return null;
	try {
		const key: unknown = JSON.parse(detail)?.key;
		return typeof key === 'string' ? key : null;
	} catch {
		return null;
	}
}

/** What failed, read by shape: an `AccountApiError` carries the HTTP
 *  `status` and the body in `detail`, which a mocked api module keeps. */
function whatFailed(error: unknown): string {
	const { status, detail } = (error ?? {}) as { status?: unknown; detail?: unknown };
	if (typeof status === 'number') {
		return `HTTP ${status} ${errorKey(detail) ?? '(no error key)'}`;
	}
	if (error instanceof Error) return `${error.name}: ${error.message}`;
	return String(error);
}

/** The line logged when `call` to `provider` ended in `error`. */
export function failureNote(provider: Provider, error: unknown, call: TrackerCall): string {
	return `account: ${call} on ${provider} failed: ${whatFailed(error)}`;
}
