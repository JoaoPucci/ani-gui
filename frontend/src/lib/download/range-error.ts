/**
 * Validation for the Download confirm modal's Range inputs. Returns
 * null when the range is valid and a message for the inline error row
 * when it is not; the modal also disables Confirm while it is non-null.
 * Only Range mode is checked — This and All build their episode arg
 * from constants. `inputsInvalid` says which of the two inputs the
 * modal marks wrong.
 *
 * `rangeMax` is the highest episode the range may reach: the show's
 * known episode count, or the modal's fallback cap when the count is
 * unknown (`maxEpisode` null).
 */

import { m } from '$lib/paraglide/messages';

export interface RangeInput {
	mode: 'this' | 'all' | 'range';
	/** Null for an empty input. */
	startEp: number | null;
	endEp: number | null;
	rangeMax: number;
	maxEpisode: number | null;
}

/** Whether the range is only wrong for reaching past the last episode
 *  known, or the fallback cap while none is: a count that can still move
 *  can make it right. */
export function waitsOnCount(input: RangeInput): boolean {
	return rangeError(input) !== null && rangeError({ ...input, rangeMax: Infinity }) === null;
}

export function rangeError(input: RangeInput): string | null {
	const { mode, startEp, endEp, rangeMax, maxEpisode } = input;
	if (mode !== 'range') return null;
	if (startEp === null || endEp === null || !Number.isFinite(startEp) || !Number.isFinite(endEp)) {
		return m.download_range_error_not_a_number();
	}
	const s = Math.floor(startEp);
	const e = Math.floor(endEp);
	if (s < 1 || e < 1) return m.download_range_error_below_one();
	if (s > rangeMax) {
		return maxEpisode
			? m.download_range_error_start_over_max({ max: String(maxEpisode) })
			: m.download_range_error_over_cap({ max: String(rangeMax) });
	}
	if (e > rangeMax) {
		return maxEpisode
			? m.download_range_error_end_over_max({ max: String(maxEpisode) })
			: m.download_range_error_over_cap({ max: String(rangeMax) });
	}
	if (e < s) return m.download_range_error_end_before_start();
	return null;
}

/** What else decides whether Range's inputs are marked. */
export interface InputsMarked extends RangeInput {
	/** What the dialog names is still being checked. */
	waiting: boolean;
	/** The download starts nothing whatever the range. */
	none: boolean;
}

/** Which of Range's inputs the dialog marks wrong: neither outside
 *  Range, while what it names is being checked, or when it starts
 *  nothing; else one empty, not a number, below 1 or past `rangeMax`,
 *  and an end before the start. */
export function inputsInvalid(input: InputsMarked): { start: boolean; end: boolean } {
	const { mode, startEp, endEp, rangeMax, waiting, none } = input;
	if (mode !== 'range' || waiting || none) return { start: false, end: false };
	const wrong = (value: number) =>
		!Number.isFinite(value) || Math.floor(value) < 1 || Math.floor(value) > rangeMax;
	return {
		start: startEp === null || wrong(startEp),
		end: endEp === null || wrong(endEp) || Math.floor(endEp) < Math.floor(Number(startEp))
	};
}
