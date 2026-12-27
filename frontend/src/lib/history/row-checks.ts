/**
 * One Continue row's check, for Home's load
 * ($lib/history/continue-watching-loader): its probe, and with the
 * switch off what the backend kept for its show, read beside it
 * ($lib/history/kept-counts). Whichever answers first checks the row
 * (`settled`); a kept answer ends the probe (`stop`) and takes it out
 * of the queue.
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
	/** Settled, from its probe (answered or not) or from what was kept. */
	settled: boolean;
	/** Said to be checked: its probe answered, or what was kept landed. */
	checked: boolean;
	/** Ends a probe made needless by what was kept. */
	stop: AbortController;
}

/** A row's check, not yet asked. */
export function rowJob(entry: HistoryEntry, match: KitsuAnimeRef, at: number): RowJob {
	return { entry, match, at, settled: false, checked: false, stop: new AbortController() };
}

/** What a row's check reads of the load. */
export interface RowCheckLoad {
	deps: Pick<
		ContinueWatchingLoaderDeps,
		'shouldProbe' | 'onRowChecked' | 'onRowUnanswered' | 'onRowQueued' | 'holdKept'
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
		return deps.onRowUnanswered(job.entry.id, probe.answered === 'failed');
	job.checked = true;
	deps.onRowChecked?.(job.entry.id, job.match);
}

/** What the backend kept for the row, read beside its probe: a row with
 *  a count or a miss kept is checked from it, its probe taken out of
 *  the queue, or ended if it was sent. With `holdKept` (the switch on),
 *  the page is handed a way to do that later instead (`keptLands`), and
 *  the row waits for the site as one with nothing kept does. With
 *  nothing kept, or no read, the row waits for the site from now on
 *  (`onRowQueued`, at once when there is no read). */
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
	const hold = load.deps.holdKept;
	if (!hold) return landKept(job, kept, load);
	hold(job.entry.id, () => keptLands(job, kept, load));
	load.deps.onRowQueued?.(job.entry.id);
}

/** The row is checked from what was kept, unless it was checked
 *  already, the page is gone, or the row is another show's now: its
 *  probe ended, or taken out of the queue. Whether it was. A probe the
 *  site gave no answer leaves the row to this. */
function keptLands(job: RowJob, kept: { count: number | null }, load: RowCheckLoad): boolean {
	const { shouldProbe } = load.deps;
	if (load.signal.aborted || job.checked || (shouldProbe && !shouldProbe(job.entry.id)))
		return false;
	landKept(job, kept, load);
	return true;
}

function landKept(job: RowJob, kept: { count: number | null }, load: RowCheckLoad): void {
	job.settled = true;
	job.checked = true;
	job.stop.abort();
	const queued = load.queue.indexOf(job);
	if (queued >= 0) {
		load.queue.splice(queued, 1);
		load.dequeued();
	}
	if (typeof kept.count === 'number') load.finalize(job, kept.count, false);
	load.deps.onRowChecked?.(job.entry.id, job.match);
}
