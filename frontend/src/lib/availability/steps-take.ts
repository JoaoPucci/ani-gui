/**
 * A page's steps book's answer to a question, taken: asked of its
 * reader, then kept for it ($lib/availability/steps-kept). Split from
 * the book ($lib/availability/steps-book) for the per-file complexity
 * bar.
 */

import type { Steps } from './steps';
import { askAll, keepAll, type Asks, type Reader } from './steps-kept';

/** What `reader` answers to `asks`, kept in `kept` as read against
 *  `against` unless `signal` is aborted by then, or nothing when it
 *  failed. A throw asking, or keeping the answer, is an answer that
 *  failed, and is logged. */
export async function takeAll(
	reader: Reader,
	kept: Map<string, Steps>,
	asks: Asks,
	signal: AbortSignal,
	against: number
): Promise<Steps[] | null> {
	try {
		const steps = await askAll(reader, asks, signal);
		if (!signal.aborted) keepAll(kept, asks, steps, Date.now(), against);
		return steps;
	} catch (thrown) {
		console.error('steps-book: an answer could not be taken', thrown);
		return null;
	}
}
