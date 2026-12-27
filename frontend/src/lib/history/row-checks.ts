/**
 * One Continue row's check, for Home's load
 * ($lib/history/continue-watching-loader): its probe, and what the
 * backend kept for its show, read beside it ($lib/history/kept-counts,
 * read in $lib/history/row-kept). With the switch off whichever answers
 * first checks the row (`settled`); with it on what was kept is held
 * for the page until the row's wait is given up. A kept answer checks
 * the row also when its probe came back first with no answer from the
 * site. Either way a kept answer ends the probe (`stop`) and takes it
 * out of the queue.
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
	/** Its kept read is out. */
	keptOut: boolean;
	/** What the page is told once its kept read answers, held while it
	 *  is out: that its probe got no answer, or a step of the page's that
	 *  threw, which gives the row up ($lib/history/row-kept `runHeld`). */
	held: (() => void)[];
	/** Ends a probe made needless by what was kept. */
	stop: AbortController;
}

/** A row's check, not yet asked. */
export function rowJob(entry: HistoryEntry, match: KitsuAnimeRef, at: number): RowJob {
	return {
		entry,
		match,
		at,
		settled: false,
		checked: false,
		keptOut: false,
		held: [],
		stop: new AbortController()
	};
}

/** What a row's check reads of the load. */
export interface RowCheckLoad {
	deps: Pick<
		ContinueWatchingLoaderDeps,
		'shouldProbe' | 'onRowChecked' | 'onRowUnanswered' | 'onRowQueued' | 'holdKept' | 'onRowBack'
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
	return !job.settled && stillProbed(job, load);
}

/** Whether the row is still about the show its load matched. */
export function stillProbed(job: RowJob, load: Pick<RowCheckLoad, 'deps'>): boolean {
	return !load.deps.shouldProbe || load.deps.shouldProbe(job.entry.id);
}

/** The row's probe answered: unless what was kept checked it first, the
 *  row is checked from it. A count the probe found is handed on
 *  (`finalize`); the page hears that the row was checked, or, for a
 *  probe the site gave no answer, that it was not (`onRowUnanswered`),
 *  once its kept read, if out, has answered: what was kept checks it
 *  first ($lib/history/row-kept `checkKept`). Once the page is gone nobody waits on
 *  it. */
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
	const unanswered = deps.onRowUnanswered;
	if (probe.answered !== 'yes' && unanswered) {
		const tell = () => unanswered(job.entry.id, probe.answered === 'failed');
		if (!job.keptOut) return tell();
		job.held.push(tell);
		// Back, though its verdict waits for what was kept: its stall stops.
		deps.onRowBack?.(job.entry.id);
		return;
	}
	job.checked = true;
	deps.onRowChecked?.(job.entry.id, job.match);
}

/** A step of the page's threw for the row (`thrown`): with its kept read
 *  out, the throw is held until the read answers, so what was kept
 *  checks the row before the throw gives it up. Whether it was held. */
export function heldThrow(job: RowJob, thrown: unknown): boolean {
	if (!job.keptOut) return false;
	job.held.push(() => {
		throw thrown;
	});
	return true;
}
