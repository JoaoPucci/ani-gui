/**
 * A check again that a viewer waits on ($lib/history/continue-held,
 * $lib/detail/cap-gate-probe), with the bound every check has
 * ($lib/availability/check-bound). One still out past it is given up:
 * `stop` ends its request, which holds one of the few checks the app has
 * out at once, and the next click asks afresh.
 */

import { within } from '$lib/within';
import { CHECK_BOUND_MS } from './check-bound';

/** What `check` answers, or null when it was given up. */
export async function checkInTime<T>(check: Promise<T>, stop: () => void): Promise<T | null> {
	const settled = await within(
		CHECK_BOUND_MS,
		check.then((answer) => ({ answer })),
		null
	);
	if (settled === null) stop();
	return settled && settled.answer;
}
