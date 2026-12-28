/**
 * The audio (Sub or Dub) the viewer chose on a show, remembered per
 * show: every play, warm, download and hand-off of the show asks for
 * it, and its availability is read in it. A show never chosen on takes
 * the Settings value, which is only the default.
 *
 * The choices live in local storage beside the captions and version
 * choices (`./caption-choice.ts`, `$lib/versions/version-choice.ts`),
 * keyed the same way by Kitsu id and with the same tolerances: a
 * refused or corrupt storage reads as no choice and loses only the
 * choice.
 */

import { storeLocally } from '$lib/local-store';

export type AudioMode = 'sub' | 'dub';

export type AudioChoiceStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** How many shows' choices are kept; the oldest go first. */
export const MAX_AUDIO_CHOICES = 500;

const KEY = 'ani-gui.audio-choices';

/** `[kitsuId, mode]` entries, oldest write first. */
type Choices = [string, AudioMode][];

const isEntry = (c: unknown): c is [string, AudioMode] =>
	Array.isArray(c) && typeof c[0] === 'string' && (c[1] === 'sub' || c[1] === 'dub');

function load(storage: AudioChoiceStorage | null): Choices {
	try {
		const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? '[]');
		return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
	} catch {
		return [];
	}
}

export function defaultStorage(): AudioChoiceStorage | null {
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}

/** The audio chosen for the show, if one was. */
export function storedAudio(
	kitsuId: string,
	storage: AudioChoiceStorage | null = defaultStorage()
): AudioMode | undefined {
	return load(storage).find(([id]) => id === kitsuId)?.[1];
}

/** Remember `mode` for the show. Whether the storage took it. */
export function rememberAudio(
	kitsuId: string,
	mode: AudioMode,
	storage: AudioChoiceStorage | null = defaultStorage()
): boolean {
	if (!kitsuId || !storage) return false;
	const next: Choices = [...load(storage).filter(([id]) => id !== kitsuId), [kitsuId, mode]];
	return storeLocally(storage, KEY, JSON.stringify(next.slice(-MAX_AUDIO_CHOICES)));
}

/** Pick `mode` for the show, and answer what is in force after: the
 *  pick once the storage took it, else what was kept before. The
 *  player reads the choice back from storage, so the show page follows
 *  what is stored rather than a pick that was not kept. */
export function pickAudio(
	kitsuId: string,
	mode: AudioMode,
	storage: AudioChoiceStorage | null = defaultStorage()
): AudioMode | undefined {
	rememberAudio(kitsuId, mode, storage);
	return storedAudio(kitsuId, storage);
}

/** The audio a show plays in: its own choice, else `fallback`, the
 *  Settings default, or null for a page whose settings are not in. */
export function audioFor<F extends AudioMode | null>(
	kitsuId: string | null | undefined,
	fallback: F,
	storage: AudioChoiceStorage | null = defaultStorage()
): AudioMode | F {
	return (kitsuId ? storedAudio(kitsuId, storage) : undefined) ?? fallback;
}
