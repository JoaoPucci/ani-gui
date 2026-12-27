/**
 * Whether a list shows a show: when any audio has it.
 *
 * The signatures the next commits specify and fill in; no page reads
 * this module yet.
 */

import type { ReadOptions } from '$lib/api';

/** One audio's known verdicts, by Kitsu id. */
export type AudioVerdicts = Record<string, boolean>;

/** What is known of each audio of a list's shows. */
export interface KnownAudios {
	sub: AudioVerdicts;
	dub: AudioVerdicts;
}

/** The verdict a list draws a show by, from what is known of each of
 *  its audios. */
export function anyAudio(sub: boolean | undefined, _dub: boolean | undefined): boolean | undefined {
	void _dub;
	return sub;
}

/** The audio to ask about next for a show, or null when nothing more
 *  is asked. */
export function nextAudio(
	sub: boolean | undefined,
	_dub: boolean | undefined
): 'sub' | 'dub' | null {
	void _dub;
	return sub === undefined ? 'sub' : null;
}

/** Each show's list verdict, for the shows that have one. */
export function listVerdicts(_ids: readonly string[], known: KnownAudios): AudioVerdicts {
	void _ids;
	return { ...known.sub };
}

/** What is kept of each audio of the shows `ids`. */
export async function keptAudios(_ids: string[], _opts: ReadOptions = {}): Promise<KnownAudios> {
	void [_ids, _opts];
	return { sub: {}, dub: {} };
}
