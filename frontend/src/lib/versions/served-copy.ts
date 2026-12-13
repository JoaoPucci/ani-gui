/**
 * The copy of a show the last play served, per show and audio, so the
 * pages' steps questions name the copy the viewer was watching
 * (`docs/sources.md`, "Where Continue and Next go across one").
 *
 * The copy a play is served may not be the one the viewer chose: a
 * named copy falls back to the numbered one when it has nothing, and
 * a play naming none may take another copy. The session says which
 * copy served (`version`, absent for the numbered copy); the player
 * keeps it here, and Continue and the show page's Play name it, the
 * viewer's choice only while nothing is kept.
 *
 * Seam: keeps nothing yet, and names the choice.
 */

import type { ChoiceStorage } from './version-choice';

/** How many shows' served copies are kept; the oldest go first. */
export const MAX_SERVED = 500;

/** What the last play of `kitsuId` in `audio` was served in: a copy's
 *  name, `null` for the numbered copy, `undefined` when nothing is
 *  kept. */
export function servedCopy(
	kitsuId: string,
	audio: string,
	storage?: ChoiceStorage | null
): string | null | undefined {
	void kitsuId;
	void audio;
	void storage;
	return undefined;
}

/** Keep that a play of `kitsuId` in `audio` was served in `copy`
 *  (`null` for the numbered copy). Whether the storage took it. */
export function rememberServedCopy(
	kitsuId: string,
	audio: string,
	copy: string | null,
	storage?: ChoiceStorage | null
): boolean {
	void kitsuId;
	void audio;
	void copy;
	void storage;
	return false;
}

/** The copy a steps question about `kitsuId` in `audio` names: the one
 *  its last play was served in, else the viewer's `chosen` copy.
 *  `undefined` names none, the numbered copy. */
export function askedCopy(
	kitsuId: string,
	audio: string | null,
	chosen: string | undefined,
	storage?: ChoiceStorage | null
): string | undefined {
	void kitsuId;
	void audio;
	void storage;
	return chosen;
}
