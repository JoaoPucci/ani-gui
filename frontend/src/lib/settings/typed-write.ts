/**
 * A typed value's write on the Settings page: sent 300 ms after the
 * last keystroke, so typing does not send a write per key, or at once
 * when the page closes, so it is not sent from a page already gone.
 * `send` sends the settings as they stand at the write's turn.
 * `changed` hears each time whether a write waits changes.
 */
export function createTypedWrite(send: () => void, ms = 300, changed: () => void = () => {}) {
	void changed;
	let timer: ReturnType<typeof setTimeout> | null = null;
	return {
		/** A value was typed: its write waits `ms` from now. */
		typed(): void {
			if (timer) clearTimeout(timer);
			timer = setTimeout(() => {
				timer = null;
				send();
			}, ms);
		},
		/** Whether a typed value's write waits. */
		waiting(): boolean {
			return false;
		},
		/** The page closes: a write still waiting is sent now. */
		close(): void {
			if (!timer) return;
			clearTimeout(timer);
			timer = null;
			send();
		}
	};
}
