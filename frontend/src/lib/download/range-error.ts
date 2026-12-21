/**
 * Validation for the Download confirm modal's Range inputs. Returns
 * null when the range is valid and a message for the inline error row
 * when it is not; the modal also disables Confirm while it is non-null.
 * Only Range mode is checked — This and All build their episode arg
 * from constants.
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

/** Whether the range is only wrong for reaching past the fallback cap of
 *  an unknown count: a count still being checked can make it right. */
export function waitsOnCount(input: RangeInput): boolean {
	if (input.maxEpisode || rangeError(input) === null) return false;
	return rangeError({ ...input, rangeMax: Infinity }) === null;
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
