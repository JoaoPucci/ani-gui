/**
 * A typed value's write on the Settings page: sent 300 ms after the
 * last keystroke, so typing does not send a write per key, or at once
 * when the page closes, so it is not sent from a page already gone.
 * `send` sends the page's changes over the settings as stored at the
 * write's turn.
 * `changed` hears each time whether a write waits changes, once a
 * write that stopped waiting has been sent.
 */
export function createTypedWrite(send: () => void, ms = 300, changed: () => void = () => {}) {
	let timer: ReturnType<typeof setTimeout> | null = null;
	function sendNow(): void {
		timer = null;
		send();
		changed();
	}
	return {
		/** A value was typed: its write waits `ms` from now. */
		typed(): void {
			const waited = timer !== null;
			if (timer) clearTimeout(timer);
			timer = setTimeout(sendNow, ms);
			if (!waited) changed();
		},
		/** Whether a typed value's write waits. */
		waiting(): boolean {
			return timer !== null;
		},
		/** The page closes: a write still waiting is sent now. */
		close(): void {
			if (!timer) return;
			clearTimeout(timer);
			sendNow();
		}
	};
}
