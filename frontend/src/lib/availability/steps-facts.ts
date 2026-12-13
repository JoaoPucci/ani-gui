/**
 * What the steps answers kept ($lib/availability/steps-kept) were read
 * against. With the video sources on, an answer rests on what the
 * sources keep too (a file found holding two episodes, one with nothing
 * at an episode), which a play, a hand-off or a download changes as it
 * asks them. Each one settling, answered or failed, is a new revision
 * ({@link sourcesAsked}), and an answer read against an older one is
 * not taken again. Split from the memo for the per-file complexity bar.
 */

import { flagOn } from '$lib/flags';
import type { Steps } from './steps';

/** A window and the launch flags it was opened with ($lib/flags). */
type FlagsWindow = Parameters<typeof flagOn>[1];

/** How many times a play or a download asked the video sources, with
 *  the switch on: what the answers kept were read against. */
let facts = 0;
/** What each answer kept was read against. */
const readAgainst = new WeakMap<Steps, number>();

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

/** The header every backend response says how many times what the
 *  steps read of the sources' keeping has changed in. */
export const FACTS_HEADER = 'x-ani-gui-facts';

/** A backend response said `said` in {@link FACTS_HEADER}. */
export function factsSeen(said: string | null | undefined): void {
	void said;
}

/** Whether an answer read against `asked` is read against what the
 *  sources keep now. */
export function current(asked: number): boolean {
	return asked === facts;
}

/** Note that `steps` was read against `asked`. */
export function readAt(steps: Steps, asked: number): void {
	readAgainst.set(steps, asked);
}

/** Whether `steps`, kept, was read before what the sources keep now. */
export function stale(steps: Steps | undefined): boolean {
	return steps !== undefined && readAgainst.get(steps) !== facts;
}
