/**
 * What the steps answers kept ($lib/availability/steps-kept) were read
 * against. With the video sources on, an answer rests on what the
 * sources keep too (a file found holding two episodes, one with nothing
 * at an episode), which a play, a hand-off or a download changes as it
 * asks them. Each one settling, answered or failed, is a new revision
 * ({@link sourcesAsked}), and so is a backend response saying what it
 * keeps changed, whatever changed it ({@link factsSeen}). An answer
 * read against an older revision is not taken again. Split from the
 * memo for the per-file complexity bar.
 */

import { flagOn } from '$lib/flags';
import type { Steps } from './steps';

/** A window and the launch flags it was opened with ($lib/flags). */
type FlagsWindow = Parameters<typeof flagOn>[1];

/** How many times a play or a download asked the video sources, with
 *  the switch on, or the backend said what they keep changed: what
 *  the answers kept were read against. */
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

/** The header every backend response the gate lets through says how
 *  many times what the steps read of the sources' keeping has changed
 *  in. */
export const FACTS_HEADER = 'x-ani-gui-facts';

/** The count the backend said last, if it said one. */
let backendSaid: string | undefined;

/** A backend response said `said` in {@link FACTS_HEADER}: a count
 *  other than the one it said last, a lower one included (a backend
 *  started again), is a change, whatever wrote it (a card's check, the
 *  warm behind a list, a check refilled after its answer), and no
 *  answer kept before it is taken again. The first count said is
 *  where the renderer starts. */
export function factsSeen(said: string | null | undefined): void {
	if (said === null || said === undefined) return;
	if (backendSaid !== undefined && said !== backendSaid) facts += 1;
	backendSaid = said;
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
