/**
 * One write of the list editor (a Save or a Remove), run so that a step
 * that throws settles it. The editor starts a write from a click and
 * holds no promise of it, and after the write answers it records the
 * pending retry, reports the outcome and asks the page to read the
 * entry again: a throw in any of those was a rejection nobody handled,
 * and one before the report left a landed write unsaid.
 *
 * `guardedWrite` runs `write`. When it throws, the write's flight ends
 * (so the editor is no longer held), and unless the write's toast was
 * already pushed (`run.told`), the toast for how it ended is pushed:
 * the one for its result once it answered (`run.result`), or a failure
 * before then. The throw, and anything settling throws in turn, are
 * logged on one line under `what`; the returned promise always
 * resolves.
 */
import { settleOnThrow } from '$lib/settle-on-throw';

/** How far one write came: its result once it answered, and whether its
 *  toast has been pushed. The editor's write fills it in. */
export interface WriteRun<R> {
	result: R | null;
	told: boolean;
}

export type WriteToast = { kind: 'success' | 'error'; message: string };

export interface WriteSettle<R> {
	/** End the write's flight, if it began. */
	end(): void;
	/** The toast for how the write ended; `null` before it answered. */
	toastFor(result: R | null): WriteToast | null;
	push(toast: WriteToast): void;
}

export function guardedWrite<R>(
	what: string,
	run: WriteRun<R>,
	write: () => Promise<void>,
	settle: WriteSettle<R>
): Promise<void> {
	return settleOnThrow(
		what,
		write,
		() => settle.end(),
		() => {
			if (run.told) return;
			const toast = settle.toastFor(run.result);
			if (toast) settle.push(toast);
		}
	);
}
