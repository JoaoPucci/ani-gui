/**
 * The version of a show the viewer chose, and which versions a show
 * offers ("Versions of one pick" in `docs/title-resolution.md`).
 *
 * The provider lists some seasons twice — "… (Uncensored)" beside a
 * plain re-upload — and availability and play name both as versions
 * of one pick. The renderer remembers the version chosen per show,
 * keyed by its Kitsu id, and names it on every request that plays or
 * downloads the show. A request naming none plays the backend's
 * default, so nothing is stored until a choice is made. With the
 * video sources switched off that is the uncensored copy. With them
 * on it depends on the path a play takes: the copy the episode's
 * number plays through the sources ({@link unnamedCopy}), a guessed
 * Continue card's play included, and the uncensored copy through the
 * released path, which a play naming no Kitsu entry takes. So there,
 * every choice is named.
 *
 * Every choice is kept, whichever state the switch is in when it is
 * made: the switch is decided per launch, and the viewer's last pick
 * is the one a launch in either state plays. With the switch off, a
 * kept choice of the uncensored copy is read as naming none
 * ({@link storedChoice}).
 *
 * The choices live in local storage beside the kept watch positions
 * (`$lib/play/watch-position-storage.ts`), with the same tolerances:
 * a refused or corrupt storage reads as no choice and loses only the
 * choice.
 */

import { VERSION_KINDS, type VersionKind } from '$lib/api';
import { flagOn } from '$lib/flags';
import { unnamedCopy } from './version-offer';
import { storeLocally } from '$lib/local-store';

/** How many shows' choices are kept; the oldest go first. */
export const MAX_CHOICES = 500;

const KEY = 'ani-gui.version-choices';

export type ChoiceStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** `[kitsuId, kind]` entries, oldest write first. */
type Choices = [string, VersionKind][];

export function defaultStorage(): ChoiceStorage | null {
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}

const isChoice = (c: unknown): c is [string, VersionKind] =>
	Array.isArray(c) &&
	typeof c[0] === 'string' &&
	(VERSION_KINDS as readonly string[]).includes(c[1] as string);

function load(storage: ChoiceStorage | null): Choices {
	try {
		const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? '[]');
		return Array.isArray(parsed) ? parsed.filter(isChoice) : [];
	} catch {
		return [];
	}
}

/** The version chosen for the show, if one was — and so the version
 *  a request for it names; nothing leaves the backend's default. With
 *  the video sources switched off (read from `win`'s launch flags), a
 *  choice of the uncensored copy, which a request naming none plays,
 *  reads as nothing: a request naming it would warm and cache the same
 *  listing a second time under another key. The choice stays kept for
 *  a launch with them on. */
export function storedChoice(
	kitsuId: string,
	storage: ChoiceStorage | null = defaultStorage(),
	win: Parameters<typeof unnamedCopy>[0] = globalThis.window
): VersionKind | undefined {
	const kind = load(storage).find(([id]) => id === kitsuId)?.[1];
	return kind === 'uncensored' && !flagOn('video_sources', win) ? undefined : kind;
}

/** Remember `kind` for the show. Whether the storage took it; a page
 *  with no Kitsu id has nothing to remember it under. */
export function rememberChoice(
	kitsuId: string,
	kind: VersionKind,
	storage: ChoiceStorage | null = defaultStorage()
): boolean {
	if (!kitsuId || !storage) return false;
	const next: Choices = [...load(storage).filter(([id]) => id !== kitsuId), [kitsuId, kind]];
	return storeLocally(storage, KEY, JSON.stringify(next.slice(-MAX_CHOICES)));
}

/**
 * Apply the viewer's choice of `kind` for the show, and answer the
 * version requests for it name from now on ({@link storedChoice},
 * read in the switch state `win`'s launch flags hold). The choice is
 * kept in either state: with the video sources switched off, a choice
 * of the uncensored copy names none, and a launch with them on names
 * it. The answer is what the storage holds afterwards, as
 * {@link storedChoice} reads it: the play page reads the choice from
 * there, and a page playing a choice the storage refused would pair
 * its plays with that page's evictions and stamps naming another.
 */
export function applyChoice(
	kitsuId: string,
	kind: VersionKind,
	storage: ChoiceStorage | null = defaultStorage(),
	win: Parameters<typeof unnamedCopy>[0] = globalThis.window
): VersionKind | undefined {
	// A refusal leaves the choice the storage held; the answer reads that.
	rememberChoice(kitsuId, kind, storage);
	return storedChoice(kitsuId, storage, win);
}

export { selectedVersion, unnamedCopy, versionsInMode, versionsToOffer } from './version-offer';
