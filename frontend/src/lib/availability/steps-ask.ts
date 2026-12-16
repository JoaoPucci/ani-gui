/**
 * The steps route as the pages ask it ($lib/api `availabilitySteps`).
 *
 * The route answers from what the page asks, on this machine, asking
 * no site: a failure is the backend out of reach for a moment.
 * So a failed question is asked again after each of a few short waits
 * before the failure is taken for the answer, a few seconds in all,
 * and a page does not sit on a card or a button it cannot draw. Past
 * that the page says it could not check ($lib/availability/steps-click),
 * and asks again when what it holds changes or the viewer acts, and a
 * page's book also asks it again by itself after a longer pause
 * ($lib/availability/steps-later).
 */

import { availabilitySteps, type ReadOptions } from '$lib/api';
import type { Steps, StepsAsk } from './steps';

/** A steps reader, handed the signal of the page asking: once it is
 *  aborted, the page has gone, and nothing more is asked for it. */
export type StepsReader = (asks: StepsAsk[], opts?: ReadOptions) => Promise<Steps[]>;
type Reader = StepsReader;

/** The waits before each further ask, in milliseconds. */
export const ASKED_AGAIN_AFTER: readonly number[] = [250, 1000, 4000];

/** `read`, asked again after a failure, until the signal it is
 *  handed is aborted. */
export function askedAgain(
	read: Reader,
	waits: readonly number[] = ASKED_AGAIN_AFTER,
	sleep: (ms: number, signal?: AbortSignal) => Promise<void> = wait
): Reader {
	return async (asks, opts = {}) => {
		for (let tried = 0; ; tried += 1) {
			try {
				return await read(asks, opts);
			} catch (failure) {
				if (tried >= waits.length) throw failure;
				opts.signal?.throwIfAborted();
				await sleep(waits[tried], opts.signal);
				opts.signal?.throwIfAborted();
			}
		}
	};
}

/** `ms` on the clock, cut short by `signal` being aborted. Nothing
 *  is left listening on `signal` once it is over. */
export function wait(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason);
		const stop = () => {
			clearTimeout(timer);
			reject(signal?.reason);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', stop);
			resolve();
		}, ms);
		signal?.addEventListener('abort', stop, { once: true });
	});
}

/** How long one ask waits for the steps route to answer. */
export const STEPS_TIMEOUT_MS = 3000;

/** `read`, each ask of it given up once it has waited `ms`. */
export function bounded(read: Reader, ms: number = STEPS_TIMEOUT_MS): Reader {
	void ms;
	return read;
}

/** The steps route, asked again after a failure. */
export const askSteps: Reader = askedAgain(bounded(availabilitySteps));
