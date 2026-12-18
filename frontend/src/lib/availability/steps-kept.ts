/**
 * The answers each steps reader gave, kept by ask, for
 * $lib/availability/steps-book: any book a reader serves can take one
 * it gave before. An answer is the backend's to the ask and to what the
 * backend keeps; with the video sources on, one that read something
 * that lapses says when to ask again (`recheck_in`), and is held only
 * until then. What the sources keep changes as a play or a download
 * asks them, and as a card's check or the warm behind a list does (a
 * file found holding two episodes, one with nothing at an episode), so
 * every answer kept before such a play settles, with the switch on, or
 * before a backend response says what they keep changed, is dropped
 * ($lib/availability/steps-facts). Split from the book for the
 * per-file complexity bar.
 */

import type { Steps, StepsAsk } from './steps';
import type { StepsReader } from './steps-ask';
import { current, factsRevision, readAt, stale } from './steps-facts';

export { factsRevision, sourcesAsked } from './steps-facts';

export type Reader = StepsReader;

/** One ask per viewer, under the page's own key for the viewer. */
export type Asks = [string, StepsAsk][];

/** The answers each reader gave, by ask; the oldest leave first. */
const answered = new WeakMap<Reader, Map<string, Steps>>();
/** When an answer that said when to ask again lapses, in milliseconds. */
const lapses = new WeakMap<Steps, number>();
const KEPT = 500;

/** The answers `reader` gave, kept for every book it serves. */
export function keptBy(reader: Reader): Map<string, Steps> {
	let kept = answered.get(reader);
	if (!kept) answered.set(reader, (kept = new Map()));
	return kept;
}

/** Keep the answer to each of `asks`, `steps` in their order, as of
 *  `now` (milliseconds), asked when the steps were read against
 *  `asked` ({@link factsRevision}). */
export function keepAll(
	kept: Map<string, Steps>,
	asks: Asks,
	steps: Steps[] | null,
	now: number = Date.now(),
	asked: number = factsRevision()
): void {
	// A failed answer keeps nothing, and one read against what the
	// sources kept before a play since is stale already.
	if (!steps || !current(asked)) return;
	asks.forEach(([, ask], i) => {
		const key = JSON.stringify(ask);
		// Read before it is kept: an answer that cannot be read is not.
		const recheck = steps[i]?.recheck_in;
		kept.delete(key);
		kept.set(key, steps[i]);
		readAt(steps[i], asked);
		if (typeof recheck === 'number') lapses.set(steps[i], now + recheck * 1000);
		if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
	});
}

/** The answer kept for `ask` at `now` (milliseconds), if any. */
export function keptFor(
	kept: Map<string, Steps>,
	ask: StepsAsk,
	now: number = Date.now()
): Steps | undefined {
	const key = JSON.stringify(ask);
	const steps = kept.get(key);
	const lapse = steps && lapses.get(steps);
	// An answer that said when to ask again is held only until then,
	// and none read before a play asked the sources since.
	if (stale(steps) || (lapse !== undefined && lapse <= now)) {
		kept.delete(key);
		return undefined;
	}
	return steps;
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

/** The question each of `asks` puts, by viewer, by its key. */
export function askedBy(asks: Asks): Record<string, string> {
	return Object.fromEntries(asks.map(([id, ask]) => [id, JSON.stringify(ask)]));
}

/** `steps`, answered to `asks` in their order, by viewer. */
export function byViewer(asks: Asks, steps: Steps[]): Record<string, Steps> {
	return Object.fromEntries(asks.map(([id], i) => [id, steps[i]]));
}

/** What `reader` answers to `asks`: one answer per ask, or nothing
 *  when it failed, answered some other number, answered with no list
 *  at all, or with a list holding something that is no answer
 *  ({@link isAnswer}) — a backend of another version, say. */
export function askAll(reader: Reader, asks: Asks, signal?: AbortSignal): Promise<Steps[] | null> {
	// Nobody to ask about is answered asking nobody.
	if (asks.length === 0) return Promise.resolve([]);
	const questions = asks.map(([, ask]) => ask);
	return (signal ? reader(questions, { signal }) : reader(questions)).then(
		(steps) => (answersAll(steps, asks.length) ? steps : null),
		() => null
	);
}

/** Whether `steps` is a list of `n` answers. */
export function answersAll(steps: unknown, n: number): steps is Steps[] {
	return Array.isArray(steps) && steps.length === n && steps.every(isAnswer);
}

/** Whether `one` is an answer to a steps ask: one that names the
 *  episode Continue goes to and, when it names steps around the
 *  episode playing, the episode of both, as the backend answers
 *  (`offer::steps`). What the pages read off it is there to read. */
export function isAnswer(one: unknown): one is Steps {
	if (!isObject(one)) return false;
	const { resume, around } = one as { resume?: unknown; around?: unknown };
	if (!namesEpisode(resume)) return false;
	if (around === undefined || around === null) return true;
	if (!isObject(around)) return false;
	const { previous, next } = around as { previous?: unknown; next?: unknown };
	return namesEpisode(previous) && namesEpisode(next);
}

function isObject(one: unknown): one is object {
	return typeof one === 'object' && one !== null;
}

/** Whether `one` is an object naming an episode by number. */
function namesEpisode(one: unknown): boolean {
	return isObject(one) && typeof (one as { episode?: unknown }).episode === 'number';
}
