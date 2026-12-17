/**
 * The steps route as the pages ask it ($lib/api `availabilitySteps`).
 *
 * The route answers from what the page asks, on this machine, asking
 * no site: a failure is the backend out of reach for a moment.
 * So a failed question is asked again after each of a few short waits
 * before the failure is taken for the answer, a few seconds in all,
 * and a page does not sit on a card or a button it cannot draw. An
 * ask the backend takes and does not answer is given up after a bound
 * (`bounded`), and counts as failed, so a backend that hangs leaves no
 * page waiting for good. Past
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

/** How long one ask waits for the steps route to answer. The answer is
 *  read on this machine; the longest it waits on is the launch's flags,
 *  three seconds at most (backend `flags::store::SETTLE_LIMIT`), which
 *  the route reads the mode behind. So an ask still out this long is a
 *  backend that took the question and is not answering it: the ask
 *  fails as one the backend refused does, and is asked again on the
 *  same waits. */
export const STEPS_TIMEOUT_MS = 5000;

/** How long a page waits for a question before it says it could not
 *  check: every ask of a steps question given up at its bound, and the
 *  waits between them. A Continue card waits as long for its check
 *  ($lib/history/checked-rows.svelte). */
export const GIVEN_UP_AFTER_MS =
	(ASKED_AGAIN_AFTER.length + 1) * STEPS_TIMEOUT_MS +
	ASKED_AGAIN_AFTER.reduce((sum, ms) => sum + ms, 0);

/** `read`, each ask of it given up once it has waited `ms`, by the
 *  request's own signal as `$lib/api` bounds a question it must not
 *  wait on forever (`AbortSignal.timeout`). The page's signal still
 *  ends it at once, and `askedAgain` reads that one alone to know the
 *  page has gone. */
export function bounded(read: Reader, ms: number = STEPS_TIMEOUT_MS): Reader {
	return (asks, opts = {}) => {
		const bound = AbortSignal.timeout(ms);
		const signal = opts.signal ? AbortSignal.any([opts.signal, bound]) : bound;
		return read(asks, { ...opts, signal });
	};
}

/** The steps route, each ask bounded, asked again after a failure. */
export const askSteps: Reader = askedAgain(bounded(availabilitySteps));
