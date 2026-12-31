/**
 * Rendered copy for the backend's own download reports.
 *
 * The backend sends stable `status.download.*` keys on the progress
 * stream — the store parses them into a {@link ProgressStatus} — and
 * this module is where a key becomes the locale's sentence. It sits
 * beside the store rather than inside the dock so the mapping is
 * unit-testable on its own: the component stays a thin adapter that
 * hands items in and renders strings out.
 */

import { m } from '$lib/paraglide/messages';
import {
	includedIn,
	missingFrom,
	terminalReport,
	unavailableEpisode,
	type DownloadItem,
	type ProgressStatus
} from './store.svelte';

/** The translated sentence for one parsed report; `single` when the
 *  download is of a show of one video, whose sentence names no
 *  episode. */
export function reportText(s: ProgressStatus, single = false): string {
	switch (s.key) {
		case 'already_here':
			return single ? m.download_status_already_here_single() : m.download_status_already_here();
		case 'abandoned_claim':
			return m.download_status_abandoned_claim({ path: s.path ?? '' });
		case 'claim_pending':
			return m.download_status_claim_pending({ path: s.path ?? '' });
		case 'repackage_retry':
			return m.download_status_repackage_retry();
		case 'retry_ffmpeg':
			return m.download_status_retry_ffmpeg();
		case 'still_looking':
			return single ? m.download_status_still_looking_single() : m.download_status_still_looking();
		case 'included': {
			const named = includedIn(s);
			return named ? m.download_status_included(named) : (s.path ?? '');
		}
		case 'missing': {
			const named = missingFrom(s);
			return named ? m.download_status_missing_from(named) : (s.path ?? '');
		}
		case 'unavailable': {
			if (single) return m.download_status_unavailable_single();
			const episode = unavailableEpisode(s);
			return episode ? m.download_status_unavailable({ episode }) : (s.path ?? '');
		}
	}
}

/** Tooltip for an active row's progress bar: the translated report
 *  when the latest line is one, and none otherwise. A tool's own line
 *  is English whatever the locale, so the dock never shows it. */
export function progressTitle(item: DownloadItem): string {
	const s = item.progressStatus;
	return s ? reportText(s, item.single === true) : '';
}

/** What a finished or failed row still has to say, rendered visibly
 *  on the row. Only the reports that explain an ended download
 *  survive here — the store's classification — so a row that retried
 *  mid-flight and then failed for another reason does not claim the
 *  retry. */
export function terminalReportText(item: DownloadItem): string | null {
	const s = terminalReport(item.progressStatus);
	// Every episode a range skipped, once the range has ended, whether
	// it finished or failed.
	const ended = item.status === 'done' || item.status === 'error';
	const skipped = ended ? (item.skipped ?? []) : [];
	const said = [
		s ? reportText(s, item.single === true) : null,
		skipped.length > 0
			? m.download_status_skipped({ count: skipped.length, episodes: skipped.join(', ') })
			: null
	].filter((line): line is string => line !== null);
	return said.length > 0 ? said.join(' ') : null;
}
