/**
 * The answers each steps reader gave, kept by ask, for
 * $lib/availability/steps-book: an answer is the backend's to the ask
 * alone, so any book a reader serves can take one it gave before. Split
 * from the book for the per-file complexity bar.
 */

import type { Steps, StepsAsk } from './steps';
import type { StepsReader } from './steps-ask';

export type Reader = StepsReader;

/** One ask per viewer, under the page's own key for the viewer. */
export type Asks = [string, StepsAsk][];

/** The answers each reader gave, by ask; the oldest leave first. */
const answered = new WeakMap<Reader, Map<string, Steps>>();
const KEPT = 500;

/** The answers `reader` gave, kept for every book it serves. */
export function keptBy(reader: Reader): Map<string, Steps> {
	let kept = answered.get(reader);
	if (!kept) answered.set(reader, (kept = new Map()));
	return kept;
}

/** Keep the answer to each of `asks`, `steps` in their order, as of
 *  `now` (milliseconds). */
export function keepAll(
	kept: Map<string, Steps>,
	asks: Asks,
	steps: Steps[] | null,
	now: number = Date.now()
): void {
	void now;
	// A failed answer keeps nothing.
	if (!steps) return;
	asks.forEach(([, ask], i) => {
		const key = JSON.stringify(ask);
		kept.delete(key);
		kept.set(key, steps[i]);
		if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
	});
}

/** The answer kept for `ask` at `now` (milliseconds), if any. */
export function keptFor(
	kept: Map<string, Steps>,
	ask: StepsAsk,
	now: number = Date.now()
): Steps | undefined {
	void now;
	return kept.get(JSON.stringify(ask));
}

/** The kept answer to each of `asks` at `now`, by viewer, or nothing
 *  when any of them was not answered before. */
export function recall(
	kept: Map<string, Steps>,
	asks: Asks,
	now: number = Date.now()
): Record<string, Steps> | undefined {
	const known = asks.map(([, ask]) => keptFor(kept, ask, now));
	if (known.some((steps) => steps === undefined)) return undefined;
	return byViewer(asks, known as Steps[]);
}

/** `steps`, answered to `asks` in their order, by viewer. */
export function byViewer(asks: Asks, steps: Steps[]): Record<string, Steps> {
	return Object.fromEntries(asks.map(([id], i) => [id, steps[i]]));
}

/** What `reader` answers to `asks`: one answer per ask, or nothing
 *  when it failed, answered some other number, or answered with no
 *  list at all — a backend of another version, say. */
export function askAll(reader: Reader, asks: Asks, signal?: AbortSignal): Promise<Steps[] | null> {
	// Nobody to ask about is answered asking nobody.
	if (asks.length === 0) return Promise.resolve([]);
	const questions = asks.map(([, ask]) => ask);
	return (signal ? reader(questions, { signal }) : reader(questions)).then(
		(steps) => (Array.isArray(steps) && steps.length === asks.length ? steps : null),
		() => null
	);
}
