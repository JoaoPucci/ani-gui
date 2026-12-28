// A fake of the backend's steps and other-audio reads, for the
// renderer's tests: the unit tests' injected askers and the acceptance
// tests' fake routes answer as the backend does, so a scenario reads
// the same as it would against the app.
//
// Each answers as its Rust counterpart, whose own tests hold the rule:
// - `fakeSteps`: offer/steps.rs `steps`, with offer/resume.rs's rules,
//   and offer/steps_joined.rs's step past a file the ask says covers
//   more (no file kept as joined, no hole noted: the fake keeps none).
//   Both are held to the shared vectors (tests/fixtures/steps), the
//   renderer's own cases from when it worked this out itself.
// - `fakeOtherAudio`: offer/steps.rs `OtherAudioAsk::answer` over the
//   batch read's answer, with offer/resume.rs `other_audio`.

import type { AvailabilityBatchResponse, ReadOptions } from '../lib/api';
import type { OtherAudio, OtherAudioAsk, Step, Steps, StepsAsk } from '../lib/availability/steps';

const DOWNLOAD_FALLBACK_END = 10;

// The space Rust's `str::trim` takes from a tag: Unicode's White_Space,
// which holds U+0085 and not the byte-order mark (`Number` trims the
// mark and keeps U+0085).
const SPACE =
	'[\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
const TRIM = new RegExp(`^${SPACE}+|${SPACE}+$`, 'g');
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** A listed extra's tag as the backend reads it (offer/resume_number.rs
 *  `named_episode`): a decimal numeral once Unicode's space is trimmed,
 *  so `0x10` or a number in a byte-order mark names no episode, by
 *  decision, where v0.19.0's `Number` read one. */
function tagNumber(tag: string): number {
	const text = tag.replace(TRIM, '');
	return DECIMAL.test(text) ? Number(text) : NaN;
}

function siblings(extra: number, extras: readonly number[]): number[] {
	const anchor = Math.floor(extra);
	return extras.filter((e) => !Number.isInteger(e) && Math.floor(e) === anchor);
}

function next(episode: number, extras: readonly number[]): number {
	if (Number.isInteger(episode)) return episode + 1;
	const after = siblings(episode, extras).filter((e) => e > episode);
	return after.length > 0 ? Math.min(...after) : Math.ceil(episode);
}

function previous(episode: number, extras: readonly number[]): number {
	if (Number.isInteger(episode)) return episode - 1;
	const before = siblings(episode, extras).filter((e) => e < episode);
	return before.length > 0 ? Math.max(...before) : Math.floor(episode);
}

function resume(last: number | null, cap: number | null, partWay: boolean): number {
	if (last === null || !Number.isFinite(last) || last <= 0) return 1;
	if (partWay) return last;
	const after = next(last, []);
	return cap !== null && after > cap ? last : after;
}

/** Where the viewer `ask` describes goes (offer/steps.rs `steps`). */
export function fakeStep(ask: StepsAsk): Steps {
	const cap = ask.cap ?? null;
	const extras = (ask.extras ?? []).map(tagNumber).filter((n) => Number.isFinite(n) && n > 0);
	const out: Steps = {
		resume: {
			episode: resume(ask.last_watched ?? null, cap, ask.left_part_way === true)
		},
		download: { from: 1, to: Math.max(1, ask.download_max ?? DOWNLOAD_FALLBACK_END) }
	};
	const playing = ask.playing ?? null;
	if (playing !== null) {
		const back = previous(playing, extras);
		// A file the play said holds the episodes after the one playing
		// too is stepped past (offer/steps_joined.rs, with nothing kept).
		const covers = ask.covers ?? null;
		const on =
			covers !== null && Number.isInteger(playing) && covers > playing
				? covers + 1
				: next(playing, extras);
		const step = (episode: number, open: boolean): Step => ({ episode, open });
		out.around = {
			previous: step(back, back >= 1),
			next: step(on, cap === null || on <= cap || extras.includes(on))
		};
	}
	return out;
}

/** `POST /api/availability/steps`: one answer per ask, in order. */
export function fakeSteps(asks: readonly StepsAsk[]): Steps[] {
	return asks.map(fakeStep);
}

/** An asker of the steps route answering as the backend does. */
export const askFakeSteps = (asks: StepsAsk[]): Promise<Steps[]> =>
	Promise.resolve(fakeSteps(asks));

/** The other audio's batch read (`kitsu_ids`, `mode`) an ask makes. */
export function otherAudioBatch(ask: OtherAudioAsk): { kitsu_ids: string[]; mode: string } {
	return {
		kitsu_ids: ask.kitsu_id ? [ask.kitsu_id] : [],
		mode: ask.mode === 'dub' ? 'sub' : 'dub'
	};
}

/** What `kept`, the other audio's batch answer, says of the show and
 *  the episode `ask` names (`OtherAudioAsk::answer`). */
export function fakeOtherAudio(ask: OtherAudioAsk, kept: AvailabilityBatchResponse): OtherAudio {
	const available = ask.kitsu_id ? kept?.cached?.[ask.kitsu_id] : undefined;
	if (typeof available !== 'boolean') return { show: null, episode: null };
	if (!available) return { show: false, episode: false };
	const count = kept?.playable_episode_counts?.[ask.kitsu_id];
	const counted = typeof count === 'number' ? count : null;
	const episode = ask.episode ?? null;
	return {
		show: counted === 0 ? null : true,
		episode:
			counted === null || episode === null || !Number.isInteger(episode) ? null : episode <= counted
	};
}

/** The other-audio route over a batch read: what the backend answers
 *  when its batch read answers as `batch` does. `batch` is handed the
 *  read's options only when the route was. */
export function otherAudioThrough(
	batch: (ids: string[], mode: string, opts?: ReadOptions) => Promise<AvailabilityBatchResponse>
): (ask: OtherAudioAsk, opts?: ReadOptions) => Promise<OtherAudio> {
	return async (ask, opts) => {
		const read = otherAudioBatch(ask);
		const kept = await (opts === undefined
			? batch(read.kitsu_ids, read.mode)
			: batch(read.kitsu_ids, read.mode, opts));
		return fakeOtherAudio(ask, kept);
	};
}
