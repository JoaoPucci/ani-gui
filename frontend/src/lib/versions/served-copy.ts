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
 * The copies live in local storage beside the copy choices
 * ($lib/versions/version-choice), with the same tolerances: a refused
 * or corrupt storage reads as nothing kept.
 */

import type { ChoiceStorage } from './version-choice';
import type { LaunchFlags } from '$lib/flags';

/** The window whose launch flags say whether the sources are on. */
type FlagsWindow = { aniGui?: { flags?: LaunchFlags } } | undefined;

/** How many shows' served copies are kept; the oldest go first. */
export const MAX_SERVED = 500;

const KEY = 'ani-gui.served-copies';

/** `[kitsuId, audio, copy]` entries, oldest write first; `''` is the
 *  numbered copy. */
type Kept = [string, string, string][];

function defaultStorage(): ChoiceStorage | null {
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}

const isKept = (e: unknown): e is [string, string, string] =>
	Array.isArray(e) && e.length === 3 && e.every((part) => typeof part === 'string');

function load(storage: ChoiceStorage | null): Kept {
	try {
		const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? '[]');
		return Array.isArray(parsed) ? parsed.filter(isKept) : [];
	} catch {
		return [];
	}
}

/** What the last play of `kitsuId` in `audio` was served in: a copy's
 *  name, `null` for the numbered copy, `undefined` when nothing is
 *  kept. */
export function servedCopy(
	kitsuId: string,
	audio: string,
	storage: ChoiceStorage | null = defaultStorage()
): string | null | undefined {
	const kept = load(storage).find(([id, mode]) => id === kitsuId && mode === audio);
	return kept === undefined ? undefined : kept[2] || null;
}

/** Keep that a play of `kitsuId` in `audio` was served in `copy`
 *  (`null` for the numbered copy). Whether the storage took it. */
export function rememberServedCopy(
	kitsuId: string,
	audio: string,
	copy: string | null,
	storage: ChoiceStorage | null = defaultStorage(),
	win: FlagsWindow = globalThis.window
): boolean {
	void win;
	if (!kitsuId || !storage) return false;
	const others = load(storage).filter(([id, mode]) => !(id === kitsuId && mode === audio));
	const next: Kept = [...others, [kitsuId, audio, copy ?? '']];
	try {
		storage.setItem(KEY, JSON.stringify(next.slice(-MAX_SERVED)));
		return true;
	} catch {
		return false;
	}
}

/** The copy a steps question about `kitsuId` in `audio` names: the one
 *  its last play was served in, else the viewer's `chosen` copy.
 *  `undefined` names none, the numbered copy. */
export function askedCopy(
	kitsuId: string,
	audio: string | null,
	chosen: string | undefined,
	storage: ChoiceStorage | null = defaultStorage(),
	win: FlagsWindow = globalThis.window
): string | undefined {
	void win;
	const served = audio === null ? undefined : servedCopy(kitsuId, audio, storage);
	return served === undefined ? chosen : (served ?? undefined);
}
