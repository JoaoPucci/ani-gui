/**
 * What a page knows of whether each of its cards' shows can be
 * played, in the video sources' mode, where a card the sources say
 * cannot be played stays where it is instead of leaving the list.
 *
 * A verdict is `true` (playable in some audio) or `false` (no source
 * has it in any audio, $lib/availability/any-audio); a show with no
 * verdict is absent, and its card is drawn as any other.
 * The page reads a card's verdict through {@link verdictAttr}. How a
 * "no" is drawn is the page's to decide.
 */

import { writable, type Readable } from 'svelte/store';

/** Each show's verdict, by Kitsu id. */
export type Verdicts = Readonly<Record<string, boolean>>;

export interface CardVerdicts extends Readable<Verdicts> {
	/** Record `verdicts`. A show in `asked` with no verdict among them
	 *  is no longer known. */
	record(verdicts: Verdicts, asked?: readonly string[]): void;
}

export function createCardVerdicts(): CardVerdicts {
	const { subscribe, update } = writable<Verdicts>({});
	return {
		subscribe,
		record(verdicts, asked = []) {
			update((known) => {
				const next: Record<string, boolean> = { ...known };
				for (const id of asked) delete next[id];
				return { ...next, ...verdicts };
			});
		}
	};
}

/** A card's verdict as an attribute: `yes`, `no`, or nothing. */
export function verdictAttr(verdicts: Verdicts, id: string): 'yes' | 'no' | undefined {
	if (!(id in verdicts)) return undefined;
	return verdicts[id] ? 'yes' : 'no';
}
