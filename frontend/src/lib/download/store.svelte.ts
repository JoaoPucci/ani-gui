/**
 * Shared download state — a Svelte 5 rune store that lives outside any
 * single component so the topbar dock, the bottom progress strip, and
 * the per-download confirm modal all observe the same list.
 *
 * Lifecycle of a download item:
 *   1. `addPending(args)` returns the new id; status = "pending"
 *      (modal opened, awaiting user confirm).
 *   2. `markQueued(id)` flips to "queued" while the download waits for
 *      a slot (`$lib/download/queue`); `markActive(id)` flips to
 *      "active" once it has one and its SSE stream starts.
 *      `setProgress(id, line)` updates the latest progress line.
 *   3. `markDone(id, destDir)` flips to "done"; renderer can then
 *      offer "reveal in folder".
 *   4. `markError(id, message)` flips to "error".
 *   5. `dismiss(id)` removes the row.
 *
 * Active downloads also carry an `AbortController` so the topbar
 * dock's cancel button can abort the in-flight fetch — the SSE
 * connection closes, the backend's `kill_on_drop(true)` reaps the
 * downloader child.
 */

import { parseRange } from './range-progress';

export type DownloadStatus = 'pending' | 'queued' | 'active' | 'done' | 'error';

export interface DownloadItem {
	id: string;
	title: string;
	/** Episode arg as sent to the backend — `"5"` for single, `"5-12"` for range. */
	episode: string;
	mode: string;
	/** `mode` is not the audio chosen for the show, so the row names it. */
	otherAudio?: boolean;
	/** The show is one video: the row names no episode. */
	single?: boolean;
	quality: string;
	destDir: string;
	status: DownloadStatus;
	progress: string | null;
	error: string | null;
	startedAt: number;
	abort: AbortController | null;
	/** True when status flipped to "done" or "error" while the user
	 *  wasn't looking at the dock. Cleared the next time the dock
	 *  opens — drives the small completion badge on the topbar icon. */
	unseen: boolean;
	/** When the episode arg is `"M-N"`, the count of episodes in the
	 *  range — the bar and the dock read "Ep 5 of 12" (a range from
	 *  1) or "Ep 5 (2 of 3)" against it ($lib/download/range-progress).
	 *  Null for single-episode downloads. */
	rangeTotal: number | null;
	/** Last episode number seen in a `Playing episode N` line. The
	 *  backend's range loop emits those itself, before it resolves or
	 *  spawns anything — no tool prints them. Updated by setProgress as
	 *  lines arrive; null until the first one is parsed. */
	currentEp: number | null;
	/** Parsed from the latest progress line when it is one of the
	 *  backend's own `status.download.*` reports rather than tool
	 *  output. The backend sends stable keys — the sentence lives in
	 *  the message bundles — and the dock renders the translation.
	 *  Cleared when a later raw line supersedes the report, and for
	 *  the still-looking report by the first rate report too. */
	progressStatus: ProgressStatus | null;
	/** The download's speed in bytes a second, from the backend's
	 *  latest `status.download.rate` report; null until the first. A
	 *  rate report leaves the report the dock shows as it was, but for
	 *  the still-looking report, which it ends. */
	speed: number | null;
	/** The episodes a range skipped as no source has them, in the order
	 *  it reported them. */
	skipped?: string[];
}

/** One of the backend's own progress reports, as a stable key the UI
 *  translates. `path`, where present, follows the key after the first
 *  space and is kept verbatim — it names the user's file, whatever
 *  characters the title brought with it. For `included` it is the
 *  episode and the episode whose file holds it ({@link includedIn}),
 *  and for `missing` the episode and the episode whose file may hold
 *  it ({@link missingFrom}). */
export interface ProgressStatus {
	key: ProgressStatusKey;
	path: string | null;
}

export type ProgressStatusKey =
	| 'already_here'
	| 'abandoned_claim'
	| 'claim_pending'
	| 'repackage_retry'
	| 'retry_ffmpeg'
	| 'still_looking'
	| 'included'
	| 'missing'
	| 'unavailable';

const PROGRESS_STATUS_KEYS: readonly ProgressStatusKey[] = [
	'already_here',
	'abandoned_claim',
	'claim_pending',
	'repackage_retry',
	'retry_ffmpeg',
	'still_looking',
	'included',
	'missing',
	'unavailable'
];

/** The reports that explain an ended download — the last thing the
 *  backend says before `done` or `error`, and therefore the ones a
 *  terminal row renders. The retries are deliberately not here: a
 *  download that retried through ffmpeg and later failed for another
 *  reason did not fail because of the retry, and a finished row
 *  claiming "retrying" would be false. */
export function terminalReport(status: ProgressStatus | null): ProgressStatus | null {
	if (!status) return null;
	switch (status.key) {
		case 'already_here':
		case 'abandoned_claim':
		case 'claim_pending':
		case 'included':
		case 'missing':
			// A range that ends on an episode an earlier file holds, or
			// one that may be inside the file before it, ended by saying so.
			return status;
		case 'repackage_retry':
		case 'retry_ffmpeg':
		case 'still_looking':
		case 'unavailable':
			// An episode a range skipped is said by the list of every one
			// it skipped, not by the last report.
			return null;
	}
}

/** Recognize a backend progress report. Returns null for tool output
 *  and for `status.download.*` names this build does not know: an
 *  older frontend against a newer backend shows no report for such a
 *  line, rather than the line itself, which is not in the user's
 *  language. */
export function parseProgressStatus(line: string): ProgressStatus | null {
	const prefix = 'status.download.';
	if (!line.startsWith(prefix)) return null;
	const rest = line.slice(prefix.length);
	const space = rest.indexOf(' ');
	const name = space === -1 ? rest : rest.slice(0, space);
	const path = space === -1 ? null : rest.slice(space + 1);
	const key = PROGRESS_STATUS_KEYS.find((k) => k === name);
	if (!key) return null;
	return { key, path: path && path.length > 0 ? path : null };
}

/** The episode an `included` report names, and the episode whose file
 *  holds it: `status.download.included <episode> <first>`. Null for a
 *  report that does not read as two. */
export function includedIn(s: ProgressStatus): { episode: string; first: string } | null {
	const match = s.key === 'included' ? (s.path ?? '').match(/^(\S+) (\S+)$/) : null;
	return match ? { episode: match[1], first: match[2] } : null;
}

/** The episode a `missing` report names, and the episode whose file may
 *  hold it: `status.download.missing <episode> <first>`. Null for a
 *  report that does not read as two. */
export function missingFrom(s: ProgressStatus): { episode: string; first: string } | null {
	const match = s.key === 'missing' ? (s.path ?? '').match(/^(\S+) (\S+)$/) : null;
	return match ? { episode: match[1], first: match[2] } : null;
}

/** The episode an `unavailable` report names: `status.download.
 *  unavailable <episode>`. Null for a report that does not read as one. */
export function unavailableEpisode(s: ProgressStatus): string | null {
	const match = s.key === 'unavailable' ? (s.path ?? '').match(/^(\S+)$/) : null;
	return match ? match[1] : null;
}

/** The bytes a second a backend `status.download.rate N` report
 *  carries; null for any other line. */
export function parseRateReport(line: string): number | null {
	const match = line.match(/^status\.download\.rate (\d+)$/);
	return match ? Number.parseInt(match[1], 10) : null;
}

let nextId = 1;

class DownloadStore {
	items = $state<DownloadItem[]>([]);

	get active(): DownloadItem[] {
		return this.items.filter(
			(i) => i.status === 'pending' || i.status === 'queued' || i.status === 'active'
		);
	}
	get hasActive(): boolean {
		return this.active.length > 0;
	}
	/** Items the dock hasn't surfaced yet — drives the small completion
	 *  badge on the topbar download icon. Cleared by `markAllSeen()`. */
	get unseenCount(): number {
		return this.items.reduce((n, i) => n + (i.unseen ? 1 : 0), 0);
	}

	add(args: {
		title: string;
		episode: string;
		mode: string;
		quality: string;
		destDir: string;
		otherAudio?: boolean;
		single?: boolean;
	}): string {
		const id = `dl-${nextId++}`;
		// Parse `"M-N"` to compute the range size up front, which the
		// bar and the dock set each episode's place against.
		const range = parseRange(args.episode);
		const rangeTotal = range ? Math.max(1, range.last - range.first + 1) : null;
		this.items = [
			{
				id,
				title: args.title,
				episode: args.episode,
				mode: args.mode,
				otherAudio: args.otherAudio,
				single: args.single,
				quality: args.quality,
				destDir: args.destDir,
				status: 'pending',
				progress: null,
				error: null,
				startedAt: Date.now(),
				abort: null,
				unseen: false,
				rangeTotal,
				currentEp: null,
				progressStatus: null,
				speed: null
			},
			...this.items
		];
		return id;
	}

	/** Waiting for a slot. Carries the controller so a cancel reaches
	 *  it before it has started. */
	markQueued(id: string, abort: AbortController) {
		this.items = this.items.map((i) => (i.id === id ? { ...i, status: 'queued', abort } : i));
	}

	markActive(id: string, abort: AbortController) {
		this.items = this.items.map((i) =>
			i.id === id ? { ...i, status: 'active', abort, startedAt: Date.now() } : i
		);
	}

	setProgress(id: string, line: string) {
		// The backend's speed report, once a second while a tool runs:
		// it updates the speed, and the report the dock shows stays, but
		// for the still-looking report below.
		const speed = parseRateReport(line);
		if (speed !== null) {
			// A transfer under way ends the video sources' still-looking
			// line: nothing else replaces it before the download ends.
			this.items = this.items.map((i) =>
				i.id !== id
					? i
					: i.progressStatus?.key === 'still_looking'
						? { ...i, speed, progress: null, progressStatus: null }
						: { ...i, speed }
			);
			return;
		}
		// A range download emits `Playing episode N` before it resolves an
		// episode (except one the file before already holds, with the
		// video sources on). That line comes from the backend's own range
		// loop, not from yt-dlp or ffmpeg — it is a protocol line the orchestrator
		// mixes into the tool's stderr, so changing its shape means
		// changing `download_range.rs` and this parse together. Parsed so
		// the bar and the dock can show "Ep 5 of 12" or "Ep 5 (2 of 3)"
		// instead of the raw line.
		const match = line.match(/^Playing episode\s+(\d+(?:\.\d+)?)/i);
		const currentEp = match ? Number.parseFloat(match[1]) : null;
		const progressStatus = parseProgressStatus(line);
		// An episode a range skipped is kept for the row's last word.
		const skippedNow = progressStatus ? unavailableEpisode(progressStatus) : null;
		this.items = this.items.map((i) =>
			i.id === id
				? {
						...i,
						progress: line,
						currentEp: currentEp ?? i.currentEp,
						progressStatus,
						...(skippedNow ? { skipped: [...(i.skipped ?? []), skippedNow] } : {})
					}
				: i
		);
	}

	markDone(id: string, destDir: string) {
		this.items = this.items.map((i) =>
			i.id === id ? { ...i, status: 'done', destDir, abort: null, unseen: true } : i
		);
	}

	markError(id: string, message: string) {
		this.items = this.items.map((i) =>
			i.id === id ? { ...i, status: 'error', error: message, abort: null, unseen: true } : i
		);
	}

	/** Called when the dock opens — clears the unseen flag on every
	 *  done/errored item so the topbar dot fades. */
	markAllSeen() {
		if (this.items.every((i) => !i.unseen)) return;
		this.items = this.items.map((i) => (i.unseen ? { ...i, unseen: false } : i));
	}

	cancel(id: string) {
		const item = this.items.find((i) => i.id === id);
		if (!item) return;
		if (item.abort) item.abort.abort();
		// User-initiated cancel — drop the row immediately. The catch
		// handler in start.ts will fire after the abort signal
		// propagates, but markError's .map finds no item by id at
		// that point and the call is a no-op. (Prevents the row
		// briefly flashing the error/red state on cancel.)
		this.dismiss(id);
	}

	dismiss(id: string) {
		this.items = this.items.filter((i) => i.id !== id);
	}
}

export const downloadStore = new DownloadStore();
