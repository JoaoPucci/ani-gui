/**
 * The copy of a show the last play served, per show and audio, so the
 * pages' steps questions name the copy the viewer was watching
 * (`docs/sources.md`, "Where Continue and Next go across one").
 *
 * The copy a play is served may not be the one the viewer chose: a
 * named copy falls back to the numbered one when it has nothing, and
 * a play naming none may take another copy. The session says which
 * copy served (`version`, absent or `standard` for the numbered copy);
 * with the switch on, the player keeps it here beside the copy chosen
 * when that play was asked, which the page opening the player carries
 * (`chose=`), and Continue and the show page's Play name it while that
 * choice stands, the viewer's choice otherwise. With the switch off
 * nothing is kept or read.
 *
 * The copies live in local storage beside the copy choices
 * ($lib/versions/version-choice), with the same tolerances: a refused
 * or corrupt storage reads as nothing kept.
 */

import { defaultStorage, storedChoice, type ChoiceStorage } from './version-choice';
import { flagOn, type LaunchFlags } from '$lib/flags';

/** The window whose launch flags say whether the sources are on. */
type FlagsWindow = { aniGui?: { flags?: LaunchFlags } } | undefined;

/** How many show-and-audio entries are kept; the oldest go first. */
export const MAX_SERVED = 500;

const KEY = 'ani-gui.served-copies';

/** `[kitsuId, audio, copy, chosen, session]` entries, oldest write
 *  first: the copy served (`''` the numbered copy), the copy chosen at
 *  that play (`''` none) and the play's session (`''` when not said). */
type Entry = [string, string, string, string, string];
type Kept = Entry[];

const isKept = (e: unknown): e is Entry =>
	Array.isArray(e) && e.length === 5 && e.every((part) => typeof part === 'string');

function load(storage: ChoiceStorage | null): Kept {
	try {
		const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? '[]');
		return Array.isArray(parsed) ? parsed.filter(isKept) : [];
	} catch {
		return [];
	}
}

/** The copy chosen a kept copy stands by: the one the play was asked
 *  with when that is told, else the one chosen at the keep. */
function stamp(
	kitsuId: string,
	chosen: string | null | undefined,
	storage: ChoiceStorage | null
): string {
	return (chosen === undefined ? storedChoice(kitsuId, storage) : chosen) ?? '';
}

/** What the last play of `kitsuId` in `audio` was served in: a copy's
 *  name, `null` for the numbered copy, `undefined` when nothing is
 *  kept, when the copy chosen is not the one chosen at that play,
 *  whose plays may be served another, or in a launch `win` with the
 *  video sources off, which reads none. */
export function servedCopy(
	kitsuId: string,
	audio: string,
	storage: ChoiceStorage | null = defaultStorage(),
	win: FlagsWindow = globalThis.window
): string | null | undefined {
	if (!flagOn('video_sources', win)) return undefined;
	const kept = load(storage).find(([id, mode]) => id === kitsuId && mode === audio);
	if (kept === undefined || kept[3] !== (storedChoice(kitsuId, storage) ?? '')) return undefined;
	return kept[2] || null;
}

/** Keep that a play of `kitsuId` in `audio` was served in `copy`
 *  (`null` for the numbered copy), in a launch `win` with the video
 *  sources on; with them off nothing is kept. Whether it was kept. */
export function rememberServedCopy(
	kitsuId: string,
	audio: string,
	copy: string | null,
	storage: ChoiceStorage | null = defaultStorage(),
	win: FlagsWindow = globalThis.window,
	session = '',
	chosen?: string | null
): boolean {
	if (!kitsuId || !storage || !flagOn('video_sources', win)) return false;
	const kept = load(storage);
	const same = ([id, mode]: Entry) => id === kitsuId && mode === audio;
	if (session && kept.some((e) => same(e) && e[4] === session)) return false;
	const next: Kept = [
		...kept.filter((e) => !same(e)),
		[kitsuId, audio, copy ?? '', stamp(kitsuId, chosen, storage), session]
	];
	try {
		storage.setItem(KEY, JSON.stringify(next.slice(-MAX_SERVED)));
		return true;
	} catch {
		return false;
	}
}

/** {@link rememberServedCopy} for the play of `session`: the play
 *  kept last for that show and audio, opened again, keeps nothing more.
 *  Whether it was kept. */
export function rememberServedOnce(
	session: string,
	kitsuId: string,
	audio: string,
	copy: string | null,
	storage: ChoiceStorage | null = defaultStorage(),
	win: FlagsWindow = globalThis.window,
	chosen?: string | null
): boolean {
	return rememberServedCopy(kitsuId, audio, copy, storage, win, session, chosen);
}

/** The copy a steps question about `kitsuId` in `audio` names: the one
 *  its last play was served in, while the copy chosen at that play
 *  stands and the video sources are on ({@link servedCopy}), else the
 *  viewer's `chosen` copy. `undefined` names none, the numbered copy. */
export function askedCopy(
	kitsuId: string,
	audio: string | null,
	chosen: string | undefined,
	storage: ChoiceStorage | null = defaultStorage(),
	win: FlagsWindow = globalThis.window
): string | undefined {
	const served = audio === null ? undefined : servedCopy(kitsuId, audio, storage, win);
	return served === undefined ? chosen : (served ?? undefined);
}
