/**
 * The timer behind a held retry. A hold's delay is capped to the
 * buffer at the moment of the failure, but the buffer keeps draining
 * while the timer waits, and not always at the rate the cap assumed:
 * a rate change or a seek after the hold was armed drains it sooner,
 * and the media would run out before the engine was asked again, with
 * nothing shown. So the timer watches the runway while it waits, and
 * fires once the margin is about to go or the delay is up, whichever
 * comes first. A runway that cannot be read fires it at its first
 * look, and a fire that throws is logged: nothing escapes the timer.
 * (A runway that never can be read shortens every hold to that first
 * look, half a second at most: asked early, the engine still has media
 * in hand, where a full delay could leave it with none.)
 */

/** How often a pending retry looks at the runway. */
export const HELD_RETRY_TICK_MS = 500;

export interface HeldRetry {
	/** The hold's delay, from now. */
	delayMs: number;
	/** Seconds of playback the buffer is good for, read at each tick. */
	runwaySeconds: () => number;
	/** The retry fires once the runway is down to this. */
	marginSeconds: number;
	fire: () => void;
}

/** Arms the retry; the returned function cancels it. */
export function scheduleHeldRetry(retry: HeldRetry): () => void {
	const due = Date.now() + retry.delayMs;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const tick = () => {
		timer = null;
		const remaining = due - Date.now();
		if (remaining <= 0 || runwayGone(retry)) {
			fired(retry);
			return;
		}
		timer = setTimeout(() => tick(), Math.min(remaining, HELD_RETRY_TICK_MS));
	};
	timer = setTimeout(() => tick(), Math.min(retry.delayMs, HELD_RETRY_TICK_MS));
	return () => {
		if (timer !== null) clearTimeout(timer);
		timer = null;
	};
}

/** Whether the runway is down to the margin; a runway that cannot be
 *  read is, so the engine is asked while there may be media to spare. */
function runwayGone(retry: HeldRetry): boolean {
	try {
		return retry.runwaySeconds() <= retry.marginSeconds;
	} catch (thrown) {
		console.error('held-retry: the runway could not be read', thrown);
		return true;
	}
}

function fired(retry: HeldRetry): void {
	try {
		retry.fire();
	} catch (thrown) {
		console.error('held-retry: the retry could not be fired', thrown);
	}
}
