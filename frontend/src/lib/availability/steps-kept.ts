/**
 * The answers each steps reader gave, kept by ask, for
 * $lib/availability/steps-book: any book a reader serves can take one
 * it gave before. An answer is the backend's to the ask and to what the
 * backend keeps; with the video sources on, one that read something
 * that lapses says when to ask again (`recheck_in`), and is held only
 * until then. What the sources keep changes as a play or a download
 * asks them (a file found holding two episodes, one with nothing at an
 * episode), so with the switch on every answer kept before such a play
 * settles is dropped ({@link sourcesAsked}). Split from the book for
 * the per-file complexity bar.
 */

import { flagOn } from '$lib/flags';
import type { Steps, StepsAsk } from './steps';
import type { StepsReader } from './steps-ask';

/** A window and the launch flags it was opened with ($lib/flags). */
type FlagsWindow = Parameters<typeof flagOn>[1];

export type Reader = StepsReader;

/** One ask per viewer, under the page's own key for the viewer. */
export type Asks = [string, StepsAsk][];

/** The answers each reader gave, by ask; the oldest leave first. */
const answered = new WeakMap<Reader, Map<string, Steps>>();
/** When an answer that said when to ask again lapses, in milliseconds. */
const lapses = new WeakMap<Steps, number>();
/** How many times a play or a download asked the video sources, with
 *  the switch on: what the answers kept were read against. */
let facts = 0;
/** What each answer kept was read against. */
const readAgainst = new WeakMap<Steps, number>();
const KEPT = 500;

/** The answers `reader` gave, kept for every book it serves. */
export function keptBy(reader: Reader): Map<string, Steps> {
	let kept = answered.get(reader);
	if (!kept) answered.set(reader, (kept = new Map()));
	return kept;
}

/** What the steps were read against: the answers kept are the
 *  backend's to it. */
export function factsRevision(): number {
	return facts;
}

/** A play or a download asked the video sources, in the window `win`,
 *  and settled: with the switch on, what they keep may have changed,
 *  and no answer kept before is taken again. */
export function sourcesAsked(win: FlagsWindow = globalThis.window): void {
	if (flagOn('video_sources', win)) facts += 1;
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
	if (!steps || asked !== facts) return;
	asks.forEach(([, ask], i) => {
		const key = JSON.stringify(ask);
		kept.delete(key);
		kept.set(key, steps[i]);
		readAgainst.set(steps[i], asked);
		const recheck = steps[i]?.recheck_in;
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
	const stale = steps !== undefined && readAgainst.get(steps) !== facts;
	if (stale || (lapse !== undefined && lapse <= now)) {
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

/** The soonest any of `steps` lapses, in seconds after it was given:
 *  the least `recheck_in` among them, or `null` when none says. */
export function lapseIn(steps: Record<string, Steps>): number | null {
	const secs = Object.values(steps)
		.map((one) => one.recheck_in)
		.filter((n): n is number => typeof n === 'number');
	return secs.length === 0 ? null : Math.min(...secs);
}
