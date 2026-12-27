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
import type { KeptCount } from './kept-counts';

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
	/** Tells the page its probe got no answer, held while its kept read
	 *  is out. */
	unanswered?: () => void;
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
		stop: new AbortController()
	};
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
	return !job.settled && stillProbed(job, load);
}

/** Whether the row is still about the show its load matched. */
function stillProbed(job: RowJob, load: Pick<RowCheckLoad, 'deps'>): boolean {
	return !load.deps.shouldProbe || load.deps.shouldProbe(job.entry.id);
}

/** The row's probe answered: unless what was kept checked it first, the
 *  row is checked from it. A count the probe found is handed on
 *  (`finalize`); the page hears that the row was checked, or, for a
 *  probe the site gave no answer, that it was not (`onRowUnanswered`),
 *  once its kept read, if out, has answered: what was kept checks it
 *  first ({@link checkKept}). Once the page is gone nobody waits on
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
		if (job.keptOut) job.unanswered = tell;
		else tell();
		return;
	}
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
	job.keptOut = true;
	const kept = await readKept(job.match, await load.mode(job.match)).catch(() => null);
	job.keptOut = false;
	if (load.signal.aborted) return;
	// Its probe got no answer first: what was kept checks it before the
	// page hears so.
	if (job.unanswered) return keptThenUnanswered(job, kept, load, job.unanswered);
	// Its probe answered first, or the row is another show's now:
	// nothing more to say about it.
	if (!wanted(job, load)) return;
	if (kept === null) return void load.deps.onRowQueued?.(job.entry.id);
	const hold = load.deps.holdKept;
	if (!hold) return landKept(job, kept, load);
	hold(job.entry.id, () => keptLands(job, kept, load));
	load.deps.onRowQueued?.(job.entry.id);
}

/** The row's probe got no answer before its kept read did: checked from
 *  what was kept, if anything was and it is still the row's, and then
 *  the page hears the site gave no answer (`tell`). */
function keptThenUnanswered(job: RowJob, kept: KeptCount, load: RowCheckLoad, tell: () => void) {
	job.unanswered = undefined;
	if (kept !== null && stillProbed(job, load)) landKept(job, kept, load);
	tell();
}

/** The row is checked from what was kept, unless it was checked
 *  already, the page is gone, or the row is another show's now: its
 *  probe ended, or taken out of the queue. Whether it was. A probe the
 *  site gave no answer leaves the row to this. */
function keptLands(job: RowJob, kept: { count: number | null }, load: RowCheckLoad): boolean {
	if (load.signal.aborted || job.checked || !stillProbed(job, load)) return false;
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
