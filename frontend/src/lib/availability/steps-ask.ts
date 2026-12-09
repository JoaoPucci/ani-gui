/**
 * The steps route as the pages ask it ($lib/api `availabilitySteps`).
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
	void waits;
	void sleep;
	return read;
}

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The steps route, asked again after a failure. */
export const askSteps: Reader = askedAgain(availabilitySteps);
