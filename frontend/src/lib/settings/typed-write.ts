/**
 * A typed value's write on the Settings page: sent 300 ms after the
 * last keystroke, so typing does not send a write per key, or at once
 * when the page closes, so it is not sent from a page already gone.
 * `send` sends the settings as they stand at the write's turn.
 */
export function createTypedWrite(send: () => void, ms = 300) {
	let waiting: ReturnType<typeof setTimeout> | null = null;
	return {
		/** A value was typed: its write waits `ms` from now. */
		typed(): void {
			if (waiting) clearTimeout(waiting);
			waiting = setTimeout(() => {
				waiting = null;
				send();
			}, ms);
		},
		/** The page closes: a write still waiting is sent now. */
		close(): void {
			if (!waiting) return;
			clearTimeout(waiting);
			waiting = null;
			send();
		}
	};
}
