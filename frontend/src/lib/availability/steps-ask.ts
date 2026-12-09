/**
 * The steps route as the pages ask it ($lib/api `availabilitySteps`).
 *
 * The route answers from what the page asks, on this machine, and
 * reads nothing: a failure is the backend out of reach for a moment.
 * So a failed question is asked again after each of a few short waits
 * before the failure is taken for the answer, a few seconds in all,
 * and a page does not sit on a card or a button it cannot draw. Past
 * that the page acts on nothing, and asks again when what it holds
 * changes or the viewer acts.
 */

import { availabilitySteps } from '$lib/api';
import type { Steps, StepsAsk } from './steps';

type Reader = (asks: StepsAsk[]) => Promise<Steps[]>;

/** The waits before each further ask, in milliseconds. */
export const ASKED_AGAIN_AFTER: readonly number[] = [250, 1000, 4000];

/** `read`, asked again after a failure. */
export function askedAgain(
	read: Reader,
	waits: readonly number[] = ASKED_AGAIN_AFTER,
	sleep: (ms: number) => Promise<void> = wait
): Reader {
	return async (asks) => {
		for (let tried = 0; ; tried += 1) {
			try {
				return await read(asks);
			} catch (failure) {
				if (tried >= waits.length) throw failure;
				await sleep(waits[tried]);
			}
		}
	};
}

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The steps route, asked again after a failure. */
export const askSteps: Reader = askedAgain(availabilitySteps);
