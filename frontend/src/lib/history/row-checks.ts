/**
 * One Continue row's check, for Home's load
 * ($lib/history/continue-watching-loader): its probe, and with the
 * switch off what the backend kept for its show, read beside it
 * ($lib/history/kept-counts). Whichever answers first checks the row
 * (`settled`); a kept answer ends the probe (`stop`) and takes it out
 * of the queue. And when the load is done (`createDrain`).
 */

import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import type { ContinueWatchingLoaderDeps } from './continue-watching-loader';
import type { ProbeAnswered } from './row-probe';

/** One row's check. */
export interface RowJob {
	entry: HistoryEntry;
	match: KitsuAnimeRef;
	/** The row's place in the strip. */
	at: number;
	/** Checked, from its probe or from what was kept. */
	settled: boolean;
	/** Ends a probe made needless by what was kept. */
	stop: AbortController;
}

/** A row's check, not yet asked. */
export function rowJob(entry: HistoryEntry, match: KitsuAnimeRef, at: number): RowJob {
	return { entry, match, at, settled: false, stop: new AbortController() };
}

/** What a row's check reads of the load. */
export interface RowCheckLoad {
	deps: Pick<
		ContinueWatchingLoaderDeps,
		'shouldProbe' | 'onRowChecked' | 'onRowUnanswered' | 'onRowQueued'
	>;
	signal: AbortSignal;
	/** The audio the row is asked about in. */
	mode: (match: KitsuAnimeRef) => Promise<'sub' | 'dub'>;
	/** The row's card is handed its match and a count. */
	finalize: (job: RowJob, count: number, approximate: boolean) => void;
	/** The probes waiting to be sent. */
	queue: RowJob[];
	/** A probe was taken out of the queue unsent. */
	dequeued: () => void;
}

/** Whether the row's check is still wanted: not checked yet, and the
 *  row still about the show its load matched. */
export function wanted(job: RowJob, load: Pick<RowCheckLoad, 'deps'>): boolean {
	if (job.settled) return false;
	return !load.deps.shouldProbe || load.deps.shouldProbe(job.entry.id);
}

/** The row's probe answered: unless what was kept checked it first, the
 *  row is checked from it. A count the probe found is handed on
 *  (`finalize`); the page hears that the row was checked, or, for a
 *  probe the site gave no answer, that it was not (`onRowUnanswered`).
 *  Once the page is gone nobody waits on it. */
export function landProbe(
	job: RowJob,
	probe: { count: number | null; approximate: boolean; answered: ProbeAnswered },
	load: RowCheckLoad
): void {
	if (job.settled) return;
	job.settled = true;
	if (typeof probe.count === 'number') load.finalize(job, probe.count, probe.approximate);
	if (load.signal.aborted) return;
	const { deps } = load;
	if (probe.answered !== 'yes' && deps.onRowUnanswered)
		deps.onRowUnanswered(job.entry.id, probe.answered === 'failed');
	else deps.onRowChecked?.(job.entry.id, job.match);
}

/** What the backend kept for the row, read beside its probe: a row with
 *  a count or a miss kept is checked from it, its probe taken out of
 *  the queue, or ended if it was sent. With nothing kept, or no read
 *  (`readKept` omitted: the switch is on), the row waits for the site
 *  from now on (`onRowQueued`, at once when there is no read). */
export async function checkKept(
	job: RowJob,
	readKept: ContinueWatchingLoaderDeps['readKept'],
	load: RowCheckLoad
): Promise<void> {
	if (!readKept) return void load.deps.onRowQueued?.(job.entry.id);
	const kept = await readKept(job.match, await load.mode(job.match)).catch(() => null);
	// Its probe answered first, the page is gone, or the row is another
	// show's now: nothing more to say about it.
	if (load.signal.aborted || !wanted(job, load)) return;
	if (kept === null) return void load.deps.onRowQueued?.(job.entry.id);
	job.settled = true;
	job.stop.abort();
	const queued = load.queue.indexOf(job);
	if (queued >= 0) {
		load.queue.splice(queued, 1);
		load.dequeued();
	}
	if (typeof kept.count === 'number') load.finalize(job, kept.count, false);
	load.deps.onRowChecked?.(job.entry.id, job.match);
}

/** When a load is done: every row matched (`matched`), and nothing it
 *  counts (`add` … `done`) still out, its queue (`queued`) empty. */
export function createDrain(rows: number, queued: () => number) {
	let matchesLeft = rows;
	let pending = 0;
	let resolve!: () => void;
	const drained = new Promise<void>((r) => (resolve = r));
	const check = () => {
		if (matchesLeft === 0 && pending === 0 && queued() === 0) resolve();
	};
	return {
		drained,
		check,
		/** Whether every row's match has landed. */
		allMatched: () => matchesLeft === 0,
		matched: () => {
			matchesLeft--;
		},
		add: (n = 1) => {
			pending += n;
		},
		done: (n = 1) => {
			pending -= n;
			check();
		}
	};
}
