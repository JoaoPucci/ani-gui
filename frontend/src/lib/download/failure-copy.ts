/**
 * Dock copy for the download failures that mean something different
 * in a download than describeError's general sentence says:
 *
 *   - `transfer_timeout`: the transfer running past its ceiling (an
 *     hour, or a paced run's own), including a wait for the lane or for
 *     another download of the same file. A resolve that timed out is `timeout` and never
 *     reaches here: start.ts words it as the play page does, since
 *     nothing was transferred
 *   - `io`: the destination folder refusing the file
 *   - `config`: no download folder set and no default to fall back to
 *   - `scraper`: the download tool exiting non-zero, or (with the key
 *     `error.download.tool_spawn_failed`) not starting at all, or (with
 *     `error.download.tool_lost`) getting out of the app's hold once
 *     running, which is not the download folder's doing
 *
 * Every other kind gets describeError's sentence.
 */

import { m } from '$lib/paraglide/messages';
import { describeError } from '$lib/play/describe-error';

const COPY_BY_KIND: Readonly<Record<string, () => string>> = {
	transfer_timeout: m.download_failure_timeout,
	io: m.download_failure_write,
	config: m.download_failure_no_folder,
	scraper: m.download_failure_tool
};

/** `single`: the show is one video, so the sentence names no episode. */
export function describeDownloadFailure(e: unknown, single = false): string {
	const obj = typeof e === 'object' && e !== null ? (e as Record<string, unknown>) : null;
	const kind = obj?.kind;
	// The download-tool variant carries the spawn key when the tool was
	// found but could not be started at all.
	if (kind === 'scraper' && obj?.key === 'error.download.tool_spawn_failed') {
		return m.download_failure_tool_spawn();
	}
	if (kind === 'scraper' && obj?.key === 'error.download.tool_lost') {
		return m.download_failure_tool_lost();
	}
	if (typeof kind === 'string' && Object.hasOwn(COPY_BY_KIND, kind)) return COPY_BY_KIND[kind]();
	return describeError(e, { single });
}
