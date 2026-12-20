/**
 * What the app already knows about the other audio of a show: for a
 * play that just failed with the episode verdict (the show was found
 * and this episode has no stream in the chosen audio), and for the
 * detail page's notice when the chosen audio has nothing.
 *
 * The episode-level answer decides whether the failure copy suggests
 * switching audio (see `describePlayFailure`); the show-level one
 * decides whether the notice names the other audio
 * ($lib/detail/unavailable-copy). Both are the backend's
 * (`POST /api/availability/other-audio`), which reads what the check
 * kept for the other audio, as the batch route serves it, and asks the
 * provider nothing, so neither ever starts a probe of its own.
 * Anything short of a kept answer is "unknown", and unknown claims
 * nothing.
 */

import { availabilityOtherAudio, type ReadOptions } from '$lib/api';
import type { OtherAudio as OtherAudioAnswer, OtherAudioAsk } from '$lib/availability/steps';
import {
	describePlayFailure,
	isEpisodeUnavailable,
	type OtherAudio,
	type PlayFailureContext
} from './error-copy';

/** The play that failed: the show's Kitsu id, the audio it asked
 *  for, and its episode — `null` when the surface cannot name one
 *  (a range download), which leaves the answer unknown. */
export interface OtherAudioQuery {
	kitsuId: string | null | undefined;
	mode: string;
	episode: number | null;
}

/** The backend's read of the other audio ($lib/api `availabilityOtherAudio`). */
export type OtherAudioRead = (ask: OtherAudioAsk, opts?: ReadOptions) => Promise<OtherAudioAnswer>;

/** How long a failure surface waits on the cache before showing its
 *  message without the answer. The lookup is a local read; the longest
 *  it waits on is the launch's flags, three seconds at most (backend
 *  `flags::store::SETTLE_LIMIT`), which the route reads the mode
 *  behind. The lookup follows an answer that read the mode already
 *  (the play's, or the availability check's), so the flags are decided
 *  by then and that wait is not spent; this outlasts it all the same,
 *  as the steps question's bound does ($lib/availability/steps-ask
 *  `STEPS_TIMEOUT_MS`), and bounds a sidecar that stopped answering. */
const LOOKUP_TIMEOUT_MS = 5000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => resolve(null), ms);
		p.then(
			(v) => {
				clearTimeout(timer);
				resolve(v);
			},
			(err: unknown) => {
				clearTimeout(timer);
				reject(err instanceof Error ? err : new Error(String(err)));
			}
		);
	});
}

/** The backend's answer for the other audio of `kitsuId`'s show and
 *  `episode`, or `null` when there is no id, or the read failed,
 *  stalled or answered something it does not say. */
async function readOtherAudio(
	kitsuId: string | null | undefined,
	mode: string,
	episode: number | null,
	read: OtherAudioRead
): Promise<OtherAudioAnswer | null> {
	if (!kitsuId) return null;
	try {
		const res = await withTimeout(read({ kitsu_id: kitsuId, mode, episode }), LOOKUP_TIMEOUT_MS);
		return res === null ? null : { show: said(res.show), episode: said(res.episode) };
	} catch {
		return null;
	}
}

/** A claim the answer makes, or unknown for anything else. */
function said(v: unknown): OtherAudio {
	return typeof v === 'boolean' ? v : null;
}

/** What is known of the other audio of `q`'s show and episode. `true`
 *  only on evidence for the episode: the other audio's kept answer is
 *  positive and its count covers it. `false` when that answer says the
 *  other audio has nothing, or its count stops short of the episode —
 *  the other audio's pages gate episodes by that count, so the episode
 *  would be disabled there. `null` otherwise: no answer, a positive
 *  one without a count, no episode named (a range download), a
 *  fractional extra, or a read that failed or stalled. The rule is
 *  the backend's (`offer/resume.rs` `other_audio`). */
export async function lookupOtherAudio(
	q: OtherAudioQuery,
	read: OtherAudioRead = availabilityOtherAudio
): Promise<OtherAudio> {
	return (await readOtherAudio(q.kitsuId, q.mode, q.episode, read))?.episode ?? null;
}

/** What is known of whether the other audio carries the show at all —
 *  for a claim about the title, not an episode: `true` on a positive
 *  answer unless its count is zero, `false` when the other audio has
 *  nothing, `null` otherwise, a failed or stalled read included. */
export async function lookupOtherAudioShow(
	q: { kitsuId: string | null | undefined; mode: string },
	read: OtherAudioRead = availabilityOtherAudio
): Promise<OtherAudio> {
	return (await readOtherAudio(q.kitsuId, q.mode, null, read))?.show ?? null;
}

/** `lookupOtherAudio`, asked only for the episode verdict — the one
 *  failure whose copy depends on it. Every other failure answers
 *  unknown without a request. */
export function otherAudioForFailure(
	e: unknown,
	q: OtherAudioQuery,
	read: OtherAudioRead = availabilityOtherAudio
): Promise<OtherAudio> {
	return isEpisodeUnavailable(e) ? lookupOtherAudio(q, read) : Promise.resolve(null);
}

/** The failure copy for a play surface, with the other audio's
 *  answer looked up from the cache. `opts` carries the surface's own
 *  catalogue-miss phrasing, if any. */
export async function describePlayFailureFromCache(
	e: unknown,
	q: OtherAudioQuery,
	opts: Omit<PlayFailureContext, 'otherAudio'> = {},
	read: OtherAudioRead = availabilityOtherAudio
): Promise<string> {
	const otherAudio = await otherAudioForFailure(e, q, read);
	return describePlayFailure(e, { ...opts, otherAudio });
}
