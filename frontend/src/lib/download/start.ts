/**
 * Glue between the download api wrapper and the shared download
 * store. Single entry point used by the confirm modal: `startDownload`
 * adds a row, opens the SSE, and feeds progress / final / error
 * events into the store. Returns the new id so callers can show a
 * targeted toast / focus the dock row.
 */

import { downloadStream, type DownloadArgs } from '$lib/api';
import { describeDownloadFailure } from './failure-copy';
import { describePlayFailure, describeRateLimit } from '$lib/play/error-copy';
import { describePlayFailureFromCache } from '$lib/play/other-audio';
import { wordedOrPlain } from '$lib/play/play-settle';
import { settleOnThrow } from '$lib/settle-on-throw';
import { downloadStore } from './store.svelte';
import { downloadQueue } from './queue';
import { downloadFailureStore } from './failure-store.svelte';

/** Typed-error payload shape coming off the SSE error event from
 *  the backend — see api/mod.rs's serde_json::to_value(&AniError)
 *  + injected `key`. The `kind` discriminator lets the catch
 *  handler route specific failures (today: ffmpeg_missing) to the
 *  blocking modal instead of the dock's per-row tooltip. */
function isFfmpegMissingPayload(e: unknown): boolean {
	return payloadKind(e) === 'ffmpeg_missing';
}

/** The `kind` discriminator of a typed-error payload, or null for
 *  anything that is not one. */
function payloadKind(e: unknown): string | null {
	if (typeof e !== 'object' || e === null || !('kind' in e)) return null;
	const kind = (e as { kind: unknown }).kind;
	return typeof kind === 'string' ? kind : null;
}

/** The episode a download names, or `null` for a range ("5-12"),
 *  which does not say which of its episodes failed. */
function singleEpisode(episode: string): number | null {
	return /^\d+$/.test(episode.trim()) ? Number(episode.trim()) : null;
}

/** `otherAudio`: the download is in the other audio than the one chosen
 *  for the show, which its row in the downloads panel names. `single`:
 *  the show is one video, so a failure names no episode. */
export function startDownload(
	args: DownloadArgs & { destDir: string; otherAudio?: boolean; single?: boolean }
): string {
	const id = downloadStore.add({
		title: args.title,
		episode: args.episode,
		mode: args.mode,
		quality: args.quality ?? 'best',
		destDir: args.destDir,
		otherAudio: args.otherAudio,
		single: args.single
	});

	const ctrl = new AbortController();
	// Queued until the queue gives it a slot — at once when one is free.
	downloadStore.markQueued(id, ctrl);

	void downloadQueue
		.run(() => downloadStream(args, (p) => downloadStore.setProgress(id, p.line), ctrl.signal), {
			signal: ctrl.signal,
			onStart: () => downloadStore.markActive(id, ctrl)
		})
		.then((resp) => downloadStore.markDone(id, resp.dest_dir))
		// Nobody holds the download's promise: a step of its failure
		// handling that throws marks the row failed, worded for the
		// download's own error, rather than leave it spinning. Logged once.
		.catch((e: unknown) =>
			settleOnThrow(
				'download: the failure could not be settled',
				() => settleFailure(id, args, e, args.single === true),
				() => downloadStore.markError(id, describeDownloadFailure(e, args.single === true))
			)
		);

	return id;
}

/** Put download `id`'s failure `e` where it belongs: the install
 *  notice for a missing ffmpeg, else the dock row, worded for its kind. */
async function settleFailure(
	id: string,
	args: DownloadArgs,
	e: unknown,
	single: boolean
): Promise<void> {
	// ffmpeg_missing is a blocking install-required failure —
	// route it to the layout-level modal and clear the dock
	// row so the user sees one clear surface instead of the
	// bare "!" tooltip + a hidden modal.
	if (isFfmpegMissingPayload(e)) {
		downloadFailureStore.show({ kind: 'ffmpeg_missing' });
		downloadStore.dismiss(id);
		return;
	}
	// A throttled resolve carries the upstream's own wait —
	// show the shared busy-source copy in the dock row instead
	// of discarding retry_after_secs into the generic copy.
	const rateLimited = describeRateLimit(e);
	if (rateLimited !== null) {
		downloadStore.markError(id, rateLimited);
		return;
	}
	// The episode verdict — the show is there, this episode is
	// not — is a unit variant with no message; the dock row
	// carries the same copy the play page shows for it. A
	// catalogue miss, every upstream status, a provider answer
	// this version could not read and a provider that did not
	// answer in time likewise read as they do on the play page:
	// the download walks the same provider. (Its own parse
	// failure, a stream address that is not http(s), is one more
	// answer this version could not read.) A `timeout` is only
	// ever the resolve —
	// the transfer's own deadline is `transfer_timeout` — so it
	// names the source, not a download that was cut off.
	// (`scraper` does not: in a download it is the download tool
	// failing, not the provider.)
	const kind = payloadKind(e);
	if (kind === 'episode_unavailable') {
		// Whether the row suggests the other audio is the
		// availability cache's call, as on the play page. The
		// verdict is said even when that lookup throws.
		const message = await wordedOrPlain(
			() =>
				describePlayFailureFromCache(
					e,
					{
						kitsuId: args.kitsu_id,
						mode: args.mode,
						episode: singleEpisode(args.episode)
					},
					{ single }
				),
			() => describePlayFailure(e, { otherAudio: null, single })
		);
		downloadStore.markError(id, message);
		return;
	}
	// An episode that cannot be played now, or has no dub, reads as the
	// key's own sentence, as on the play page: for a show of one video,
	// the sentence that names no episode.
	if (
		kind === 'no_results' ||
		kind === 'upstream' ||
		kind === 'parse_failed' ||
		kind === 'timeout' ||
		(single && (kind === 'not_playable_now' || kind === 'no_dub'))
	) {
		downloadStore.markError(id, describePlayFailure(e, { otherAudio: null, single }));
		return;
	}
	// Everything else: the sentence for its kind, worded for a
	// download where the kind means something download-specific.
	// A thrown Error's message and a payload's detail are internal
	// text, not dock copy.
	downloadStore.markError(id, describeDownloadFailure(e, single));
}
