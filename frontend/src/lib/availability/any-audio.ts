/**
 * Whether a list shows a show: when any audio has it.
 *
 * The Settings audio is the audio a play starts in, not a reason to
 * leave a show out of a list or mark it "No video". A list asks the
 * audio most shows have first, subtitles, and the dub only once the
 * subtitles are known to be missing, so a list in either Settings
 * audio asks what a list in Sub asked before, apart from the shows
 * with no subtitles.
 *
 * What is known of each audio is kept per audio, as the backend keeps
 * it: `true`, `false`, or absent when not known.
 */

import { availabilityBatch, type ReadOptions } from '$lib/api';

/** One audio's known verdicts, by Kitsu id. */
export type AudioVerdicts = Record<string, boolean>;

/** What is known of each audio of a list's shows. */
export interface KnownAudios {
	sub: AudioVerdicts;
	dub: AudioVerdicts;
}

/** The verdict a list draws a show by, from what is known of each of
 *  its audios: yes when either has it, no when both are known not to,
 *  and not known otherwise. */
export function anyAudio(sub: boolean | undefined, dub: boolean | undefined): boolean | undefined {
	if (sub === true || dub === true) return true;
	if (sub === false && dub === false) return false;
	return undefined;
}

/** The audio to ask about next for a show, or null when nothing more
 *  is asked: subtitles while they are not known, the dub once the
 *  subtitles are known to be missing, and nothing once the show has a
 *  verdict. The dub is asked only when `dubMatters`, its answer able
 *  to change how the show is drawn: a list leaves out, or dims, only
 *  a finished show ($lib/availability/filter `unavailableMayHide`), so
 *  for any other a dub "yes" or "no" draws it the same. */
export function nextAudio(
	sub: boolean | undefined,
	dub: boolean | undefined,
	dubMatters = true
): 'sub' | 'dub' | null {
	if (anyAudio(sub, dub) !== undefined) return null;
	if (sub === undefined) return 'sub';
	return dubMatters ? 'dub' : null;
}

/** Each show's list verdict ({@link anyAudio}), for the shows that
 *  have one. */
export function listVerdicts(ids: readonly string[], known: KnownAudios): AudioVerdicts {
	const out: AudioVerdicts = {};
	for (const id of ids) {
		const verdict = anyAudio(known.sub[id], known.dub[id]);
		if (verdict !== undefined) out[id] = verdict;
	}
	return out;
}

/** What is kept of each audio of the shows `ids`, from the batch,
 *  which asks no site: the subtitles of every show, and the dub of
 *  every show the subtitles do not already show. Rejects when the
 *  subtitles' read fails, as the batch does; a dub read that fails
 *  leaves the dub not known, unless `opts`' signal has aborted. */
export async function keptAudios(ids: string[], opts: ReadOptions = {}): Promise<KnownAudios> {
	const sub = (await availabilityBatch(ids, 'sub', opts)).cached;
	const rest = ids.filter((id) => sub[id] !== true);
	if (rest.length === 0) return { sub, dub: {} };
	try {
		const dub = (await availabilityBatch(rest, 'dub', opts)).cached;
		return { sub, dub };
	} catch (e) {
		if (opts.signal?.aborted) throw e;
		return { sub, dub: {} };
	}
}
